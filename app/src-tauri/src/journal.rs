//! Journal: one Markdown file per day at `Journal/YYYY/MM/YYYY-MM-DD.md`.

use crate::{index, markdown, vault::Vault};
use anyhow::{bail, Context, Result};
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
    v.inside(&rel)?;
    match v.load(&rel) {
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
            body: render_template(&template_body(v, &default_template(v)), d),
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
        v.rewrite_links(&old_title, e.title.trim(), &rel)?;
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
    let saved = save(v, &e)?;
    // a journal page open on this day still holds the old text: its next save must keep this line
    v.mark_unseen(&saved.path);
    Ok(saved)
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

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    /// Words to look for (title and text). Empty: every entry.
    #[serde(default)]
    pub query: String,
    /// Inclusive date bounds, YYYY-MM-DD.
    pub from: Option<String>,
    pub to: Option<String>,
    /// Entries must carry every one of these tags.
    #[serde(default)]
    pub tags: Vec<String>,
    pub limit: Option<i64>,
}

/// Entries matching words, a date range and tags, newest first (best match
/// first when searching words). With words, `excerpt` is a «marked» snippet.
pub fn find(v: &Vault, f: &Filter) -> Result<Vec<EntrySummary>> {
    let db = v.db();
    let mut sql = String::new();
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = vec![];
    let fq = index::fts_query(&f.query);
    if let Some(fq) = &fq {
        sql.push_str("SELECT j.date, j.path, j.title, j.mood, j.energy, j.words, snippet(fts, 2, '«', '»', '…', 14)
            FROM fts JOIN journal j ON j.path = fts.path WHERE fts MATCH ?");
        args.push(Box::new(fq.clone()));
    } else {
        sql.push_str(SUMMARY_SQL);
        sql.push_str(" WHERE 1=1");
    }
    if let Some(from) = &f.from {
        sql.push_str(" AND j.date >= ?");
        args.push(Box::new(from.clone()));
    }
    if let Some(to) = &f.to {
        sql.push_str(" AND j.date <= ?");
        args.push(Box::new(to.clone()));
    }
    for t in &f.tags {
        sql.push_str(" AND EXISTS (SELECT 1 FROM json_each(j.tags) WHERE lower(value) = lower(?))");
        args.push(Box::new(t.clone()));
    }
    sql.push_str(if fq.is_some() { " ORDER BY rank LIMIT ?" } else { " ORDER BY j.date DESC LIMIT ?" });
    args.push(Box::new(f.limit.unwrap_or(200)));
    let mut st = db.prepare(&sql)?;
    let rows = st.query_map(rusqlite::params_from_iter(args.iter().map(|a| a.as_ref())), |r| {
        if fq.is_some() {
            Ok(EntrySummary {
                date: r.get(0)?, path: r.get(1)?, title: r.get(2)?, mood: r.get(3)?, energy: r.get(4)?, words: r.get(5)?, excerpt: r.get(6)?,
            })
        } else {
            summary_from_row(r)
        }
    })?;
    Ok(rows.flatten().collect())
}

/// Every tag used in the journal with how many entries carry it, most used first.
pub fn tags(v: &Vault) -> Result<Vec<(String, i64)>> {
    let db = v.db();
    let mut st = db.prepare(
        "SELECT value, COUNT(*) n FROM journal, json_each(journal.tags) GROUP BY lower(value) ORDER BY n DESC, value COLLATE NOCASE",
    )?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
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

/// The built-in empty template. It has no file; choosing it gives an empty page.
pub const BLANK: &str = "Blank";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub name: String,
    pub path: String,
    pub icon: String,
    /// New days start from this template.
    pub is_default: bool,
}

#[derive(Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDoc {
    pub name: String,
    pub icon: String,
    pub body: String,
}

/// Templates are for the journal (new days) or for notes (new notes); the
/// `for:` field of a template file says which. Files without it are journal
/// templates, as before notes had templates.
fn target_of(target: &str) -> &'static str {
    if target == "note" { "note" } else { "journal" }
}

fn settings_file(target: &str) -> &'static str {
    if target_of(target) == "note" { "notes.json" } else { "journal.json" }
}

/// The template new days start from (vault setting, "Daily" if unset).
pub fn default_template(v: &Vault) -> String {
    default_for(v, "journal")
}

/// The template new pages start from: "Daily" for the journal, Blank for notes.
pub fn default_for(v: &Vault, target: &str) -> String {
    v.read_json(settings_file(target))
        .and_then(|j| j.get("template").and_then(|x| x.as_str()).map(String::from))
        .unwrap_or_else(|| if target_of(target) == "note" { BLANK.into() } else { "Daily".into() })
}

#[cfg(test)]
pub fn set_default_template(v: &Vault, name: &str) -> Result<()> {
    set_default_for(v, "journal", name)
}

pub fn set_default_for(v: &Vault, target: &str, name: &str) -> Result<()> {
    let file = settings_file(target);
    let mut j = v.read_json(file).unwrap_or_else(|| serde_json::json!({}));
    j["template"] = serde_json::Value::String(name.to_string());
    v.write_json(file, &j)
}

/// Blank first, then the template files meant for the journal.
#[cfg(test)]
pub fn templates(v: &Vault) -> Result<Vec<Template>> {
    templates_for(v, "journal")
}

/// Blank first, then the template files meant for `target`.
pub fn templates_for(v: &Vault, target: &str) -> Result<Vec<Template>> {
    let want = target_of(target);
    let def = default_for(v, want);
    let db = v.db();
    let mut st = db.prepare("SELECT path, fm FROM files WHERE module='template' ORDER BY path COLLATE NOCASE")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = vec![Template { name: BLANK.into(), path: String::new(), icon: String::new(), is_default: def == BLANK }];
    out.extend(rows.flatten().filter_map(|(path, fm)| {
        let fm: serde_json::Value = serde_json::from_str(&fm).unwrap_or_default();
        let target = fm.get("for").and_then(|x| x.as_str()).unwrap_or("journal");
        let name = stem(&path);
        (target == want && name != BLANK).then(|| Template {
            is_default: name == def,
            name,
            icon: fm.get("icon").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            path,
        })
    }));
    Ok(out)
}

fn template_body(v: &Vault, name: &str) -> String {
    if name == BLANK {
        return String::new();
    }
    v.read(&format!("Templates/{name}.md"))
        .map(|s| markdown::parse(&s).body)
        .unwrap_or_else(|| if name == "Daily" { BUILTIN_DAILY.to_string() } else { String::new() })
}

/// A note template's text for a new note called `title`, variables filled in
/// with today's date.
pub fn note_template(v: &Vault, name: &str, title: &str) -> String {
    render_template(&template_body(v, name), chrono::Local::now().date_naive()).replace("{{title}}", title)
}

pub fn apply_template(v: &Vault, name: &str, date: &str) -> Result<String> {
    Ok(render_template(&template_body(v, name), parse_date(date)?))
}

/// A template's raw text (variables not filled in), for editing.
pub fn template_get(v: &Vault, name: &str) -> Result<TemplateDoc> {
    let src = v.read(&format!("Templates/{name}.md")).with_context(|| format!("no template called {name}"))?;
    let doc = markdown::parse(&src);
    Ok(TemplateDoc {
        name: name.into(),
        icon: markdown::get_str(&doc.fm, "icon").unwrap_or_default(),
        body: doc.body.trim_start_matches('\n').to_string(),
    })
}

/// Create a template, or update one (`old` is its current name; renaming
/// moves the file and keeps it the default if it was).
#[cfg(test)]
pub fn template_save(v: &Vault, old: Option<&str>, t: &TemplateDoc) -> Result<String> {
    template_save_for(v, "journal", old, t)
}

pub fn template_save_for(v: &Vault, target: &str, old: Option<&str>, t: &TemplateDoc) -> Result<String> {
    let target = target_of(target);
    let name = markdown::safe_filename(t.name.trim());
    if name.is_empty() || name.starts_with('.') {
        bail!("Give the template a name");
    }
    if name.eq_ignore_ascii_case(BLANK) {
        bail!("\"Blank\" is the built-in empty template. Pick another name");
    }
    let rel = format!("Templates/{name}.md");
    let old_rel = old.map(|o| format!("Templates/{o}.md"));
    let same = old_rel.as_deref().is_some_and(|o| o.eq_ignore_ascii_case(&rel));
    if !same && v.abs(&rel).exists() {
        bail!("There is already a template called {name}");
    }
    let mut doc = old_rel.as_deref().and_then(|o| v.read(o)).map(|s| markdown::parse(&s)).unwrap_or_default();
    if markdown::get(&doc.fm, "for").is_none() {
        markdown::set(&mut doc.fm, "for", Value::String(target.into()));
    }
    markdown::set(&mut doc.fm, "icon", markdown::str_val(t.icon.trim()));
    doc.body = format!("\n{}", t.body.trim_start_matches('\n'));
    if let (Some(o), Some(orel)) = (old, old_rel.as_deref()) {
        if orel != rel && v.abs(orel).exists() {
            if same {
                // case-only rename on a case-insensitive disk
                let tmp = format!("Templates/{name}.renaming");
                std::fs::rename(v.abs(orel), v.abs(&tmp))?;
                std::fs::rename(v.abs(&tmp), v.abs(&rel))?;
                crate::index::remove_file(&v.db(), orel)?;
            } else {
                v.rename(orel, &rel)?;
            }
        }
        if default_for(v, target) == o {
            set_default_for(v, target, &name)?;
        }
    }
    v.write(&rel, &markdown::render(&doc))?;
    Ok(name)
}

/// Move a template file to the trash. If it was the default, new days start blank.
#[cfg(test)]
pub fn template_delete(v: &Vault, name: &str) -> Result<()> {
    template_delete_for(v, "journal", name)
}

pub fn template_delete_for(v: &Vault, target: &str, name: &str) -> Result<()> {
    v.remove_to_trash(&format!("Templates/{name}.md"))?;
    if default_for(v, target) == name {
        set_default_for(v, target, BLANK)?;
    }
    Ok(())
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
    fn templates_write_rename_default_and_blank() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let t = |name: &str, body: &str| TemplateDoc { name: name.into(), icon: "x".into(), body: body.into() };
        assert_eq!(template_save(&v, None, &t("Gym day", "## Lifts {{date}}\n")).unwrap(), "Gym day");
        assert!(template_save(&v, None, &t("Gym day", "")).is_err());
        assert!(template_save(&v, None, &t("blank", "")).is_err());
        assert_eq!(template_get(&v, "Gym day").unwrap().body, "## Lifts {{date}}\n");
        set_default_template(&v, "Gym day").unwrap();
        assert_eq!(get(&v, "2026-12-16").unwrap().body, "## Lifts 2026-12-16\n");
        template_save(&v, Some("Gym day"), &t("Leg day", "## Legs\n")).unwrap();
        assert!(!v.abs("Templates/Gym day.md").exists());
        assert_eq!(default_template(&v), "Leg day");
        let names: Vec<_> = templates(&v).unwrap().into_iter().map(|t| (t.name, t.is_default)).collect();
        assert_eq!(names[0], ("Blank".to_string(), false));
        assert!(names.contains(&("Leg day".to_string(), true)));
        template_delete(&v, "Leg day").unwrap();
        assert_eq!(default_template(&v), BLANK);
        assert_eq!(get(&v, "2026-12-16").unwrap().body, "");
    }

    #[test]
    fn note_templates_are_kept_apart_from_journal_ones() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let t = |name: &str, body: &str| TemplateDoc { name: name.into(), icon: "".into(), body: body.into() };
        template_save_for(&v, "note", None, &t("Book", "# {{title}}\n**Author:** \n")).unwrap();
        template_save(&v, None, &t("Gym day", "## Lifts\n")).unwrap();
        let names = |target| templates_for(&v, target).unwrap().into_iter().map(|t| t.name).collect::<Vec<_>>();
        assert_eq!(names("note"), ["Blank", "Book"]);
        assert!(!names("journal").contains(&"Book".to_string()));
        assert_eq!(default_for(&v, "note"), BLANK);
        set_default_for(&v, "note", "Book").unwrap();
        assert_eq!(default_template(&v), "Daily"); // the journal's default is untouched
        assert_eq!(note_template(&v, "Book", "Dune"), "# Dune\n**Author:** \n");
        template_delete_for(&v, "note", "Book").unwrap();
        assert_eq!(default_for(&v, "note"), BLANK);
    }

    #[test]
    fn find_filters_by_words_dates_and_tags() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let mk = |date: &str, body: &str, tags: &[&str]| {
            save(&v, &Entry { date: date.into(), body: body.into(), tags: tags.iter().map(|s| s.to_string()).collect(), ..Default::default() }).unwrap();
        };
        mk("2025-03-02", "Ran in the rain", &["running"]);
        mk("2026-03-10", "Long run by the bay", &["running", "Health"]);
        mk("2026-04-01", "Thesis writing", &["school"]);
        let f = |q: &str, from: Option<&str>, to: Option<&str>, tags: &[&str]| {
            find(&v, &Filter { query: q.into(), from: from.map(Into::into), to: to.map(Into::into), tags: tags.iter().map(|s| s.to_string()).collect(), limit: None })
                .unwrap().into_iter().map(|e| e.date).collect::<Vec<_>>()
        };
        assert_eq!(f("", None, None, &[]), ["2026-04-01", "2026-03-10", "2025-03-02"]);
        assert_eq!(f("", Some("2026-01-01"), Some("2026-12-31"), &[]), ["2026-04-01", "2026-03-10"]);
        assert_eq!(f("", None, None, &["running"]), ["2026-03-10", "2025-03-02"]);
        assert_eq!(f("", None, None, &["running", "health"]), ["2026-03-10"]);
        assert_eq!(f("rain", None, None, &["running"]), ["2025-03-02"]);
        assert_eq!(f("run", Some("2026-03-01"), Some("2026-03-31"), &[]), ["2026-03-10"]);
        assert_eq!(tags(&v).unwrap()[0], ("running".to_string(), 2));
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
