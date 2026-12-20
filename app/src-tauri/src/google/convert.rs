//! Converting between Google events and event files.
use super::*;

/// (local date, local time or None for all-day) from a Google start/end object.
pub(super) fn g_time(t: &Json) -> Option<(NaiveDate, Option<NaiveTime>)> {
    if let Some(d) = t["date"].as_str() {
        return Some((NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()?, None));
    }
    let dt = DateTime::parse_from_rfc3339(t["dateTime"].as_str()?).ok()?.with_timezone(&Local).naive_local();
    Some((dt.date(), Some(dt.time())))
}

pub(super) fn ymd(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

pub(super) fn html_to_text(s: &str) -> String {
    if !s.contains('<') && !s.contains("&") {
        return s.to_string();
    }
    let s = regex::Regex::new(r"(?i)<br\s*/?>|</p>|</div>|</li>").unwrap().replace_all(s, "\n");
    let s = regex::Regex::new(r"(?i)<a [^>]*href=.([^\x22']+).[^>]*>([^<]*)</a>").unwrap().replace_all(&s, |c: &regex::Captures| {
        if &c[1] == &c[2] { c[1].to_string() } else { format!("[{}]({})", &c[2], &c[1]) }
    });
    let s = regex::Regex::new(r"<[^>]+>").unwrap().replace_all(&s, "");
    s.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&")
}

/// What a Google event says, in event-file terms.
#[derive(Debug, Default, Clone)]
pub(super) struct Fields {
    pub(super) title: String,
    pub(super) date: NaiveDate,
    pub(super) end_date: Option<NaiveDate>,
    pub(super) start: Option<String>,
    pub(super) end: Option<String>,
    pub(super) repeat: Option<String>,
    pub(super) exdates: Vec<String>,
    pub(super) location: String,
    pub(super) notes: String,
}

pub(super) fn from_google(g: &Json) -> Option<Fields> {
    let (sd, st) = g_time(&g["start"])?;
    let (ed, et) = g_time(&g["end"]).unwrap_or((sd, st));
    let (end_date, start, end) = match (st, et) {
        (None, _) => {
            let last = ed - Duration::days(1); // Google's all-day end date is exclusive
            ((last > sd).then_some(last), None, None)
        }
        (Some(s), e) => ((ed > sd).then_some(ed), Some(s.format("%H:%M").to_string()), e.map(|e| e.format("%H:%M").to_string())),
    };
    let mut repeat = None;
    let mut exdates = vec![];
    for line in g["recurrence"].as_array().cloned().unwrap_or_default().iter().filter_map(|x| x.as_str()) {
        if let Some(r) = line.strip_prefix("RRULE:") {
            // UNTIL in UTC (20261231T155959Z) → the local date
            let fixed: Vec<String> = r
                .split(';')
                .map(|p| match p.split_once('=') {
                    Some(("UNTIL", u)) if u.len() > 8 => calendar::ics_time(u, "")
                        .map(|(dt, _, tz, utc)| format!("UNTIL={}", calendar::to_local(dt, tz, utc).format("%Y%m%d")))
                        .unwrap_or_else(|| p.to_string()),
                    _ => p.to_string(),
                })
                .collect();
            repeat = Some(fixed.join(";"));
        } else if let Some(rest) = line.strip_prefix("EXDATE") {
            let (params, values) = rest.trim_start_matches(';').split_once(':').unwrap_or(("", rest.trim_start_matches(':')));
            for val in values.split(',') {
                if let Some((dt, _, tz, utc)) = calendar::ics_time(val, params) {
                    exdates.push(ymd(calendar::to_local(dt, tz, utc).date()));
                }
            }
        }
    }
    Some(Fields {
        title: g["summary"].as_str().map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or("(No title)").to_string(),
        date: sd,
        end_date,
        start,
        end,
        repeat,
        exdates,
        location: g["location"].as_str().unwrap_or("").to_string(),
        notes: html_to_text(g["description"].as_str().unwrap_or("")),
    })
}

/// This Mac's time zone name (e.g. Asia/Manila), for repeating events.
pub(super) fn local_tz() -> Option<String> {
    let p = fs::read_link("/etc/localtime").ok()?;
    let s = p.to_string_lossy();
    Some(s.split("zoneinfo/").nth(1)?.to_string()).filter(|z| z.parse::<chrono_tz::Tz>().is_ok())
}

pub(super) fn rfc3339(d: NaiveDate, hm: &str) -> Option<String> {
    let t = NaiveTime::parse_from_str(hm, "%H:%M").ok()?;
    let dt = d.and_time(t).and_local_timezone(Local).earliest()?;
    Some(dt.to_rfc3339())
}

/// The Google event body for an event file. `full` adds explicit nulls so a
/// PATCH clears what the file no longer has.
pub(super) fn to_google(fm: &serde_yaml::Mapping, body: &str, tz: &str, instance: bool) -> Result<Json> {
    let s = |k: &str| markdown::get_str(fm, k).filter(|x| !x.trim().is_empty());
    let date = journal::parse_date(&s("date").ok_or_else(|| anyhow!("event has no date"))?)?;
    let end_date = s("end_date").and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()).filter(|d| *d > date);
    let start = s("start");
    let all_day = markdown::get_bool(fm, "all_day").unwrap_or(start.is_none()) || start.is_none();
    let (gs, ge) = if all_day {
        (json!({"date": ymd(date), "dateTime": null, "timeZone": null}), json!({"date": ymd(end_date.unwrap_or(date) + Duration::days(1)), "dateTime": null, "timeZone": null}))
    } else {
        let st = start.unwrap();
        let begin = rfc3339(date, &st).ok_or_else(|| anyhow!("bad start time"))?;
        let mut finish = s("end").and_then(|e| rfc3339(end_date.unwrap_or(date), &e)).unwrap_or_default();
        if finish.is_empty() || finish <= begin {
            let t = NaiveTime::parse_from_str(&st, "%H:%M")?;
            let dt = date.and_time(t) + Duration::hours(1);
            finish = dt.and_local_timezone(Local).earliest().map(|x| x.to_rfc3339()).unwrap_or(begin.clone());
        }
        (json!({"dateTime": begin, "date": null, "timeZone": tz}), json!({"dateTime": finish, "date": null, "timeZone": tz}))
    };
    let mut g = json!({
        "summary": s("title").unwrap_or_else(|| "(No title)".into()),
        "location": s("location").unwrap_or_default(),
        "description": body.trim(),
        "start": gs,
        "end": ge,
    });
    if !instance {
        let mut rec = vec![];
        if let Some(r) = s("repeat") {
            let r = r.trim_start_matches("RRULE:");
            // Google wants UNTIL as a UTC date-time for timed events
            let r: Vec<String> = r
                .split(';')
                .map(|p| match p.split_once('=') {
                    Some(("UNTIL", u)) if u.len() == 8 && !all_day => format!("UNTIL={u}T235959Z"),
                    _ => p.to_string(),
                })
                .collect();
            rec.push(format!("RRULE:{}", r.join(";")));
            let start_hm = s("start").unwrap_or_default().replace(':', "");
            for d in markdown::get_list(fm, "exdates") {
                let compact = d.replace('-', "");
                rec.push(if all_day { format!("EXDATE;VALUE=DATE:{compact}") } else { format!("EXDATE;TZID={tz}:{compact}T{start_hm}00") });
            }
        }
        g["recurrence"] = json!(rec);
    }
    Ok(g)
}

/// Fingerprint of what we sync, to notice local edits.
pub(super) fn hash(fm: &serde_yaml::Mapping, body: &str) -> String {
    let s = |k: &str| markdown::get_str(fm, k).unwrap_or_default();
    let all_day = markdown::get_bool(fm, "all_day").unwrap_or(false);
    let key = format!(
        "{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}",
        s("title").trim(),
        s("date"),
        s("end_date"),
        s("start"),
        s("end"),
        all_day,
        s("repeat"),
        s("location").trim(),
        markdown::get_list(fm, "exdates").join(","),
        s("calendar"),
        body.trim()
    );
    b64url(&sha2::Sha256::digest(key.as_bytes())[..12])
}
