//! Journal: one Markdown file per day at `Journal/YYYY/MM/YYYY-MM-DD.md`.

use crate::{index, markdown, vault::Vault};
use anyhow::{bail, Result};
use chrono::{Datelike, Duration, NaiveDate};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_yaml::Value;
use std::collections::HashSet;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub date: String,
    pub path: String,
    pub exists: bool,
    pub title: String,
    pub mood: Option<i64>,
    pub energy: Option<i64>,
    pub tags: Vec<String>,
    pub body: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EntrySummary {
    pub date: String,
    pub path: String,
    pub title: String,
    pub mood: Option<i64>,
    pub energy: Option<i64>,
    pub words: i64,
    pub excerpt: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DayPoint {
    pub date: String,
    pub mood: Option<i64>,
    pub energy: Option<i64>,
    pub words: i64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub streak: i64,
    pub best_streak: i64,
    pub entries: i64,
    pub words: i64,
    pub mood_avg_30: Option<f64>,
    pub energy_avg_30: Option<f64>,
    pub written_today: bool,
}

pub fn parse_date(s: &str) -> Result<NaiveDate> {
    match NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        Ok(d) => Ok(d),
        Err(_) => bail!("invalid date: {s}"),
    }
}

pub fn path_for(date: NaiveDate) -> String {
    format!("Journal/{:04}/{:02}/{}.md", date.year(), date.month(), date.format("%Y-%m-%d"))
}

/// The day's file, or an unsaved entry pre-filled from the default template.
pub fn get(v: &Vault, date: &str) -> Result<Entry> {
    let d = parse_date(date)?;
    let rel = path_for(d);
    match v.read(&rel) {
        Some(src) => {
            let doc = markdown::parse(&src);
            Ok(Entry {
                date: date.into(),
                path: rel,
                exists: true,
                title: markdown::get_str(&doc.fm, "title").unwrap_or_default(),
                mood: markdown::get_i64(&doc.fm, "mood"),
                energy: markdown::get_i64(&doc.fm, "energy"),
                tags: markdown::get_list(&doc.fm, "tags"),
                body: doc.body,
            })
        }
        None => Ok(Entry {
            date: date.into(),
            path: rel,
            exists: false,
            body: render_template(&template_body(v, "Daily"), d),
            ..Default::default()
        }),
    }
}

/// Merge the edited fields into the file, keeping any frontmatter keys the app
/// does not manage. Renaming the title rewrites `[[old title]]` links.
pub fn save(v: &Vault, e: &Entry) -> Result<Entry> {
    let d = parse_date(&e.date)?;
    let rel = path_for(d);
    let mut doc = v.read(&rel).map(|s| markdown::parse(&s)).unwrap_or_default();
    let old_title = markdown::get_str(&doc.fm, "title").unwrap_or_default();
    let fm = &mut doc.fm;
    if markdown::get(fm, "id").is_none() {
        markdown::set(fm, "id", Value::String(format!("journal-{}", e.date)));
    }
    markdown::set(fm, "date", Value::String(e.date.clone()));
    markdown::set(fm, "title", markdown::str_val(e.title.trim()));
    markdown::set(fm, "mood", e.mood.map_or(Value::Null, |m| Value::from(m.clamp(1, 5))));
    markdown::set(fm, "energy", e.energy.map_or(Value::Null, |m| Value::from(m.clamp(1, 5))));
    markdown::set(fm, "tags", markdown::list_val(&e.tags));
    doc.body = e.body.clone();
    v.write(&rel, &markdown::render(&doc))?;
    if !old_title.is_empty() && !e.title.trim().is_empty() && old_title != e.title.trim() {
        v.rewrite_links(&old_title, e.title.trim())?;
    }
    get(v, &e.date)
}

/// Add a timestamped line to the end of a day's entry (creating it from the
/// template if needed). Used by quick capture.
pub fn append(v: &Vault, date: &str, text: &str) -> Result<Entry> {
    let mut e = get(v, date)?;
    let time = chrono::Local::now().format("%H:%M");
    let lines: Vec<&str> = text.trim().lines().collect();
    let mut add = format!("- {time} · {}", lines.first().copied().unwrap_or(""));
    for l in lines.iter().skip(1) {
        add.push_str(&format!("\n  {l}"));
    }
    let body = e.body.trim_end();
    e.body = if body.is_empty() { format!("{add}\n") } else { format!("{body}\n{add}\n") };
    save(v, &e)
}

pub fn delete(v: &Vault, date: &str) -> Result<()> {
    v.remove_to_trash(&path_for(parse_date(date)?))
}

fn summary_from_row(r: &rusqlite::Row) -> rusqlite::Result<EntrySummary> {
    let body: String = r.get(6)?;
    Ok(EntrySummary {
        date: r.get(0)?,
        path: r.get(1)?,
        title: r.get(2)?,
        mood: r.get(3)?,
        energy: r.get(4)?,
        words: r.get(5)?,
        excerpt: markdown::excerpt(&body, 140),
    })
}

const SUMMARY_SQL: &str = "SELECT j.date, j.path, j.title, j.mood, j.energy, j.words, COALESCE(f.body,'')
    FROM journal j LEFT JOIN files f ON f.path=j.path";

pub fn list(v: &Vault, limit: i64, before: Option<&str>) -> Result<Vec<EntrySummary>> {
    let db = v.db();
    let mut st = db.prepare(&format!("{SUMMARY_SQL} WHERE j.date < ?1 ORDER BY j.date DESC LIMIT ?2"))?;
    let rows = st.query_map(params![before.unwrap_or("9999-99-99"), limit], summary_from_row)?;
    Ok(rows.flatten().collect())
}

/// Daily points between two dates (inclusive) for calendars and charts.
pub fn range(v: &Vault, from: &str, to: &str) -> Result<Vec<DayPoint>> {
    let db = v.db();
    let mut st = db.prepare("SELECT date, mood, energy, words FROM journal WHERE date BETWEEN ?1 AND ?2 ORDER BY date")?;
    let rows = st.query_map(params![from, to], |r| {
        Ok(DayPoint { date: r.get(0)?, mood: r.get(1)?, energy: r.get(2)?, words: r.get(3)? })
    })?;
    Ok(rows.flatten().collect())
}

/// Entries written on the same month and day in earlier years.
pub fn on_this_day(v: &Vault, date: &str) -> Result<Vec<EntrySummary>> {
    let d = parse_date(date)?;
    let md = d.format("-%m-%d").to_string();
    let db = v.db();
    let mut st = db.prepare(&format!("{SUMMARY_SQL} WHERE substr(j.date,5)=?1 AND j.date < ?2 ORDER BY j.date DESC LIMIT 5"))?;
    let rows = st.query_map(params![md, date], summary_from_row)?;
    Ok(rows.flatten().collect())
}

/// A day "counts" for the streak once something real was written.
fn written_dates(v: &Vault) -> Result<HashSet<NaiveDate>> {
    let db = v.db();
    let mut st = db.prepare("SELECT date FROM journal WHERE words > 0 OR title != '' OR mood IS NOT NULL")?;
    let rows = st.query_map([], |r| r.get::<_, String>(0))?;
    Ok(rows.flatten().filter_map(|s| NaiveDate::parse_from_str(&s, "%Y-%m-%d").ok()).collect())
}

pub fn streaks(dates: &HashSet<NaiveDate>, today: NaiveDate) -> (i64, i64) {
    // current: today counts if written; otherwise the streak may still end yesterday
    let mut d = if dates.contains(&today) { today } else { today - Duration::days(1) };
    let mut current = 0;
    while dates.contains(&d) {
        current += 1;
        d -= Duration::days(1);
    }
    let mut sorted: Vec<_> = dates.iter().copied().collect();
    sorted.sort();
    let (mut best, mut run, mut prev): (i64, i64, Option<NaiveDate>) = (0, 0, None);
    for d in sorted {
        run = if prev == Some(d - Duration::days(1)) { run + 1 } else { 1 };
        best = best.max(run);
        prev = Some(d);
    }
    (current, best.max(current))
}

pub fn stats(v: &Vault, today: &str) -> Result<Stats> {
    let t = parse_date(today)?;
    let dates = written_dates(v)?;
    let (streak, best_streak) = streaks(&dates, t);
    let db = v.db();
    let (entries, words): (i64, i64) =
        db.query_row("SELECT count(*), COALESCE(sum(words),0) FROM journal", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let from = (t - Duration::days(29)).format("%Y-%m-%d").to_string();
    let (mood_avg_30, energy_avg_30): (Option<f64>, Option<f64>) = db.query_row(
        "SELECT avg(mood), avg(energy) FROM journal WHERE date BETWEEN ?1 AND ?2",
        params![from, today],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Stats { streak, best_streak, entries, words, mood_avg_30, energy_avg_30, written_today: dates.contains(&t) })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub module: String,
    pub title: String,
    pub date: Option<String>,
    pub snippet: String,
}

/// Full-text search across all indexed Markdown (journal, habits, notes).
pub fn search(v: &Vault, q: &str, module: Option<&str>, limit: i64) -> Result<Vec<SearchHit>> {
    let Some(fq) = index::fts_query(q) else { return Ok(vec![]) };
    let db = v.db();
    let mut st = db.prepare(
        "SELECT fts.path, f.module, f.title, snippet(fts, 2, '«', '»', '…', 14)
         FROM fts JOIN files f ON f.path = fts.path
         WHERE fts MATCH ?1 AND (?2 IS NULL OR f.module = ?2)
         ORDER BY rank LIMIT ?3",
    )?;
    let rows = st.query_map(params![fq, module, limit], |r| {
        let path: String = r.get(0)?;
        let module: String = r.get(1)?;
        let date = (module == "journal").then(|| stem(&path));
        Ok(SearchHit { path, module, title: r.get(2)?, date, snippet: r.get(3)? })
    })?;
    Ok(rows.flatten().collect())
}

pub fn stem(path: &str) -> String {
    std::path::Path::new(path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

// ---------- templates ----------

const BUILTIN_DAILY: &str = "## What happened\n\n\n## Grateful for\n- \n\n## Tomorrow\n- [ ] \n";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub name: String,
    pub path: String,
    pub icon: String,
}

pub fn templates(v: &Vault) -> Result<Vec<Template>> {
    let db = v.db();
    let mut st = db.prepare("SELECT path, fm FROM files WHERE module='template' ORDER BY path")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    Ok(rows
        .flatten()
        .filter_map(|(path, fm)| {
            let fm: serde_json::Value = serde_json::from_str(&fm).unwrap_or_default();
            let target = fm.get("for").and_then(|x| x.as_str()).unwrap_or("journal");
            (target == "journal").then(|| Template {
                name: stem(&path),
                icon: fm.get("icon").and_then(|x| x.as_str()).unwrap_or("📄").to_string(),
                path,
            })
        })
        .collect())
}

fn template_body(v: &Vault, name: &str) -> String {
    v.read(&format!("Templates/{name}.md"))
        .map(|s| markdown::parse(&s).body)
        .unwrap_or_else(|| BUILTIN_DAILY.to_string())
}

pub fn apply_template(v: &Vault, name: &str, date: &str) -> Result<String> {
    Ok(render_template(&template_body(v, name), parse_date(date)?))
}

/// `{{date}}`, `{{weekday}}`, `{{long_date}}`, `{{yesterday}}`, `{{tomorrow}}`, `{{week}}`.
pub fn render_template(tpl: &str, d: NaiveDate) -> String {
    tpl.replace("{{date}}", &d.format("%Y-%m-%d").to_string())
        .replace("{{weekday}}", &d.format("%A").to_string())
        .replace("{{long_date}}", &d.format("%A, %B %-d, %Y").to_string())
        .replace("{{yesterday}}", &(d - Duration::days(1)).format("%Y-%m-%d").to_string())
        .replace("{{tomorrow}}", &(d + Duration::days(1)).format("%Y-%m-%d").to_string())
        .replace("{{week}}", &d.iso_week().week().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        parse_date(s).unwrap()
    }

    #[test]
    fn streak_counts_back_and_allows_today_unwritten() {
        let dates: HashSet<_> = ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-01", "2026-12-02"]
            .iter()
            .map(|s| d(s))
            .collect();
        assert_eq!(streaks(&dates, d("2026-12-14")), (4, 4)); // today empty: streak ends yesterday
        assert_eq!(streaks(&dates, d("2026-12-13")), (4, 4));
        assert_eq!(streaks(&dates, d("2026-12-16")), (0, 4)); // gap of two days breaks it
    }

    #[test]
    fn template_variables() {
        let out = render_template("# {{long_date}} ({{weekday}}) [[{{yesterday}}]]", d("2026-12-14"));
        assert_eq!(out, "# Monday, December 14, 2026 (Monday) [[2026-12-13]]");
    }

    #[test]
    fn append_adds_timestamped_lines() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let e = append(&v, "2026-12-15", "Idea for the thesis\nwith a second line").unwrap();
        assert!(e.exists);
        assert!(e.body.contains("· Idea for the thesis\n  with a second line"));
        let e = append(&v, "2026-12-15", "Another thought").unwrap();
        assert_eq!(e.body.matches(" · ").count(), 2);
    }

    #[test]
    fn path_layout() {
        assert_eq!(path_for(d("2026-03-05")), "Journal/2026/03/2026-03-05.md");
    }
}
