//! Habits: each habit is `Habits/<Name>.md`; check-ins are monthly CSV logs at
//! `Habits/_log/YYYY-MM.csv` with columns `date,habit,value,note`.

use crate::{index, journal::parse_date, markdown, vault::Vault};
use anyhow::{bail, Result};
use chrono::{Datelike, Duration, NaiveDate};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_yaml::Value;
use std::collections::HashMap;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    /// "daily" | "weekdays" | "per_week"
    #[serde(rename = "type")]
    pub kind: String,
    /// ISO weekdays 1 (Mon) ..= 7 (Sun), used by "weekdays"
    #[serde(default)]
    pub days: Vec<u32>,
    /// Times per week, used by "per_week"
    #[serde(default)]
    pub times: u32,
}

impl Default for Schedule {
    fn default() -> Self {
        Schedule { kind: "daily".into(), days: vec![], times: 0 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Habit {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub color: String,
    /// "check" | "count" | "duration" (minutes)
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default = "one")]
    pub target: f64,
    #[serde(default)]
    pub unit: String,
    #[serde(default)]
    pub schedule: Schedule,
    #[serde(default)]
    pub area: String,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub created: String,
    #[serde(default)]
    pub order: i64,
    /// Markdown body of the habit file (only filled by `get`).
    #[serde(default)]
    pub notes: Option<String>,
}

fn default_kind() -> String {
    "check".into()
}
fn one() -> f64 {
    1.0
}

pub fn from_doc(rel: &str, stem: &str, doc: &markdown::Doc) -> Habit {
    let fm = &doc.fm;
    let schedule = markdown::get(fm, "schedule")
        .and_then(|v| serde_yaml::from_value::<Schedule>(v.clone()).ok())
        .or_else(|| {
            // shorthand: `schedule: daily`
            markdown::get_str(fm, "schedule").map(|k| Schedule { kind: k, ..Default::default() })
        })
        .unwrap_or_default();
    let name = markdown::get_str(fm, "name").unwrap_or_else(|| stem.to_string());
    Habit {
        id: markdown::get_str(fm, "id").unwrap_or_else(|| markdown::slug(&name)),
        path: rel.to_string(),
        icon: markdown::get_str(fm, "icon").unwrap_or_else(|| "✓".into()),
        color: markdown::get_str(fm, "color").unwrap_or_else(|| "#7cc79a".into()),
        kind: markdown::get_str(fm, "kind").unwrap_or_else(default_kind),
        target: markdown::get_f64(fm, "target").unwrap_or(1.0).max(1.0),
        unit: markdown::get_str(fm, "unit").unwrap_or_default(),
        schedule,
        area: markdown::get_str(fm, "area").unwrap_or_default(),
        archived: markdown::get_bool(fm, "archived").unwrap_or(false),
        created: markdown::get_str(fm, "created").unwrap_or_default(),
        order: markdown::get_i64(fm, "order").unwrap_or(0),
        notes: None,
        name,
    }
}

fn habit_from_row(r: &rusqlite::Row) -> rusqlite::Result<Habit> {
    let schedule: String = r.get(8)?;
    Ok(Habit {
        id: r.get(0)?,
        path: r.get(1)?,
        name: r.get(2)?,
        icon: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
        color: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
        kind: r.get(5)?,
        target: r.get(6)?,
        unit: r.get::<_, Option<String>>(7)?.unwrap_or_default(),
        schedule: serde_json::from_str(&schedule).unwrap_or_default(),
        area: r.get::<_, Option<String>>(9)?.unwrap_or_default(),
        archived: r.get::<_, i64>(10)? != 0,
        created: r.get::<_, Option<String>>(11)?.unwrap_or_default(),
        order: r.get(12)?,
        notes: None,
    })
}

pub fn list(v: &Vault) -> Result<Vec<Habit>> {
    let db = v.db();
    let mut st = db.prepare(
        "SELECT id,path,name,icon,color,kind,target,unit,schedule,area,archived,created,sort
         FROM habits ORDER BY archived, sort, name COLLATE NOCASE",
    )?;
    let rows = st.query_map([], habit_from_row)?;
    Ok(rows.flatten().collect())
}

pub fn get(v: &Vault, id: &str) -> Result<Habit> {
    let mut h = list(v)?.into_iter().find(|h| h.id == id).ok_or_else(|| anyhow::anyhow!("habit not found: {id}"))?;
    h.notes = v.read(&h.path).map(|s| markdown::parse(&s).body);
    Ok(h)
}

/// Create or update a habit file. Renaming moves the file and rewrites links.
pub fn save(v: &Vault, input: &Habit, today: &str) -> Result<Habit> {
    let name = input.name.trim();
    if name.is_empty() {
        bail!("A habit needs a name");
    }
    let existing = if input.id.is_empty() { None } else { list(v)?.into_iter().find(|h| h.id == input.id) };
    let file = format!("Habits/{}.md", markdown::safe_filename(name));

    let (rel, mut doc, id) = match &existing {
        Some(old) => {
            if old.path != file {
                if v.abs(&file).exists() {
                    bail!("Another habit file is already named \"{name}\"");
                }
                v.rename(&old.path, &file)?;
            }
            let doc = v.read(&file).map(|s| markdown::parse(&s)).unwrap_or_default();
            (file.clone(), doc, old.id.clone())
        }
        None => {
            if v.abs(&file).exists() {
                bail!("A habit named \"{name}\" already exists");
            }
            let taken: Vec<String> = list(v)?.into_iter().map(|h| h.id).collect();
            let base = markdown::slug(name);
            let mut id = base.clone();
            let mut n = 2;
            while taken.contains(&id) {
                id = format!("{base}-{n}");
                n += 1;
            }
            (file.clone(), markdown::Doc::default(), id)
        }
    };

    let fm = &mut doc.fm;
    markdown::set(fm, "id", Value::String(id.clone()));
    markdown::set(fm, "name", Value::String(name.to_string()));
    markdown::set(fm, "icon", markdown::str_val(&input.icon));
    markdown::set(fm, "color", markdown::str_val(&input.color));
    markdown::set(fm, "kind", Value::String(input.kind.clone()));
    let target = if input.kind == "check" { Value::Null } else { Value::from(input.target.max(1.0)) };
    markdown::set(fm, "target", target);
    markdown::set(fm, "unit", if input.kind == "check" { Value::Null } else { markdown::str_val(&input.unit) });
    markdown::set(fm, "schedule", serde_yaml::to_value(&input.schedule)?);
    markdown::set(fm, "area", markdown::str_val(&input.area));
    markdown::set(fm, "archived", if input.archived { Value::Bool(true) } else { Value::Null });
    let created = existing
        .as_ref()
        .map(|h| h.created.clone())
        .filter(|c| !c.is_empty())
        .or_else(|| (!input.created.is_empty()).then(|| input.created.clone()));
    markdown::set(fm, "created", Value::String(created.unwrap_or_else(|| today.to_string())));
    markdown::set(fm, "order", Value::from(input.order));
    if let Some(notes) = &input.notes {
        doc.body = notes.clone();
    }
    v.write(&rel, &markdown::render(&doc))?;
    if let Some(old) = &existing {
        if old.name != name {
            v.rewrite_links(&old.name, name)?;
        }
    }
    get(v, &id)
}

pub fn delete(v: &Vault, id: &str) -> Result<()> {
    let h = get(v, id)?;
    v.remove_to_trash(&h.path) // check-ins stay in the CSV logs as history
}

pub fn reorder(v: &Vault, ids: &[String]) -> Result<()> {
    for (i, id) in ids.iter().enumerate() {
        let Ok(h) = get(v, id) else { continue };
        if h.order == i as i64 {
            continue;
        }
        let Some(src) = v.read(&h.path) else { continue };
        let mut doc = markdown::parse(&src);
        markdown::set(&mut doc.fm, "order", Value::from(i as i64));
        v.write(&h.path, &markdown::render(&doc))?;
    }
    Ok(())
}

// ---------- check-ins ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Checkin {
    pub date: String,
    pub habit: String,
    pub value: f64,
    pub note: String,
}

pub fn checkins(v: &Vault, from: &str, to: &str) -> Result<Vec<Checkin>> {
    let db = v.db();
    let mut st = db.prepare("SELECT date,habit,value,note FROM checkins WHERE date BETWEEN ?1 AND ?2 ORDER BY date")?;
    let rows = st.query_map(params![from, to], |r| {
        Ok(Checkin { date: r.get(0)?, habit: r.get(1)?, value: r.get(2)?, note: r.get(3)? })
    })?;
    Ok(rows.flatten().collect())
}

/// Set (or clear with `None` / 0) one habit's value for one day. Rewrites that month's CSV.
pub fn set_checkin(v: &Vault, date: &str, habit: &str, value: Option<f64>, note: &str) -> Result<()> {
    let d = parse_date(date)?;
    let rel = format!("Habits/_log/{:04}-{:02}.csv", d.year(), d.month());
    let mut rows: Vec<Checkin> = vec![];
    if let Some(src) = v.read(&rel) {
        let mut rdr = csv::ReaderBuilder::new().flexible(true).trim(csv::Trim::All).from_reader(src.as_bytes());
        for r in rdr.records().flatten() {
            let (Some(dt), Some(h)) = (r.get(0), r.get(1)) else { continue };
            if dt == date && h == habit {
                continue;
            }
            rows.push(Checkin {
                date: dt.into(),
                habit: h.into(),
                value: r.get(2).and_then(|x| x.parse().ok()).unwrap_or(1.0),
                note: r.get(3).unwrap_or("").into(),
            });
        }
    }
    if let Some(val) = value.filter(|x| *x > 0.0) {
        rows.push(Checkin { date: date.into(), habit: habit.into(), value: val, note: note.into() });
    }
    rows.sort_by(|a, b| (&a.date, &a.habit).cmp(&(&b.date, &b.habit)));
    let mut w = csv::Writer::from_writer(vec![]);
    w.write_record(["date", "habit", "value", "note"])?;
    for r in &rows {
        let value = if r.value.fract() == 0.0 { format!("{}", r.value as i64) } else { r.value.to_string() };
        w.write_record([r.date.as_str(), r.habit.as_str(), value.as_str(), r.note.as_str()])?;
    }
    v.write(&rel, &String::from_utf8(w.into_inner()?)?)?;
    Ok(())
}

// ---------- stats ----------

pub type Values = HashMap<(String, NaiveDate), f64>;

pub fn is_done(h: &Habit, value: f64) -> bool {
    if h.kind == "check" { value >= 1.0 } else { value >= h.target.max(1.0) }
}

fn week_start(d: NaiveDate) -> NaiveDate {
    d - Duration::days(d.weekday().num_days_from_monday() as i64)
}

fn created(h: &Habit) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(&h.created, "%Y-%m-%d").ok()
}

fn done_on(h: &Habit, vals: &Values, d: NaiveDate) -> bool {
    vals.get(&(h.id.clone(), d)).is_some_and(|v| is_done(h, *v))
}

fn week_count(h: &Habit, vals: &Values, ws: NaiveDate, until: NaiveDate) -> u32 {
    (0..7)
        .map(|i| ws + Duration::days(i))
        .filter(|d| *d <= until && done_on(h, vals, *d))
        .count() as u32
}

/// Whether the habit is expected on day `d`. Weekly-quota habits stay due until
/// the week's quota is met (and on the day they were done).
pub fn due_on(h: &Habit, vals: &Values, d: NaiveDate) -> bool {
    if created(h).is_some_and(|c| d < c) {
        return false;
    }
    match h.schedule.kind.as_str() {
        "weekdays" => h.schedule.days.contains(&d.weekday().number_from_monday()),
        "per_week" => {
            let before = week_count(h, vals, week_start(d), d - Duration::days(1));
            before < h.schedule.times.max(1) || done_on(h, vals, d)
        }
        _ => true,
    }
}

/// Current and best streak. Days for daily/weekday habits, weeks for weekly quotas.
pub fn streaks(h: &Habit, vals: &Values, today: NaiveDate) -> (i64, i64) {
    let start = created(h).unwrap_or(today - Duration::days(400)).max(today - Duration::days(3650));
    if h.schedule.kind == "per_week" {
        let need = h.schedule.times.max(1);
        let met = |ws: NaiveDate| week_count(h, vals, ws, today) >= need;
        let mut ws = week_start(today);
        if !met(ws) {
            ws -= Duration::days(7); // the current week is still open
        }
        let mut current = 0;
        while ws >= week_start(start) && met(ws) {
            current += 1;
            ws -= Duration::days(7);
        }
        let (mut best, mut run) = (0, 0);
        let mut w = week_start(start);
        while w <= week_start(today) {
            if met(w) {
                run += 1;
                best = best.max(run);
            } else if w != week_start(today) {
                run = 0;
            }
            w += Duration::days(7);
        }
        return (current, best.max(current));
    }
    let mut d = today;
    if !done_on(h, vals, today) {
        d -= Duration::days(1); // today is not over yet
    }
    let mut current = 0;
    while d >= start {
        if due_on(h, vals, d) {
            if done_on(h, vals, d) {
                current += 1;
            } else {
                break;
            }
        }
        d -= Duration::days(1);
    }
    let (mut best, mut run) = (0, 0);
    let mut d = start;
    while d <= today {
        if due_on(h, vals, d) {
            if done_on(h, vals, d) {
                run += 1;
                best = best.max(run);
            } else if d != today {
                run = 0;
            }
        }
        d += Duration::days(1);
    }
    (current, best.max(current))
}

/// Share of due days done in the last `days` days (today counts only if done).
pub fn rate(h: &Habit, vals: &Values, today: NaiveDate, days: i64) -> Option<f64> {
    if h.schedule.kind == "per_week" {
        let need = h.schedule.times.max(1) as f64;
        let weeks = (days / 7).max(1);
        let mut total = 0.0;
        for i in 1..=weeks {
            let ws = week_start(today) - Duration::days(7 * i);
            if created(h).is_some_and(|c| ws + Duration::days(6) < c) {
                continue;
            }
            total += (week_count(h, vals, ws, today) as f64 / need).min(1.0);
        }
        return Some(total / weeks as f64);
    }
    let (mut due, mut done) = (0, 0);
    for i in 0..days {
        let d = today - Duration::days(i);
        if !due_on(h, vals, d) || (d == today && !done_on(h, vals, d)) {
            continue;
        }
        due += 1;
        if done_on(h, vals, d) {
            done += 1;
        }
    }
    (due > 0).then(|| done as f64 / due as f64)
}

/// (due, done) across all active habits on one day.
pub fn day_ratio(habits: &[Habit], vals: &Values, d: NaiveDate) -> (u32, u32) {
    let mut due = 0;
    let mut done = 0;
    for h in habits.iter().filter(|h| !h.archived) {
        if due_on(h, vals, d) {
            due += 1;
            if done_on(h, vals, d) {
                done += 1;
            }
        }
    }
    (due, done)
}

fn load_values(v: &Vault, from: NaiveDate, to: NaiveDate) -> Result<Values> {
    let mut vals = Values::new();
    for c in checkins(v, &from.format("%Y-%m-%d").to_string(), &to.format("%Y-%m-%d").to_string())? {
        if let Ok(d) = NaiveDate::parse_from_str(&c.date, "%Y-%m-%d") {
            vals.insert((c.habit, d), c.value);
        }
    }
    Ok(vals)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HabitStats {
    pub id: String,
    pub streak: i64,
    pub best: i64,
    pub rate30: Option<f64>,
    pub week_done: u32,
    pub due_today: bool,
    pub done_today: bool,
    pub value_today: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub habits: Vec<HabitStats>,
    pub today_due: u32,
    pub today_done: u32,
    pub perfect_days: u32,
    pub rate30: Option<f64>,
    pub longest_streak: i64,
}

pub fn summary(v: &Vault, today: &str) -> Result<Summary> {
    let t = parse_date(today)?;
    let habits: Vec<Habit> = list(v)?.into_iter().filter(|h| !h.archived).collect();
    let vals = load_values(v, t - Duration::days(3660), t)?;
    let mut out = vec![];
    let mut longest = 0;
    let mut rates = vec![];
    for h in &habits {
        let (streak, best) = streaks(h, &vals, t);
        longest = longest.max(best);
        let r = rate(h, &vals, t, 30);
        if let Some(r) = r {
            rates.push(r);
        }
        out.push(HabitStats {
            id: h.id.clone(),
            streak,
            best,
            rate30: r,
            week_done: week_count(h, &vals, week_start(t), t),
            due_today: due_on(h, &vals, t),
            done_today: done_on(h, &vals, t),
            value_today: *vals.get(&(h.id.clone(), t)).unwrap_or(&0.0),
        });
    }
    let (today_due, today_done) = day_ratio(&habits, &vals, t);
    let perfect_days = (1..=365)
        .map(|i| t - Duration::days(i))
        .filter(|d| {
            let (due, done) = day_ratio(&habits, &vals, *d);
            due > 0 && due == done
        })
        .count() as u32
        + u32::from(today_due > 0 && today_due == today_done);
    let rate30 = (!rates.is_empty()).then(|| rates.iter().sum::<f64>() / rates.len() as f64);
    Ok(Summary { habits: out, today_due, today_done, perfect_days, rate30, longest_streak: longest })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatDay {
    pub date: String,
    /// 0..1, or null when nothing was due
    pub ratio: Option<f64>,
}

/// Completion per day between `from` and `to`; for one habit if `habit` is given.
pub fn heatmap(v: &Vault, from: &str, to: &str, habit: Option<&str>) -> Result<Vec<HeatDay>> {
    let (f, t) = (parse_date(from)?, parse_date(to)?);
    let all: Vec<Habit> = list(v)?.into_iter().filter(|h| !h.archived).collect();
    let vals = load_values(v, f - Duration::days(7), t)?;
    let one = habit.and_then(|id| all.iter().find(|h| h.id == id));
    let mut out = vec![];
    let mut d = f;
    while d <= t {
        let ratio = match one {
            Some(h) => {
                let val = *vals.get(&(h.id.clone(), d)).unwrap_or(&0.0);
                if val > 0.0 {
                    Some(if h.kind == "check" { 1.0 } else { (val / h.target.max(1.0)).min(1.0) })
                } else if due_on(h, &vals, d) {
                    Some(0.0)
                } else {
                    None
                }
            }
            None => {
                let (due, done) = day_ratio(&all, &vals, d);
                (due > 0).then(|| done as f64 / due as f64)
            }
        };
        out.push(HeatDay { date: d.format("%Y-%m-%d").to_string(), ratio });
        d += Duration::days(1);
    }
    Ok(out)
}

/// Names of habits done on a day (shown on that day's journal entry).
pub fn done_on_day(v: &Vault, date: &str) -> Result<Vec<Habit>> {
    let d = parse_date(date)?;
    let vals = load_values(v, d, d)?;
    Ok(list(v)?.into_iter().filter(|h| done_on(h, &vals, d)).collect())
}

#[allow(dead_code)]
pub fn reindex_logs(v: &Vault) -> Result<()> {
    index::full_scan(&v.db(), &v.root).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        parse_date(s).unwrap()
    }
    fn habit(kind: &str, sched: Schedule) -> Habit {
        Habit {
            id: "h".into(),
            path: String::new(),
            name: "H".into(),
            icon: String::new(),
            color: String::new(),
            kind: kind.into(),
            target: 3.0,
            unit: String::new(),
            schedule: sched,
            area: String::new(),
            archived: false,
            created: "2026-11-01".into(),
            order: 0,
            notes: None,
        }
    }
    fn vals(days: &[(&str, f64)]) -> Values {
        days.iter().map(|(s, v)| (("h".to_string(), d(s)), *v)).collect()
    }

    #[test]
    fn daily_streak_with_grace_for_today() {
        let h = habit("check", Schedule::default());
        let v = vals(&[("2026-12-11", 1.0), ("2026-12-12", 1.0), ("2026-12-13", 1.0), ("2026-12-09", 1.0)]);
        assert_eq!(streaks(&h, &v, d("2026-12-14")).0, 3); // today not done yet: still 3
        let mut v2 = v.clone();
        v2.insert(("h".into(), d("2026-12-14")), 1.0);
        assert_eq!(streaks(&h, &v2, d("2026-12-14")), (4, 4));
    }

    #[test]
    fn count_habit_needs_target() {
        let h = habit("count", Schedule::default());
        let v = vals(&[("2026-12-13", 2.0), ("2026-12-12", 3.0)]);
        assert_eq!(streaks(&h, &v, d("2026-12-14")).0, 0); // 2 < 3 on the 13th
        assert!(is_done(&h, 3.0));
    }

    #[test]
    fn weekday_schedule_skips_off_days() {
        // Mon, Wed, Fri
        let h = habit("check", Schedule { kind: "weekdays".into(), days: vec![1, 3, 5], times: 0 });
        // 2026-12-07 Mon, 09 Wed, 11 Fri, 14 Mon
        let v = vals(&[("2026-12-07", 1.0), ("2026-12-09", 1.0), ("2026-12-11", 1.0), ("2026-12-14", 1.0)]);
        assert_eq!(streaks(&h, &v, d("2026-12-14")).0, 4);
        assert!(!due_on(&h, &v, d("2026-12-13"))); // Sunday
    }

    #[test]
    fn weekly_quota_streak_in_weeks() {
        let h = habit("check", Schedule { kind: "per_week".into(), days: vec![], times: 2 });
        // week of Nov 30: 2 done; week of Dec 7: 2 done; current week (Dec 14): 1 so far
        let v = vals(&[("2026-12-01", 1.0), ("2026-12-03", 1.0), ("2026-12-08", 1.0), ("2026-12-10", 1.0), ("2026-12-14", 1.0)]);
        assert_eq!(streaks(&h, &v, d("2026-12-14")).0, 2);
        // quota met by Thursday → not due Friday
        assert!(!due_on(&h, &v, d("2026-12-11")));
        assert!(due_on(&h, &v, d("2026-12-15")));
    }

    #[test]
    fn not_due_before_created() {
        let h = habit("check", Schedule::default());
        assert!(!due_on(&h, &Values::new(), d("2026-10-31")));
        assert_eq!(rate(&h, &Values::new(), d("2026-11-02"), 30), Some(0.0));
    }
}
