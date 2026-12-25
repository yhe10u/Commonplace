//! Calendar: local events, iCal subscriptions and dated things from the rest of
//! the vault, expanded into concrete occurrences for a date range.
//!
//! - Local events are Markdown files `Calendar/<YYYY-MM-DD> <Title>.md` with
//!   frontmatter `title, date, start, end, end_date, all_day, repeat, calendar,
//!   location, exdates`. `repeat` uses iCalendar RRULE syntax
//!   (`FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20270601`).
//! - Subscriptions (Google Calendar's "secret address in iCal format", Outlook,
//!   iCloud, university timetables) are fetched to `.commonplace/cache/ics/` and are
//!   read-only. Their settings live in `.commonplace/calendars.json`.
//! - Journal days and every date field of every collection appear as layers.

use crate::{journal, markdown, modules, vault::Vault};
use anyhow::{anyhow, bail, Result};
use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Weekday};
use serde::{Deserialize, Serialize};
use serde_json::json;
use serde_yaml::Value;
use std::{collections::HashMap, fs, sync::Mutex, sync::LazyLock};

// ---------- recurrence (a practical subset of RRULE) ----------

#[derive(Debug, Clone, PartialEq)]
pub enum Freq {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Rule {
    pub freq: Freq,
    pub interval: u32,
    pub count: Option<u32>,
    pub until: Option<NaiveDate>,
    pub byday: Vec<Weekday>,
}

fn weekday(code: &str) -> Option<Weekday> {
    // BYDAY may carry an ordinal (e.g. "2MO"); the weekday is the last two letters
    let c = code.trim();
    Some(match c.get(c.len().saturating_sub(2)..)? {
        "MO" => Weekday::Mon,
        "TU" => Weekday::Tue,
        "WE" => Weekday::Wed,
        "TH" => Weekday::Thu,
        "FR" => Weekday::Fri,
        "SA" => Weekday::Sat,
        "SU" => Weekday::Sun,
        _ => return None,
    })
}

pub fn parse_rule(s: &str) -> Option<Rule> {
    let mut freq = None;
    let mut rule = Rule { freq: Freq::Daily, interval: 1, count: None, until: None, byday: vec![] };
    for part in s.trim().trim_start_matches("RRULE:").split(';') {
        let (k, v) = part.split_once('=')?;
        match k.trim().to_uppercase().as_str() {
            "FREQ" => {
                freq = Some(match v.to_uppercase().as_str() {
                    "DAILY" => Freq::Daily,
                    "WEEKLY" => Freq::Weekly,
                    "MONTHLY" => Freq::Monthly,
                    "YEARLY" => Freq::Yearly,
                    _ => return None,
                })
            }
            "INTERVAL" => rule.interval = v.parse().unwrap_or(1).max(1),
            "COUNT" => rule.count = v.parse().ok(),
            "UNTIL" => rule.until = NaiveDate::parse_from_str(&v[..v.len().min(8)], "%Y%m%d").ok(),
            "BYDAY" => rule.byday = v.split(',').filter_map(weekday).collect(),
            _ => {}
        }
    }
    rule.freq = freq?;
    Some(rule)
}

/// True when `expand` handles every part of the rule (no BYMONTHDAY, BYSETPOS,
/// "2TU"-style ordinals and the like).
pub fn rule_supported(s: &str) -> bool {
    parse_rule(s).is_some()
        && s.trim().trim_start_matches("RRULE:").split(';').all(|part| {
            let (k, v) = part.split_once('=').unwrap_or((part, ""));
            match k.trim().to_uppercase().as_str() {
                "FREQ" | "INTERVAL" | "COUNT" | "UNTIL" | "WKST" => true,
                "BYDAY" => !v.chars().any(|c| c.is_ascii_digit() || c == '-' || c == '+'),
                _ => false,
            }
        })
}

#[allow(dead_code)] // used by tests now; the event editor will use it
pub fn rule_to_string(r: &Rule) -> String {
    let f = match r.freq {
        Freq::Daily => "DAILY",
        Freq::Weekly => "WEEKLY",
        Freq::Monthly => "MONTHLY",
        Freq::Yearly => "YEARLY",
    };
    let mut s = format!("FREQ={f}");
    if r.interval > 1 {
        s.push_str(&format!(";INTERVAL={}", r.interval));
    }
    if !r.byday.is_empty() {
        let days: Vec<&str> = r.byday.iter().map(|d| ["MO", "TU", "WE", "TH", "FR", "SA", "SU"][d.num_days_from_monday() as usize]).collect();
        s.push_str(&format!(";BYDAY={}", days.join(",")));
    }
    if let Some(u) = r.until {
        s.push_str(&format!(";UNTIL={}", u.format("%Y%m%d")));
    }
    if let Some(c) = r.count {
        s.push_str(&format!(";COUNT={c}"));
    }
    s
}

fn add_months(d: NaiveDate, months: i32, day: u32) -> Option<NaiveDate> {
    let total = d.year() * 12 + d.month0() as i32 + months;
    NaiveDate::from_ymd_opt(total.div_euclid(12), total.rem_euclid(12) as u32 + 1, day)
}

/// Occurrence dates of a series starting on `start`, limited to `[from, to]`.
/// COUNT is counted from the series start, so this always walks from `start`.
pub fn expand(start: NaiveDate, rule: &Rule, from: NaiveDate, to: NaiveDate, exdates: &[NaiveDate]) -> Vec<NaiveDate> {
    let mut out = vec![];
    let mut n = 0u32;
    let last = rule.until.map_or(to, |u| u.min(to));
    let mut push = |d: NaiveDate, out: &mut Vec<NaiveDate>| -> bool {
        // returns false once the series is over
        if d > last || rule.count.is_some_and(|c| n >= c) {
            return false;
        }
        if d >= start {
            n += 1;
            if d >= from && !exdates.contains(&d) {
                out.push(d);
            }
        }
        true
    };
    let iv = rule.interval.max(1) as i64;
    match rule.freq {
        Freq::Daily => {
            let mut d = start;
            for _ in 0..20000 {
                if !push(d, &mut out) {
                    break;
                }
                d += Duration::days(iv);
            }
        }
        Freq::Weekly => {
            let days: Vec<Weekday> = if rule.byday.is_empty() { vec![start.weekday()] } else { rule.byday.clone() };
            let mut week = start - Duration::days(start.weekday().num_days_from_monday() as i64);
            'w: for _ in 0..5000 {
                let mut ds: Vec<NaiveDate> = days.iter().map(|w| week + Duration::days(w.num_days_from_monday() as i64)).collect();
                ds.sort();
                for d in ds {
                    if !push(d, &mut out) {
                        break 'w;
                    }
                }
                week += Duration::weeks(iv);
            }
        }
        Freq::Monthly => {
            for i in 0..2400 {
                let Some(d) = add_months(start, (i as i64 * iv) as i32, start.day()) else { continue }; // e.g. no 31st
                if !push(d, &mut out) {
                    break;
                }
            }
        }
        Freq::Yearly => {
            for i in 0..200 {
                let Some(d) = NaiveDate::from_ymd_opt(start.year() + (i * iv) as i32, start.month(), start.day()) else { continue };
                if !push(d, &mut out) {
                    break;
                }
            }
        }
    }
    out
}

// ---------- events ----------

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    /// Unique per occurrence (source + date).
    #[serde(default)]
    pub id: String,
    /// Layer id: `local:<calendar>`, `ics:<subscription>`, `journal`, `record:<collection>:<field>`.
    #[serde(default)]
    pub layer: String,
    pub title: String,
    pub date: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_date: Option<String>,
    /// "HH:MM", local time. None for all-day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
    #[serde(default)]
    pub all_day: bool,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub location: String,
    /// The file behind it (local events, journal days, records).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default)]
    pub recurring: bool,
    #[serde(default)]
    pub calendar: String,
    /// Recurrence rule (local events, for editing).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LocalCalendar {
    pub name: String,
    pub color: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Subscription {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub color: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub last_sync: i64,
    #[serde(default)]
    pub last_error: String,
    #[serde(default)]
    pub event_count: usize,
}
fn yes() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub calendars: Vec<LocalCalendar>,
    #[serde(default)]
    pub subscriptions: Vec<Subscription>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            calendars: vec![
                LocalCalendar { name: "Personal".into(), color: "#7aa7e8".into() },
                LocalCalendar { name: "Uni".into(), color: "#a98ae8".into() },
                LocalCalendar { name: "Work".into(), color: "#e8a25c".into() },
            ],
            subscriptions: vec![],
        }
    }
}

/// Rename one of your calendars and move its events with it: every event file
/// in that calendar gets the new name, and a linked Google calendar follows.
/// Returns the saved config and how many event files changed.
pub fn rename_calendar(v: &Vault, old: &str, new: &str) -> Result<(Config, usize)> {
    let new = new.trim();
    if new.is_empty() {
        bail!("Give the calendar a name");
    }
    let mut cfg = config(v);
    if old == new {
        return Ok((cfg, 0));
    }
    if cfg.calendars.iter().any(|c| c.name != old && c.name.eq_ignore_ascii_case(new)) {
        bail!("There's already a calendar called “{new}”");
    }
    let Some(cal) = cfg.calendars.iter_mut().find(|c| c.name == old) else { bail!("No calendar called “{old}”") };
    cal.name = new.to_string();
    let cfg = save_config(v, &cfg)?;
    // the files on disk as the Google sync finds them (hidden ones, or behind a `Calendar` that is a link,
    // are not all in the index), plus any the index knows deeper than the sync looks
    let mut paths: std::collections::BTreeSet<String> = crate::google::event_paths(v).into_iter().collect();
    {
        let db = v.db();
        let mut st = db.prepare("SELECT path FROM files WHERE module = 'event'")?;
        paths.extend(st.query_map([], |r| r.get::<_, String>(0))?.flatten());
    }
    let mut moved = 0;
    for path in paths {
        let Some(src) = v.read_found(&path) else { continue };
        let mut doc = markdown::parse(&src);
        if markdown::get_str(&doc.fm, "calendar").as_deref() != Some(old) {
            continue;
        }
        markdown::set(&mut doc.fm, "calendar", markdown::str_val(new));
        v.write_found(&path, &markdown::render(&doc))?;
        moved += 1;
    }
    let mut g = crate::google::settings(v);
    if g.calendars.iter().any(|c| c.local == old) {
        for c in g.calendars.iter_mut().filter(|c| c.local == old) {
            c.local = new.to_string();
        }
        crate::google::write_settings(v, &g)?;
    }
    Ok((cfg, moved))
}

pub fn config(v: &Vault) -> Config {
    v.read_json("calendars.json").and_then(|j| serde_json::from_value(j).ok()).unwrap_or_default()
}

pub fn save_config(v: &Vault, c: &Config) -> Result<Config> {
    let mut c = c.clone();
    c.calendars.retain(|x| !x.name.trim().is_empty());
    if c.calendars.is_empty() {
        c.calendars = Config::default().calendars;
    }
    for (i, s) in c.subscriptions.iter_mut().enumerate() {
        if s.id.is_empty() {
            s.id = format!("s{}{}", chrono::Local::now().timestamp_millis() % 100000, i);
        }
        s.url = s.url.trim().replacen("webcal://", "https://", 1);
    }
    v.write_json("calendars.json", &serde_json::to_value(&c)?)?;
    Ok(c)
}

fn hm(s: &str) -> Option<String> {
    let t = NaiveTime::parse_from_str(s.trim(), "%H:%M").ok()?;
    Some(t.format("%H:%M").to_string())
}

fn ymd(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// All local event files expanded into [from, to].
fn local_events(v: &Vault, cfg: &Config, from: NaiveDate, to: NaiveDate) -> Result<Vec<Event>> {
    let colors: HashMap<String, String> = cfg.calendars.iter().map(|c| (c.name.clone(), c.color.clone())).collect();
    let rows: Vec<(String, String, String)> = {
        let db = v.db();
        let mut st = db.prepare("SELECT path, title, fm FROM files WHERE module = 'event'")?;
        let r = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.flatten().collect();
        r
    };
    let mut out = vec![];
    for (path, title, fm) in rows {
        let fm: serde_json::Value = serde_json::from_str(&fm).unwrap_or_default();
        let s = |k: &str| fm.get(k).and_then(|x| x.as_str()).map(|x| x.to_string());
        let Some(start_date) = s("date").and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()) else { continue };
        let end_date = s("end_date").and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()).filter(|e| *e > start_date);
        let span = end_date.map_or(0, |e| (e - start_date).num_days());
        let start = s("start").and_then(|x| hm(&x));
        let all_day = fm.get("all_day").and_then(|x| x.as_bool()).unwrap_or(start.is_none());
        let calendar = s("calendar").unwrap_or_else(|| cfg.calendars.first().map(|c| c.name.clone()).unwrap_or_default());
        let color = s("color").or_else(|| colors.get(&calendar).cloned()).unwrap_or_else(|| "#7aa7e8".into());
        let repeat = s("repeat").filter(|r| !r.trim().is_empty());
        let date_list = |k: &str| -> Vec<NaiveDate> {
            match fm.get(k) {
                Some(serde_json::Value::Array(a)) => a.iter().filter_map(|x| x.as_str()).filter_map(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()).collect(),
                _ => vec![],
            }
        };
        // `overridden`: occurrences Google moved or changed, which live in their own files
        let mut exdates = date_list("exdates");
        exdates.extend(date_list("overridden"));
        // `occurrences`: explicit dates for repeat rules Commonplace can't expand itself
        let explicit = date_list("occurrences");
        let lo = from - Duration::days(span);
        let dates: Vec<NaiveDate> = if repeat.is_some() && !explicit.is_empty() {
            explicit.into_iter().filter(|d| *d >= lo && *d <= to && !exdates.contains(d)).collect()
        } else {
            match repeat.as_deref().and_then(parse_rule) {
                Some(rule) => expand(start_date, &rule, lo, to, &exdates),
                None => (start_date <= to && start_date + Duration::days(span) >= from).then_some(start_date).into_iter().collect(),
            }
        };
        let read_only = fm.get("google_readonly").and_then(|x| x.as_bool()).unwrap_or(false);
        for d in dates {
            out.push(Event {
                id: format!("{path}#{}", ymd(d)),
                layer: format!("local:{calendar}"),
                title: s("title").unwrap_or_else(|| title.clone()),
                date: ymd(d),
                end_date: end_date.map(|_| ymd(d + Duration::days(span))),
                start: if all_day { None } else { start.clone() },
                end: if all_day { None } else { s("end").and_then(|x| hm(&x)) },
                all_day,
                color: color.clone(),
                location: s("location").unwrap_or_default(),
                path: Some(path.clone()),
                recurring: repeat.is_some(),
                calendar: calendar.clone(),
                repeat: repeat.clone(),
                notes: None,
                read_only,
            });
        }
    }
    Ok(out)
}

/// Journal days and every date field of every collection.
fn vault_events(v: &Vault, from: NaiveDate, to: NaiveDate) -> Result<Vec<Event>> {
    let mut out = vec![];
    for p in journal::range(v, &ymd(from), &ymd(to))? {
        if p.words == 0 && p.mood.is_none() {
            continue;
        }
        let title = v
            .db()
            .query_row("SELECT title FROM journal WHERE date=?1", [&p.date], |r| r.get::<_, String>(0))
            .unwrap_or_default();
        out.push(Event {
            id: format!("journal#{}", p.date),
            layer: "journal".into(),
            title: if title.is_empty() { "Journal".into() } else { title },
            date: p.date.clone(),
            all_day: true,
            color: "#e8a25c".into(),
            path: Some(journal::path_for(journal::parse_date(&p.date)?)),
            calendar: "Journal".into(),
            read_only: true,
            ..Default::default()
        });
    }
    for m in modules::list(v)? {
        let date_fields: Vec<&modules::Field> = m.fields.iter().filter(|f| f.kind == "date").collect();
        if date_fields.is_empty() {
            continue;
        }
        for r in modules::records(v, &m.id)? {
            for f in &date_fields {
                let Some(d) = r.values.get(&f.key).and_then(|x| x.as_str()).and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()) else { continue };
                if d < from || d > to {
                    continue;
                }
                out.push(Event {
                    id: format!("{}#{}", r.path, f.key),
                    layer: format!("record:{}:{}", m.id, f.key),
                    title: format!("{} {}", icon_text(&m.icon), r.title).trim().to_string(),
                    date: ymd(d),
                    all_day: true,
                    color: if m.color.is_empty() { "#7cc79a".into() } else { m.color.clone() },
                    path: Some(r.path.clone()),
                    calendar: format!("{} — {}", m.name, f.name),
                    read_only: true,
                    ..Default::default()
                });
            }
        }
    }
    Ok(out)
}

pub fn events(v: &Vault, from: &str, to: &str) -> Result<Vec<Event>> {
    let (f, t) = (journal::parse_date(from)?, journal::parse_date(to)?);
    if t < f || (t - f).num_days() > 800 {
        bail!("Date range too large");
    }
    let cfg = config(v);
    let mut out = local_events(v, &cfg, f, t)?;
    out.extend(vault_events(v, f, t)?);
    for s in cfg.subscriptions.iter().filter(|s| s.enabled) {
        out.extend(ics_events(v, s, f, t));
    }
    out.sort_by(|a, b| (&a.date, !a.all_day, &a.start, &a.title).cmp(&(&b.date, !b.all_day, &b.start, &b.title)));
    Ok(out)
}

// ---------- local event files ----------

pub fn get(v: &Vault, path: &str) -> Result<Event> {
    let src = v.read(path).ok_or_else(|| anyhow!("Event not found: {path}"))?;
    let doc = markdown::parse(&src);
    let fm = &doc.fm;
    let s = |k: &str| markdown::get_str(fm, k);
    let date = s("date").ok_or_else(|| anyhow!("Event has no date"))?;
    let start = s("start").and_then(|x| hm(&x));
    Ok(Event {
        id: path.into(),
        layer: format!("local:{}", s("calendar").unwrap_or_default()),
        title: s("title").unwrap_or_else(|| journal::stem(path)),
        date,
        end_date: s("end_date"),
        all_day: markdown::get_bool(fm, "all_day").unwrap_or(start.is_none()),
        start,
        end: s("end").and_then(|x| hm(&x)),
        color: s("color").unwrap_or_default(),
        location: s("location").unwrap_or_default(),
        path: Some(path.into()),
        recurring: s("repeat").is_some(),
        calendar: s("calendar").unwrap_or_default(),
        repeat: s("repeat"),
        notes: Some(doc.body),
        read_only: false,
    })
}

pub(crate) fn file_for(v: &Vault, e: &Event, except: Option<&str>) -> String {
    let base = markdown::safe_filename(&format!("{} {}", e.date, e.title.trim()));
    let mut n = 1;
    loop {
        let name = if n == 1 { base.clone() } else { format!("{base} {n}") };
        let rel = format!("Calendar/{name}.md");
        if !v.abs(&rel).exists() || except == Some(rel.as_str()) {
            return rel;
        }
        n += 1;
    }
}

/// Create (no path) or update a local event. Moving its date or title renames the file.
pub fn save(v: &Vault, e: &Event) -> Result<Event> {
    if e.title.trim().is_empty() {
        bail!("Give the event a title");
    }
    let date = journal::parse_date(&e.date)?;
    if let Some(ed) = e.end_date.as_deref().filter(|x| !x.is_empty()) {
        if journal::parse_date(ed)? < date {
            bail!("The end date is before the start date");
        }
    }
    if let Some(r) = e.repeat.as_deref().filter(|r| !r.trim().is_empty()) {
        parse_rule(r).ok_or_else(|| anyhow!("Repeat rule not understood: {r}"))?;
    }
    let mut rel = file_for(v, e, e.path.as_deref());
    if let Some(old) = e.path.as_deref().filter(|p| !p.is_empty() && v.abs(p).exists()) {
        if old != rel {
            v.rename(old, &rel)?;
        } else {
            rel = old.to_string();
        }
    }
    let mut doc = v.read(&rel).map(|s| markdown::parse(&s)).unwrap_or_default();
    let fm = &mut doc.fm;
    let sv = |x: &str| markdown::str_val(x.trim());
    markdown::set(fm, "title", sv(&e.title));
    markdown::set(fm, "date", Value::String(e.date.clone()));
    markdown::set(fm, "end_date", sv(e.end_date.as_deref().unwrap_or("")));
    let (start, end) = if e.all_day { (None, None) } else { (e.start.as_deref().and_then(hm), e.end.as_deref().and_then(hm)) };
    markdown::set(fm, "start", sv(start.as_deref().unwrap_or("")));
    markdown::set(fm, "end", sv(end.as_deref().unwrap_or("")));
    markdown::set(fm, "all_day", if e.all_day || start.is_none() { Value::Bool(true) } else { Value::Null });
    markdown::set(fm, "repeat", sv(e.repeat.as_deref().unwrap_or("")));
    markdown::set(fm, "calendar", sv(&e.calendar));
    markdown::set(fm, "location", sv(&e.location));
    // its own colour, or none to follow its calendar's
    let color = e.color.trim();
    let ok = color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|c| c.is_ascii_hexdigit());
    markdown::set(fm, "color", sv(if ok { color } else { "" }));
    if let Some(n) = &e.notes {
        doc.body = n.clone();
    }
    v.write(&rel, &markdown::render(&doc))?;
    get(v, &rel)
}

/// Skip one occurrence of a repeating event.
pub fn skip_occurrence(v: &Vault, path: &str, date: &str) -> Result<()> {
    let src = v.read(path).ok_or_else(|| anyhow!("Event not found"))?;
    let mut doc = markdown::parse(&src);
    let mut list = markdown::get_list(&doc.fm, "exdates");
    if !list.contains(&date.to_string()) {
        list.push(date.into());
    }
    markdown::set(&mut doc.fm, "exdates", markdown::list_val(&list));
    v.write(path, &markdown::render(&doc))
}

pub fn delete(v: &Vault, path: &str) -> Result<()> {
    v.remove_to_trash(path)
}

// ---------- iCal (.ics) subscriptions ----------

#[derive(Debug, Clone)]
struct IcsEvent {
    uid: String,
    title: String,
    location: String,
    all_day: bool,
    /// Local date/time of the first occurrence (all-day: midnight).
    start: NaiveDateTime,
    end: NaiveDateTime,
    /// Original zone, so a series repeats at the same wall-clock time there.
    tz: Option<chrono_tz::Tz>,
    utc: bool,
    rule: Option<Rule>,
    exdates: Vec<NaiveDate>,
    recurrence_id: Option<NaiveDate>,
}

fn unescape(s: &str) -> String {
    s.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")
}

/// Parse an iCal date/date-time value into (naive time in its own zone, all-day, zone, is-utc).
pub(crate) fn ics_time(value: &str, params: &str) -> Option<(NaiveDateTime, bool, Option<chrono_tz::Tz>, bool)> {
    let v = value.trim();
    let tz = params.split(';').find_map(|p| p.strip_prefix("TZID=")).and_then(|z| z.trim_matches('"').parse::<chrono_tz::Tz>().ok());
    if params.contains("VALUE=DATE") && !params.contains("VALUE=DATE-TIME") || v.len() == 8 {
        let d = NaiveDate::parse_from_str(&v[..8.min(v.len())], "%Y%m%d").ok()?;
        return Some((d.and_hms_opt(0, 0, 0)?, true, None, false));
    }
    let utc = v.ends_with('Z');
    let dt = NaiveDateTime::parse_from_str(v.trim_end_matches('Z'), "%Y%m%dT%H%M%S").ok()?;
    Some((dt, false, tz, utc))
}

/// Convert a wall-clock time in an event's zone to this Mac's local time.
pub(crate) fn to_local(dt: NaiveDateTime, tz: Option<chrono_tz::Tz>, utc: bool) -> NaiveDateTime {
    if utc {
        return chrono::Utc.from_utc_datetime(&dt).with_timezone(&Local).naive_local();
    }
    match tz {
        Some(z) => z.from_local_datetime(&dt).earliest().map(|x| x.with_timezone(&Local).naive_local()).unwrap_or(dt),
        None => dt, // floating time: same wall clock everywhere
    }
}

fn parse_duration(s: &str) -> Option<Duration> {
    // P1D, PT1H30M, P1DT2H, -PT15M (negative ignored)
    let s = s.trim().trim_start_matches('+');
    let rest = s.strip_prefix('P')?;
    let (date_part, time_part) = rest.split_once('T').unwrap_or((rest, ""));
    let mut total = Duration::zero();
    let mut num = String::new();
    for c in date_part.chars() {
        if c.is_ascii_digit() {
            num.push(c);
        } else {
            let n: i64 = num.parse().unwrap_or(0);
            total += match c { 'W' => Duration::weeks(n), 'D' => Duration::days(n), _ => Duration::zero() };
            num.clear();
        }
    }
    for c in time_part.chars() {
        if c.is_ascii_digit() {
            num.push(c);
        } else {
            let n: i64 = num.parse().unwrap_or(0);
            total += match c { 'H' => Duration::hours(n), 'M' => Duration::minutes(n), 'S' => Duration::seconds(n), _ => Duration::zero() };
            num.clear();
        }
    }
    Some(total)
}

fn parse_ics(text: &str) -> Vec<IcsEvent> {
    // unfold continuation lines
    let mut lines: Vec<String> = vec![];
    for raw in text.lines() {
        if (raw.starts_with(' ') || raw.starts_with('\t')) && !lines.is_empty() {
            lines.last_mut().unwrap().push_str(&raw[1..]);
        } else {
            lines.push(raw.trim_end_matches('\r').to_string());
        }
    }
    let mut out = vec![];
    let mut cur: Option<HashMap<String, Vec<(String, String)>>> = None;
    for l in lines {
        if l == "BEGIN:VEVENT" {
            cur = Some(HashMap::new());
            continue;
        }
        if l == "END:VEVENT" {
            if let Some(props) = cur.take() {
                if let Some(e) = build_event(&props) {
                    out.push(e);
                }
            }
            continue;
        }
        let Some(props) = cur.as_mut() else { continue };
        let Some((head, value)) = l.split_once(':') else { continue };
        let (name, params) = head.split_once(';').unwrap_or((head, ""));
        props.entry(name.to_uppercase()).or_default().push((params.to_string(), value.to_string()));
    }
    out
}

fn build_event(p: &HashMap<String, Vec<(String, String)>>) -> Option<IcsEvent> {
    let first = |k: &str| p.get(k).and_then(|v| v.first()).cloned();
    if first("STATUS").is_some_and(|(_, v)| v.eq_ignore_ascii_case("CANCELLED")) {
        return None;
    }
    let (sp, sv) = first("DTSTART")?;
    let (start_naive, all_day, tz, utc) = ics_time(&sv, &sp)?;
    let end_naive = match first("DTEND").and_then(|(ep, ev)| ics_time(&ev, &ep)) {
        Some((e, ..)) => e,
        None => start_naive + first("DURATION").and_then(|(_, d)| parse_duration(&d)).unwrap_or(if all_day { Duration::days(1) } else { Duration::hours(1) }),
    };
    let mut exdates = vec![];
    for (ep, ev) in p.get("EXDATE").cloned().unwrap_or_default() {
        for part in ev.split(',') {
            if let Some((d, ad, z, u)) = ics_time(part, &ep) {
                exdates.push(if ad { d.date() } else { to_local(d, z.or(tz), u).date() });
            }
        }
    }
    let recurrence_id = first("RECURRENCE-ID").and_then(|(rp, rv)| ics_time(&rv, &rp)).map(|(d, ad, z, u)| if ad { d.date() } else { to_local(d, z.or(tz), u).date() });
    Some(IcsEvent {
        uid: first("UID").map(|x| x.1).unwrap_or_default(),
        title: first("SUMMARY").map(|x| unescape(&x.1)).unwrap_or_else(|| "(No title)".into()),
        location: first("LOCATION").map(|x| unescape(&x.1)).unwrap_or_default(),
        all_day,
        start: start_naive,
        end: end_naive,
        tz,
        utc,
        rule: first("RRULE").and_then(|(_, r)| parse_rule(&r)),
        exdates,
        recurrence_id,
    })
}

/// Parsed subscriptions, cached by file modification time.
static ICS_CACHE: LazyLock<Mutex<HashMap<String, (std::time::SystemTime, Vec<IcsEvent>)>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn cache_path(v: &Vault, id: &str) -> std::path::PathBuf {
    v.root.join(crate::vault::META).join("cache/ics").join(format!("{}.ics", markdown::slug(id)))
}

fn load_ics(v: &Vault, id: &str) -> Vec<IcsEvent> {
    let path = cache_path(v, id);
    let Ok(mtime) = fs::metadata(&path).and_then(|m| m.modified()) else { return vec![] };
    let key = path.to_string_lossy().to_string();
    let mut cache = ICS_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((t, evs)) = cache.get(&key) {
        if *t == mtime {
            return evs.clone();
        }
    }
    let evs = parse_ics(&fs::read_to_string(&path).unwrap_or_default());
    cache.insert(key, (mtime, evs.clone()));
    evs
}

fn ics_events(v: &Vault, s: &Subscription, from: NaiveDate, to: NaiveDate) -> Vec<Event> {
    let evs = load_ics(v, &s.id);
    // moved/edited single occurrences (RECURRENCE-ID) replace that date of their series
    let mut overridden: HashMap<String, Vec<NaiveDate>> = HashMap::new();
    for e in evs.iter().filter(|e| e.recurrence_id.is_some()) {
        overridden.entry(e.uid.clone()).or_default().push(e.recurrence_id.unwrap());
    }
    let mut out = vec![];
    for e in &evs {
        let len = e.end - e.start;
        let starts: Vec<NaiveDateTime> = match (&e.rule, e.recurrence_id) {
            (Some(rule), None) => {
                let mut ex = e.exdates.clone();
                ex.extend(overridden.get(&e.uid).cloned().unwrap_or_default());
                expand(e.start.date(), rule, from - Duration::days(len.num_days().max(0) + 1), to + Duration::days(1), &ex)
                    .into_iter()
                    .map(|d| d.and_time(e.start.time()))
                    .collect()
            }
            _ => vec![e.start],
        };
        for st in starts {
            let (ls, le) = if e.all_day { (st, st + len) } else { (to_local(st, e.tz, e.utc), to_local(st, e.tz, e.utc) + len) };
            let first_day = ls.date();
            // all-day DTEND is exclusive; a timed event ending at midnight ends the day before
            let last_day = if e.all_day || le.time() == NaiveTime::MIN { (le - Duration::seconds(1)).date() } else { le.date() }.max(first_day);
            if first_day > to || last_day < from {
                continue;
            }
            out.push(Event {
                id: format!("ics:{}:{}:{}", s.id, e.uid, ls.format("%Y%m%dT%H%M")),
                layer: format!("ics:{}", s.id),
                title: e.title.clone(),
                date: ymd(first_day),
                end_date: (last_day > first_day).then(|| ymd(last_day)),
                start: (!e.all_day).then(|| ls.format("%H:%M").to_string()),
                end: (!e.all_day).then(|| le.format("%H:%M").to_string()),
                all_day: e.all_day,
                color: if s.color.is_empty() { "#e87a8f".into() } else { s.color.clone() },
                location: e.location.clone(),
                path: None,
                recurring: e.rule.is_some(),
                calendar: s.name.clone(),
                repeat: None,
                notes: None,
                read_only: true,
            });
        }
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub id: String,
    pub ok: bool,
    pub events: usize,
    pub error: String,
}

/// Download one or all subscriptions. Runs off the UI thread (called from an async command).
pub fn sync(v: &Vault, only: Option<&str>) -> Result<Vec<SyncResult>> {
    let mut cfg = config(v);
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(30)))
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).build())
        .build()
        .into();
    let mut results = vec![];
    for s in cfg.subscriptions.iter_mut().filter(|s| only.is_none_or(|id| s.id == id)) {
        let fetched = agent
            .get(&s.url)
            .header("User-Agent", "Commonplace calendar")
            .call()
            .map_err(|e| e.to_string())
            .and_then(|mut r| r.body_mut().with_config().limit(50 * 1024 * 1024).read_to_string().map_err(|e| e.to_string()));
        let res = match fetched {
            Ok(text) if text.contains("BEGIN:VCALENDAR") => {
                let path = cache_path(v, &s.id);
                fs::create_dir_all(path.parent().unwrap())?;
                fs::write(&path, &text)?;
                let n = parse_ics(&text).len();
                s.last_sync = chrono::Local::now().timestamp();
                s.last_error.clear();
                s.event_count = n;
                SyncResult { id: s.id.clone(), ok: true, events: n, error: String::new() }
            }
            Ok(_) => {
                s.last_error = "That address didn't return a calendar (.ics) file".into();
                SyncResult { id: s.id.clone(), ok: false, events: 0, error: s.last_error.clone() }
            }
            Err(e) => {
                s.last_error = e;
                SyncResult { id: s.id.clone(), ok: false, events: 0, error: s.last_error.clone() }
            }
        };
        results.push(res);
    }
    save_config(v, &cfg)?;
    Ok(results)
}

/// A collection's icon as text for event titles: an emoji stays, an app icon name ("cp:books") is dropped.
fn icon_text(icon: &str) -> &str {
    if icon.contains(':') || icon.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { "" } else { icon }
}

/// Layers the calendar can show, for the layer toggles.
pub fn layers(v: &Vault) -> Result<serde_json::Value> {
    let cfg = config(v);
    let mut out = vec![json!({"id": "journal", "name": "Journal", "color": "#e8a25c", "kind": "journal"})];
    for c in &cfg.calendars {
        out.push(json!({"id": format!("local:{}", c.name), "name": c.name, "color": c.color, "kind": "local"}));
    }
    for s in &cfg.subscriptions {
        out.push(json!({"id": format!("ics:{}", s.id), "name": s.name, "color": s.color, "kind": "ics", "enabled": s.enabled}));
    }
    for m in modules::list(v)? {
        for f in m.fields.iter().filter(|f| f.kind == "date") {
            out.push(json!({"id": format!("record:{}:{}", m.id, f.key), "name": format!("{} — {}", m.name, f.name), "group": m.name, "sub": f.name, "icon": m.icon, "color": m.color, "kind": "record"}));
        }
    }
    Ok(serde_json::Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn rules_expand() {
        let r = parse_rule("FREQ=WEEKLY;BYDAY=TU,TH").unwrap();
        let got = expand(d("2026-12-01"), &r, d("2026-12-07"), d("2026-12-20"), &[d("2026-12-10")]);
        assert_eq!(got, vec![d("2026-12-08"), d("2026-12-15"), d("2026-12-17")]);
        let r = parse_rule("FREQ=DAILY;COUNT=3").unwrap();
        assert_eq!(expand(d("2026-12-30"), &r, d("2026-01-01"), d("2027-12-31"), &[]).len(), 3);
        let r = parse_rule("FREQ=MONTHLY;UNTIL=20270430").unwrap();
        // the 31st only exists in some months
        assert_eq!(expand(d("2026-12-31"), &r, d("2026-01-01"), d("2027-12-31"), &[]), vec![d("2026-12-31"), d("2027-01-31"), d("2027-03-31")]);
        let r = parse_rule("FREQ=WEEKLY;INTERVAL=2").unwrap();
        assert_eq!(expand(d("2026-12-01"), &r, d("2026-12-01"), d("2026-12-31"), &[]), vec![d("2026-12-01"), d("2026-12-15"), d("2026-12-29")]);
        assert_eq!(rule_to_string(&parse_rule("FREQ=WEEKLY;BYDAY=MO,FR;UNTIL=20270101").unwrap()), "FREQ=WEEKLY;BYDAY=MO,FR;UNTIL=20270101");
        assert!(parse_rule("FREQ=SECONDLY").is_none());
    }

    #[test]
    fn ics_parsing_and_expansion() {
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a1\r\nSUMMARY:Thesis consult\\, room 3\r\nDTSTART:20261215T020000Z\r\nDTEND:20261215T030000Z\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:b2\r\nSUMMARY:Networks lecture\r\nDTSTART;TZID=Asia/Manila:20261201T090000\r\nDTEND;TZID=Asia/Manila:20261201T103000\r\nRRULE:FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261231T000000Z\r\nEXDATE;TZID=Asia/Manila:20261210T090000\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:b2\r\nRECURRENCE-ID;TZID=Asia/Manila:20261208T090000\r\nSUMMARY:Networks lecture (moved)\r\nDTSTART;TZID=Asia/Manila:20261209T090000\r\nDTEND;TZID=Asia/Manila:20261209T103000\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:c3\r\nSUMMARY:Christmas break\r\nDTSTART;VALUE=DATE:20261221\r\nDTEND;VALUE=DATE:20270104\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:d4\r\nSUMMARY:Cancelled thing\r\nSTATUS:CANCELLED\r\nDTSTART:20261216T010000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let evs = parse_ics(ics);
        assert_eq!(evs.len(), 4, "cancelled events are dropped");
        assert_eq!(evs[0].title, "Thesis consult, room 3");
        assert!(evs[1].rule.is_some() && evs[1].tz.is_some());
        assert_eq!(evs[1].exdates, vec![d("2026-12-10")].into_iter().map(|x| to_local(x.and_hms_opt(9, 0, 0).unwrap(), "Asia/Manila".parse().ok(), false).date()).collect::<Vec<_>>());
        assert!(evs[3].all_day);
        assert_eq!(parse_duration("PT1H30M"), Some(Duration::minutes(90)));
        assert_eq!(parse_duration("P1DT2H"), Some(Duration::hours(26)));
    }

    #[test]
    fn an_event_can_have_its_own_color() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let e = save(&v, &Event { title: "Exam".into(), date: "2026-12-14".into(), all_day: true, calendar: "Uni".into(), color: "#e87a8f".into(), ..Default::default() }).unwrap();
        assert_eq!(e.color, "#e87a8f");
        let evs = events(&v, "2026-12-14", "2026-12-14").unwrap();
        assert_eq!(evs.iter().find(|x| x.title == "Exam").unwrap().color, "#e87a8f");
        // clearing it falls back to the calendar's colour; junk is ignored
        let e = save(&v, &Event { color: "".into(), ..e }).unwrap();
        assert_eq!(e.color, "");
        let cal = config(&v).calendars.into_iter().find(|c| c.name == "Uni").unwrap().color;
        assert_eq!(events(&v, "2026-12-14", "2026-12-14").unwrap().iter().find(|x| x.title == "Exam").unwrap().color, cal);
        let e = save(&v, &Event { color: "red; x".into(), ..e }).unwrap();
        assert_eq!(e.color, "");
    }

    #[test]
    fn renaming_a_calendar_moves_its_events() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        save(&v, &Event { title: "Lecture".into(), date: "2026-12-14".into(), all_day: true, calendar: "Uni".into(), ..Default::default() }).unwrap();
        save(&v, &Event { title: "Gym".into(), date: "2026-12-14".into(), all_day: true, calendar: "Personal".into(), ..Default::default() }).unwrap();
        let (cfg, n) = rename_calendar(&v, "Uni", "University").unwrap();
        assert_eq!(n, 1);
        assert!(cfg.calendars.iter().any(|c| c.name == "University") && !cfg.calendars.iter().any(|c| c.name == "Uni"));
        let evs = events(&v, "2026-12-14", "2026-12-14").unwrap();
        assert_eq!(evs.iter().find(|e| e.title == "Lecture").unwrap().calendar, "University");
        assert_eq!(evs.iter().find(|e| e.title == "Gym").unwrap().calendar, "Personal");
        assert!(rename_calendar(&v, "Personal", "university").is_err(), "names stay unique");
        assert!(rename_calendar(&v, "Personal", "  ").is_err());
    }

    #[test]
    fn local_events_and_layers() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let e = save(&v, &Event { title: "Gym".into(), date: "2026-12-14".into(), start: Some("18:00".into()), end: Some("19:00".into()), repeat: Some("FREQ=WEEKLY;BYDAY=MO,WE,FR".into()), calendar: "Personal".into(), ..Default::default() }).unwrap();
        assert_eq!(e.path.as_deref(), Some("Calendar/2026-12-14 Gym.md"));
        assert!(!e.all_day);
        save(&v, &Event { title: "Christmas".into(), date: "2026-12-25".into(), all_day: true, calendar: "Personal".into(), ..Default::default() }).unwrap();
        save(&v, &Event { title: "Trip".into(), date: "2026-12-27".into(), end_date: Some("2026-12-30".into()), all_day: true, ..Default::default() }).unwrap();
        let evs = events(&v, "2026-12-14", "2026-12-28").unwrap();
        let gyms = evs.iter().filter(|x| x.title == "Gym").count();
        assert_eq!(gyms, 7, "Mon/Wed/Fri from Dec 14 to 28");
        assert!(evs.iter().any(|x| x.title == "Trip" && x.end_date.as_deref() == Some("2026-12-30")));
        assert!(evs.iter().filter(|x| x.title == "Gym").all(|x| x.start.as_deref() == Some("18:00")));

        // skipping one occurrence
        skip_occurrence(&v, e.path.as_deref().unwrap(), "2026-12-16").unwrap();
        assert_eq!(events(&v, "2026-12-14", "2026-12-28").unwrap().iter().filter(|x| x.title == "Gym").count(), 6);

        // moving the date renames the file
        let mut moved = get(&v, "Calendar/2026-12-25 Christmas.md").unwrap();
        moved.date = "2026-12-24".into();
        moved.title = "Christmas Eve".into();
        let moved = save(&v, &moved).unwrap();
        assert_eq!(moved.path.as_deref(), Some("Calendar/2026-12-24 Christmas Eve.md"));
        assert!(!v.abs("Calendar/2026-12-25 Christmas.md").exists());

        // a collection date field becomes a layer and shows records
        let m = modules::save(&v, &serde_json::from_value(json!({"name": "Projects", "fields": [{"name": "Due", "type": "date"}]})).unwrap()).unwrap();
        let mut vals = serde_json::Map::new();
        vals.insert("due".into(), json!("2026-12-20"));
        modules::record_create(&v, &m.id, "Thesis ch.2", &vals).unwrap();
        let evs = events(&v, "2026-12-14", "2026-12-28").unwrap();
        assert!(evs.iter().any(|x| x.layer == "record:projects:due" && x.title.contains("Thesis ch.2") && x.date == "2026-12-20"));
        assert!(layers(&v).unwrap().as_array().unwrap().iter().any(|l| l["id"] == "record:projects:due"));

        // bad input is refused
        assert!(save(&v, &Event { title: "x".into(), date: "2026-12-10".into(), end_date: Some("2026-12-01".into()), ..Default::default() }).is_err());
        assert!(save(&v, &Event { title: "x".into(), date: "2026-12-10".into(), repeat: Some("FREQ=HOURLY".into()), ..Default::default() }).is_err());
    }
}
