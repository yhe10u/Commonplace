//! First-run files: templates, module manifests, default Home layout, and
//! optional sample data so every screen has something to show.

use crate::{
    habits::{self, Habit, Schedule},
    journal::{self, Entry},
    vault::Vault,
};
use anyhow::Result;
use chrono::{Datelike, Duration, NaiveDate};
use serde_json::json;

/// Files every vault should have. Never overwrites anything that exists.
pub fn ensure_defaults(v: &Vault) -> Result<()> {
    let templates = [
        ("Daily", "☀️", "## What happened\n\n\n## Grateful for\n- \n\n## Tomorrow\n- [ ] \n"),
        ("Evening reflection", "🌙", "## Highlight of the day\n\n\n## What drained me\n\n\n## What I learned\n\n\n## One thing for tomorrow\n- [ ] \n"),
        ("Morning pages", "☕", "## On my mind\n\n\n## Today I will\n- [ ] \n- [ ] \n- [ ] \n"),
        ("Weekly review", "📅", "## Week {{week}} in one sentence\n\n\n## Wins\n- \n\n## Struggles\n- \n\n## Habits check\n\n\n## Next week's focus\n- [ ] \n"),
        ("Idea dump", "💡", "## Ideas\n- \n\n## Worth exploring\n- \n"),
    ];
    for (name, icon, body) in templates {
        let rel = format!("Templates/{name}.md");
        if v.page(&rel).is_ok() && !v.abs(&rel).exists() {
            v.write(&rel, &format!("---\nfor: journal\nicon: \"{icon}\"\n---\n\n{body}"))?;
        }
    }
    if v.read_json("modules/journal.module.json").is_none() {
        v.write_json("modules/journal.module.json", &json!({
            "id": "journal", "name": "Journal", "icon": "pen", "storage": "records",
            "folder": "Journal/{{yyyy}}/{{mm}}/{{date}}.md",
            "fields": {
                "date": {"type": "date", "required": true},
                "title": {"type": "text"},
                "mood": {"type": "rating", "max": 5},
                "energy": {"type": "rating", "max": 5},
                "tags": {"type": "multi-select"}
            }
        }))?;
    }
    if v.read_json("modules/habits.module.json").is_none() {
        v.write_json("modules/habits.module.json", &json!({
            "id": "habits", "name": "Habits", "icon": "flame",
            "storage": {"habit": "records", "checkin": "log"},
            "collections": {
                "habit": {"folder": "Habits/{{name}}.md", "fields": {
                    "name": {"type": "text", "required": true}, "icon": {"type": "emoji"}, "color": {"type": "color"},
                    "kind": {"type": "select", "options": ["check", "count", "duration"]},
                    "target": {"type": "number"}, "unit": {"type": "text"}, "schedule": {"type": "schedule"},
                    "area": {"type": "select"}, "archived": {"type": "checkbox"}, "created": {"type": "date"}
                }},
                "checkin": {"folder": "Habits/_log/{{yyyy}}-{{mm}}.csv", "fields": {
                    "date": {"type": "date"}, "habit": {"type": "relation", "to": "habits.habit"},
                    "value": {"type": "number"}, "note": {"type": "text"}
                }}
            }
        }))?;
    }
    if v.read_json("layouts/home.json").is_none() {
        v.write_json("layouts/home.json", &default_layout())?;
    }
    Ok(())
}

pub fn default_layout() -> serde_json::Value {
    json!({ "widgets": [
        {"id": "w-greet", "type": "greeting", "x": 0, "y": 0, "w": 6, "h": 2, "config": {}},
        {"id": "w-s1", "type": "scorecard", "x": 6, "y": 0, "w": 3, "h": 1, "config": {"metric": "journal_streak"}},
        {"id": "w-s2", "type": "scorecard", "x": 9, "y": 0, "w": 3, "h": 1, "config": {"metric": "habits_today"}},
        {"id": "w-s3", "type": "scorecard", "x": 6, "y": 1, "w": 3, "h": 1, "config": {"metric": "mood_avg_30"}},
        {"id": "w-s4", "type": "scorecard", "x": 9, "y": 1, "w": 3, "h": 1, "config": {"metric": "habit_rate_30"}},
        {"id": "w-launch", "type": "launchpad", "x": 0, "y": 2, "w": 5, "h": 3, "config": {"title": "Launchpad", "tiles": [
            {"id": "t1", "kind": "link", "name": "Gmail", "target": "https://mail.google.com", "icon": {"type": "letter", "value": "M", "color": "#d4473a"}},
            {"id": "t2", "kind": "link", "name": "Calendar", "target": "https://calendar.google.com", "icon": {"type": "letter", "value": "31", "color": "#3b7ae0"}},
            {"id": "t3", "kind": "link", "name": "YouTube", "target": "https://youtube.com", "icon": {"type": "letter", "value": "▶", "color": "#e33b3b"}},
            {"id": "t4", "kind": "link", "name": "GitHub", "target": "https://github.com", "icon": {"type": "letter", "value": "⌥", "color": "#2b3137"}},
            {"id": "t5", "kind": "link", "name": "Claude", "target": "https://claude.ai", "icon": {"type": "letter", "value": "✳", "color": "#d97757"}},
            {"id": "t6", "kind": "app", "name": "Notes", "target": "/System/Applications/Notes.app", "icon": {"type": "auto"}},
            {"id": "t7", "kind": "app", "name": "Calendar", "target": "/System/Applications/Calendar.app", "icon": {"type": "auto"}},
            {"id": "t8", "kind": "folder", "name": "Reading & watching", "children": [
                {"id": "t8a", "kind": "link", "name": "Goodreads", "target": "https://goodreads.com", "icon": {"type": "letter", "value": "g", "color": "#7a5c3e"}},
                {"id": "t8b", "kind": "link", "name": "AniList", "target": "https://anilist.co", "icon": {"type": "letter", "value": "A", "color": "#02a9ff"}},
                {"id": "t8c", "kind": "link", "name": "Letterboxd", "target": "https://letterboxd.com", "icon": {"type": "letter", "value": "•••", "color": "#202830"}}
            ]},
            {"id": "t9", "kind": "folder", "name": "Study", "children": [
                {"id": "t9a", "kind": "link", "name": "Google Scholar", "target": "https://scholar.google.com", "icon": {"type": "letter", "value": "S", "color": "#4285f4"}},
                {"id": "t9b", "kind": "folder", "name": "Research", "children": [
                    {"id": "t9b1", "kind": "link", "name": "arXiv", "target": "https://arxiv.org", "icon": {"type": "letter", "value": "χ", "color": "#b31b1b"}},
                    {"id": "t9b2", "kind": "link", "name": "Wikipedia", "target": "https://wikipedia.org", "icon": {"type": "letter", "value": "W", "color": "#555"}}
                ]}
            ]}
        ]}},
        {"id": "w-habits", "type": "habits_today", "x": 5, "y": 2, "w": 4, "h": 3, "config": {}},
        {"id": "w-cal", "type": "calendar", "x": 9, "y": 2, "w": 3, "h": 3, "config": {}},
        {"id": "w-chart", "type": "chart", "x": 0, "y": 5, "w": 7, "h": 3, "config": {"days": 30}},
        {"id": "w-heat", "type": "heatmap", "x": 7, "y": 5, "w": 5, "h": 3, "config": {}},
        {"id": "w-recent", "type": "journal_recent", "x": 0, "y": 8, "w": 5, "h": 3, "config": {}},
        {"id": "w-inbox", "type": "notes_inbox", "x": 5, "y": 8, "w": 4, "h": 3, "config": {}},
        {"id": "w-random", "type": "random_note", "x": 9, "y": 8, "w": 3, "h": 3, "config": {}},
        {"id": "w-note", "type": "note", "x": 0, "y": 11, "w": 6, "h": 2, "config": {"title": "Scratchpad", "text": "Welcome to Commonplace.\n\nPress **Edit layout** to drag, resize, add or remove widgets.\nRight-click a Launchpad tile to edit it. Drag a tile onto a folder to move it inside.\n\n⌘K opens the command palette. ⌘J opens today's journal. ⇧⌘N captures an idea to the Notes inbox."}}
    ]})
}

/// Deterministic pseudo-random numbers so sample data is stable.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % 10_000) as f64 / 10_000.0
    }
}

/// Sample habits, ~90 days of check-ins and ~6 weeks of journal entries.
pub fn sample_data(v: &Vault, today: NaiveDate) -> Result<()> {
    let start = today - Duration::days(90);
    let created = start.format("%Y-%m-%d").to_string();
    let t = today.format("%Y-%m-%d").to_string();
    let defs: Vec<(Habit, f64)> = vec![
        (mk("Read 20 min", "📖", "#7aa7e8", "duration", 20.0, "min", Schedule::default(), "Mind"), 0.82),
        (mk("Drink water", "💧", "#5cc8c0", "count", 8.0, "glasses", Schedule::default(), "Health"), 0.7),
        (mk("Meditate", "🧘", "#a98ae8", "check", 1.0, "", Schedule::default(), "Mind"), 0.75),
        (mk("Gym", "🏋️", "#e8a25c", "check", 1.0, "", Schedule { kind: "per_week".into(), days: vec![], times: 3 }, "Health"), 0.5),
        (mk("Run 3 km", "🏃", "#7cc79a", "check", 1.0, "", Schedule { kind: "weekdays".into(), days: vec![2, 4, 6], times: 0 }, "Health"), 0.72),
        (mk("Sleep before midnight", "🌙", "#e87a8f", "check", 1.0, "", Schedule::default(), "Health"), 0.6),
    ];
    let mut rng = Rng(0x9E3779B97F4A7C15);
    let mut saved = vec![];
    for (i, (mut h, p)) in defs.into_iter().enumerate() {
        h.order = i as i64;
        h.created = created.clone();
        let h = habits::save(v, &h, &t)?;
        saved.push((h, p));
    }
    // Write each month's CSV once instead of one call per check-in.
    let mut months: std::collections::BTreeMap<String, Vec<String>> = Default::default();
    let mut d = start;
    while d < today {
        for (h, p) in &saved {
            let weekday = d.weekday().number_from_monday();
            let due = match h.schedule.kind.as_str() {
                "weekdays" => h.schedule.days.contains(&weekday),
                "per_week" => [1, 3, 5].contains(&weekday) || rng.next() < 0.1,
                _ => true,
            };
            // habits get a bit more consistent over time
            let progress = (d - start).num_days() as f64 / 90.0 * 0.15;
            if due && rng.next() < p + progress {
                let value = match h.kind.as_str() {
                    "count" => (h.target - 2.0 + (rng.next() * 3.0).floor()).max(1.0),
                    "duration" => (15.0 + (rng.next() * 25.0).floor()).max(1.0),
                    _ => 1.0,
                };
                months
                    .entry(format!("{:04}-{:02}", d.year(), d.month()))
                    .or_default()
                    .push(format!("{},{},{},", d.format("%Y-%m-%d"), h.id, value));
            }
        }
        d += Duration::days(1);
    }
    for (month, rows) in months {
        v.write(&format!("Habits/_log/{month}.csv"), &format!("date,habit,value,note\n{}\n", rows.join("\n")))?;
    }

    let samples = [
        ("Slow Sunday, long walk", vec!["rest"], "Walked for almost two hours with no plan. Felt the week finally leave my shoulders.\n\nRead a few chapters before bed. [[Read 20 min]] is easier when I leave the book on my pillow."),
        ("The bug finally clicked", vec!["coding", "uni"], "Spent the afternoon on a stubborn bug and it turned out to be a permissions issue all along. The relief of a green test run is underrated.\n\nSkipped [[Gym]] though."),
        ("Rainy, low energy", vec!["health"], "Didn't sleep well. Coffee did nothing. Kept the day small: one task, one walk, early night."),
        ("Good talk with an old friend", vec!["people"], "Caught up over dinner. We talked about how weird it is that our twenties feel both long and short.\n\nGrateful for people who stay."),
        ("Idea: a life OS", vec!["ideas"], "What if my journal, habits, books and projects all lived in one local app that links everything? Started sketching it. It should treat [[Atomic notes]] as first-class.\n\nSee also [[{{yesterday}}]]."),
        ("Deadline day", vec!["uni"], "Submitted the report two hours early, which never happens. Celebrated with noodles."),
        ("Reset", vec!["reflection"], "Cleaned my desk, archived old notes, planned the week. Small resets work better than big ones."),
    ];
    let mut d = today - Duration::days(42);
    while d < today {
        let r = rng.next();
        let gap = d == today - Duration::days(4); // one missed day keeps the streak realistic
        if r < 0.86 && !gap {
            let (title, tags, text) = &samples[(rng.next() * samples.len() as f64) as usize % samples.len()];
            let mood = (2.6 + rng.next() * 2.6 + (d - (today - Duration::days(42))).num_days() as f64 / 60.0).round().clamp(1.0, 5.0) as i64;
            let energy = (2.0 + rng.next() * 3.2).round().clamp(1.0, 5.0) as i64;
            let date = d.format("%Y-%m-%d").to_string();
            let body = journal::render_template(&format!("## What happened\n{text}\n\n## Grateful for\n- A quiet morning\n\n## Tomorrow\n- [x] Plan the week\n- [ ] Call home\n"), d);
            journal::save(v, &Entry {
                date,
                title: title.to_string(),
                mood: Some(mood),
                energy: Some(energy),
                tags: tags.iter().map(|s| s.to_string()).collect(),
                body,
                ..Default::default()
            })?;
        }
        d += Duration::days(1);
    }
    // A small connected set of notes so Notes, backlinks and the graph have content.
    let note = |title: &str, kind: &str, tags: &[&str], body: &str| -> Result<()> {
        let mut n = crate::notes::create(v, title, kind, body, "")?;
        n.tags = tags.iter().map(|t| t.to_string()).collect();
        crate::notes::save(v, &n)?;
        Ok(())
    };
    note("Personal knowledge management", "moc", &["pkm"], "A map of my notes on how I think and learn.\n\n- [[Atomic notes]]\n- [[Link notes, not folders]]\n- [[Spaced repetition]]\n- [[Habits compound]]\n")?;
    note("Atomic notes", "permanent", &["pkm"], "Each note holds one idea, written in my own words, so it can be linked from many places.\n\nWhy it works: small notes are easy to reuse. See [[Link notes, not folders]].\n")?;
    note("Link notes, not folders", "permanent", &["pkm"], "Folders force one home per idea. Links let an idea live in many contexts at once.\n\nBuilds on [[Atomic notes]]. Atomic notes make this possible.\n")?;
    note("Spaced repetition", "literature", &["learning"], "Reviewing at growing intervals beats cramming. Each review should be effortful recall, not rereading.\n\nRelated: habits compound, the same way reviews do.\n")?;
    note("Habits compound", "permanent", &["habits"], "Small daily actions add up nonlinearly. One percent better each day is about 37 times better after a year.\n\nMy own data: [[Read 20 min]] and [[Meditate]] are the habits that stuck.\n")?;
    note("App idea: weekly review prompt", "fleeting", &[], "Home widget that asks three questions every Sunday.\n")?;
    note("Look into: Luhmann's numbering", "fleeting", &["pkm"], "How did his 1a, 1b, 1a1 sequence numbers work?\n")?;
    {
        let mut lit = crate::notes::get(v, "Notes/Spaced repetition.md")?;
        lit.source = "Make It Stick (Brown, Roediger, McDaniel)".into();
        crate::notes::save(v, &lit)?;
    }

    sample_collections(v)?;
    sample_events(v, today)?;

    // One entry a year ago, for "On this day".
    let last_year = today.with_year(today.year() - 1).unwrap_or(today - Duration::days(365));
    journal::save(v, &Entry {
        date: last_year.format("%Y-%m-%d").to_string(),
        title: "A year ago today".into(),
        mood: Some(3),
        energy: Some(3),
        tags: vec!["memories".into()],
        body: "## What happened\nExams all week. I wonder if future me will remember any of this stress.\n".into(),
        ..Default::default()
    })?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn mk(name: &str, icon: &str, color: &str, kind: &str, target: f64, unit: &str, schedule: Schedule, area: &str) -> Habit {
    Habit {
        id: String::new(),
        path: String::new(),
        name: name.into(),
        icon: icon.into(),
        color: color.into(),
        kind: kind.into(),
        target,
        unit: unit.into(),
        schedule,
        area: area.into(),
        archived: false,
        created: String::new(),
        order: 0,
        notes: Some(format!("Why I keep this habit:\n\n- \n")),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn creating_from_every_template_keeps_views_and_totals() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        for t in collection_templates() {
            let m = crate::modules::save(&v, &t).unwrap();
            assert!(m.category.is_none() && m.examples.is_empty());
            assert_eq!(m.views.len(), t.views.len(), "{}", t.name);
            for (a, b) in m.views.iter().zip(&t.views) {
                assert_eq!(a.totals, b.totals, "{} view {}", t.name, b.name);
                assert_eq!(a.group_by, b.group_by, "{} view {}", t.name, b.name);
            }
            for e in &t.examples {
                crate::modules::record_create(&v, &m.id, e["title"].as_str().unwrap(), e["values"].as_object().unwrap()).unwrap();
            }
        }
    }

    #[test]
    fn every_collection_template_parses_and_looks_up() {
        let t = collection_templates();
        let names: Vec<_> = t.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(&names[..7], ["Books", "Movies & Shows", "Anime", "Projects", "Manga", "Games", "Music"]);
        assert_eq!(t.len(), 7 + 21, "a template failed to parse: {names:?}");
        for m in &t {
            assert!(m.category.as_deref().is_some_and(|c| c != "Other"), "{} has no category", m.name);
            assert!(!m.examples.is_empty(), "{} has no examples", m.name);
            let keys: Vec<_> = m.fields.iter().map(|f| f.key.as_str()).collect();
            for v in &m.views {
                for k in v.fields.iter().chain(v.group_by.iter()).chain(v.sort_by.iter()).chain(v.totals.keys()).chain(v.filters.iter().map(|f| &f.field)) {
                    assert!(keys.contains(&k.as_str()), "{} view {} uses missing field {k}", m.name, v.name);
                }
            }
            for e in &m.examples {
                for k in e["values"].as_object().unwrap().keys() {
                    assert!(keys.contains(&k.as_str()), "{} example uses missing field {k}", m.name);
                }
            }
        }
        for m in t.iter().filter(|m| m.lookup.is_some()) {
            let keys: Vec<_> = m.fields.iter().map(|f| f.key.as_str()).collect();
            for k in m.lookup.as_ref().unwrap().map.values() {
                assert!(keys.contains(&k.as_str()), "{}: lookup fills missing field {k}", m.name);
            }
        }
    }

    use super::*;

    #[test]
    fn sample_vault_end_to_end() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        ensure_defaults(&v).unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        sample_data(&v, today).unwrap();
        let t = "2026-12-14";

        // habits + check-ins came from files
        let hs = habits::list(&v).unwrap();
        assert_eq!(hs.len(), 6);
        assert!(v.abs("Habits/Read 20 min.md").exists());
        assert!(v.abs("Habits/_log/2026-12.csv").exists());
        let s = habits::summary(&v, t).unwrap();
        assert!(s.today_due > 0 && s.longest_streak > 0 && s.rate30.unwrap() > 0.3);

        // toggling today writes the CSV and shows up in the summary
        let gym = hs.iter().find(|h| h.name == "Meditate").unwrap();
        habits::set_checkin(&v, t, &gym.id, Some(1.0), "").unwrap();
        assert!(v.read("Habits/_log/2026-12.csv").unwrap().contains(&format!("{t},{},1,", gym.id)));
        assert!(habits::summary(&v, t).unwrap().habits.iter().any(|x| x.id == gym.id && x.done_today));
        habits::set_checkin(&v, t, &gym.id, None, "").unwrap();
        assert!(!habits::summary(&v, t).unwrap().habits.iter().any(|x| x.id == gym.id && x.done_today));

        // journal stats and on-this-day
        let js = journal::stats(&v, t).unwrap();
        assert!(js.entries > 20 && js.words > 100 && js.mood_avg_30.is_some());
        assert_eq!(journal::on_this_day(&v, t).unwrap().len(), 1);

        // a new entry linking to a habit, then renaming the habit rewrites the link
        journal::save(&v, &journal::Entry { date: t.into(), title: "Test day".into(), body: "Did [[Gym]] at 6.".into(), ..Default::default() }).unwrap();
        let mut gym = habits::get(&v, "gym").unwrap();
        gym.name = "Strength training".into();
        habits::save(&v, &gym, t).unwrap();
        assert!(v.abs("Habits/Strength training.md").exists() && !v.abs("Habits/Gym.md").exists());
        assert!(journal::get(&v, t).unwrap().body.contains("[[Strength training]]"));

        // full-text search and a full index rebuild from files alone
        assert!(!journal::search(&v, "permissions", Some("journal"), 10).unwrap().is_empty());
        let before = habits::summary(&v, t).unwrap().perfect_days;
        std::fs::remove_file(v.root.join(".commonplace/index.db")).ok();
        let v2 = Vault::open(dir.path()).unwrap();
        assert_eq!(habits::list(&v2).unwrap().len(), 6);
        assert_eq!(habits::summary(&v2, t).unwrap().perfect_days, before);
    }
}

// ---------- collection templates ----------

fn opts(list: &[(&str, &str)]) -> serde_json::Value {
    serde_json::Value::Array(list.iter().map(|(v, c)| json!({"value": v, "color": c})).collect())
}

/// Ready-made collections offered by "New collection". Everything about them
/// stays editable in the builder afterwards.
pub fn collection_templates() -> Vec<crate::modules::Module> {
    let (gray, blue, green, rose, amber, violet, teal) = ("#9b9aa2", "#7aa7e8", "#7cc79a", "#e87a8f", "#e8a25c", "#a98ae8", "#5cc8c0");
    let raw = vec![
        json!({
            "name": "Books", "icon": "📚", "color": blue,
            "description": "Books you want to read, are reading and have finished.",
            "fields": [
                {"key": "author", "name": "Author", "type": "text"},
                {"key": "status", "name": "Status", "type": "status", "options": opts(&[("Want to read", gray), ("Reading", blue), ("Finished", green), ("Dropped", rose)])},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "genre", "name": "Genre", "type": "multi_select", "options": opts(&[("Fiction", violet), ("Non-fiction", teal), ("Sci-fi", blue), ("Fantasy", amber), ("Self-help", green), ("History", gray)])},
                {"key": "pages", "name": "Pages", "type": "number"},
                {"key": "started", "name": "Started", "type": "date"},
                {"key": "finished", "name": "Finished", "type": "date"},
                {"key": "cover", "name": "Cover", "type": "url"},
                {"key": "notes", "name": "Related notes", "type": "relation", "to": "notes"}
            ],
            "views": [
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["author", "rating"]},
                {"id": "shelf", "name": "Shelf", "type": "gallery", "cover": "cover", "fields": ["author", "rating", "status"]},
                {"id": "all", "name": "All books", "type": "table", "sortBy": "finished", "sortDesc": true, "fields": ["author", "status", "rating", "genre", "finished"]}
            ],
            "template": "## Why I picked it up\n\n\n## Highlights\n- \n\n## Takeaways\n- \n",
            "lookup": {"provider": "books", "map": {"author": "author", "cover": "cover", "pages": "pages", "genres": "genre"}}
        }),
        json!({
            "name": "Movies & Shows", "icon": "🎬", "color": rose,
            "description": "A watchlist and a log of what you've watched.",
            "fields": [
                {"key": "kind", "name": "Type", "type": "select", "options": opts(&[("Movie", blue), ("Show", violet), ("Documentary", teal)])},
                {"key": "status", "name": "Status", "type": "status", "options": opts(&[("Watchlist", gray), ("Watching", blue), ("Watched", green), ("Dropped", rose)])},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "genre", "name": "Genre", "type": "multi_select", "options": opts(&[("Drama", violet), ("Comedy", amber), ("Sci-fi", blue), ("Thriller", rose), ("Animation", teal)])},
                {"key": "year", "name": "Year", "type": "number"},
                {"key": "watched_on", "name": "Watched on", "type": "date"},
                {"key": "where", "name": "Where", "type": "select", "options": opts(&[("Cinema", amber), ("Netflix", rose), ("Disney+", blue), ("Other", gray)])},
                {"key": "poster", "name": "Poster", "type": "url"}
            ],
            "views": [
                {"id": "wall", "name": "Poster wall", "type": "gallery", "cover": "poster", "fields": ["kind", "rating", "year"]},
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["kind", "rating"]},
                {"id": "log", "name": "Watch log", "type": "table", "sortBy": "watched_on", "sortDesc": true, "fields": ["kind", "status", "rating", "year", "watched_on"]}
            ],
            "template": "## Thoughts\n\n\n## Favourite scene\n\n",
            "lookup": {"provider": "movies", "map": {"kind": "kind", "year": "year", "genres": "genre", "cover": "poster"}}
        }),
        json!({
            "name": "Anime", "icon": "🌸", "color": violet,
            "description": "Series you plan to watch, are watching and have finished.",
            "fields": [
                {"key": "status", "name": "Status", "type": "status", "options": opts(&[("Plan to watch", gray), ("Watching", blue), ("Completed", green), ("On hold", amber), ("Dropped", rose)])},
                {"key": "episodes_watched", "name": "Episodes watched", "type": "number"},
                {"key": "episodes", "name": "Total episodes", "type": "number"},
                {"key": "season", "name": "Season", "type": "text"},
                {"key": "studio", "name": "Studio", "type": "text"},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "genre", "name": "Genre", "type": "multi_select", "options": opts(&[("Action", rose), ("Fantasy", violet), ("Slice of life", green), ("Romance", amber), ("Mystery", blue)])},
                {"key": "synopsis", "name": "Synopsis", "type": "text"},
                {"key": "cover", "name": "Cover", "type": "url"},
                {"key": "link", "name": "AniList / MAL", "type": "url"}
            ],
            "views": [
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["episodes_watched", "episodes", "rating", "synopsis"]},
                {"id": "gallery", "name": "Covers", "type": "gallery", "cover": "cover", "fields": ["status", "rating"]},
                {"id": "all", "name": "All", "type": "table", "fields": ["status", "episodes_watched", "episodes", "season", "studio", "rating"]}
            ],
            "template": "## Thoughts\n\n\n## Best episode\n\n",
            "lookup": {"provider": "anime", "map": {"cover": "cover", "episodes": "episodes", "studio": "studio", "season": "season", "genres": "genre", "link": "link", "summary": "synopsis"}}
        }),
        json!({
            "name": "Projects", "icon": "◆", "color": amber,
            "description": "Projects with status, priority and due dates.",
            "fields": [
                {"key": "status", "name": "Status", "type": "status", "options": opts(&[("Idea", gray), ("Planned", violet), ("In progress", blue), ("Blocked", rose), ("Done", green)])},
                {"key": "priority", "name": "Priority", "type": "select", "options": opts(&[("High", rose), ("Medium", amber), ("Low", gray)])},
                {"key": "area", "name": "Area", "type": "select", "options": opts(&[("Uni", blue), ("Work", violet), ("Personal", green), ("Health", teal)])},
                {"key": "start", "name": "Start", "type": "date"},
                {"key": "due", "name": "Due", "type": "date"},
                {"key": "progress", "name": "Progress %", "type": "number"},
                {"key": "related", "name": "Related", "type": "relation", "to": "any"}
            ],
            "views": [
                {"id": "board", "name": "Board", "type": "board", "groupBy": "status", "fields": ["priority", "due"]},
                {"id": "all", "name": "By due date", "type": "table", "sortBy": "due", "fields": ["status", "priority", "area", "start", "due", "progress", "related"]},
                {"id": "timeline", "name": "Timeline", "type": "timeline", "dateField": "start", "endField": "due", "groupBy": "status", "fields": []},
                {"id": "calendar", "name": "Calendar", "type": "calendar", "dateField": "due", "fields": []},
                {"id": "chart", "name": "By status", "type": "chart", "groupBy": "status", "chart": "donut", "fields": []}
            ],
            "template": "## Goal\n\n\n## Next actions\n- [ ] \n\n## Log\n"
        }),
        json!({
            "name": "Manga", "icon": "📖", "color": violet,
            "description": "Manga and light novels you read, with chapters and volumes.",
            "fields": [
                {"key": "author", "name": "Author", "type": "text"},
                {"key": "status", "name": "Status", "type": "status", "options": opts(&[("Plan to read", gray), ("Reading", blue), ("Completed", green), ("On hold", amber), ("Dropped", rose)])},
                {"key": "kind", "name": "Type", "type": "select", "options": opts(&[("Manga", violet), ("Light novel", teal), ("One-shot", amber)])},
                {"key": "chapters_read", "name": "Chapters read", "type": "number"},
                {"key": "chapters", "name": "Total chapters", "type": "number"},
                {"key": "volumes", "name": "Volumes", "type": "number"},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "genre", "name": "Genre", "type": "multi_select", "options": opts(&[("Action", rose), ("Fantasy", violet), ("Slice of life", green), ("Romance", amber), ("Mystery", blue), ("Drama", teal)])},
                {"key": "year", "name": "Year", "type": "number"},
                {"key": "synopsis", "name": "Synopsis", "type": "text"},
                {"key": "cover", "name": "Cover", "type": "url"},
                {"key": "link", "name": "AniList", "type": "url"}
            ],
            "views": [
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["chapters_read", "chapters", "rating", "synopsis"]},
                {"id": "gallery", "name": "Covers", "type": "gallery", "cover": "cover", "fields": ["author", "status", "rating"]},
                {"id": "all", "name": "All", "type": "table", "fields": ["author", "status", "chapters_read", "chapters", "rating"]}
            ],
            "template": "## Thoughts\n\n\n## Favourite arc\n\n",
            "lookup": {"provider": "manga", "map": {"author": "author", "kind": "kind", "chapters": "chapters", "volumes": "volumes", "genres": "genre", "year": "year", "cover": "cover", "link": "link", "summary": "synopsis"}}
        }),
        json!({
            "name": "Games", "icon": "🎮", "color": teal,
            "description": "Games you want to play, are playing and have finished.",
            "fields": [
                {"key": "developer", "name": "Developer", "type": "text"},
                {"key": "status", "name": "Status", "type": "status", "options": opts(&[("Backlog", gray), ("Playing", blue), ("Finished", green), ("On hold", amber), ("Dropped", rose)])},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "platform", "name": "Platform", "type": "select", "options": opts(&[("PC", blue), ("PlayStation", violet), ("Switch", rose), ("Xbox", green), ("Mobile", amber)])},
                {"key": "genre", "name": "Genre", "type": "multi_select", "options": opts(&[("Action", rose), ("RPG", violet), ("Adventure", green), ("Strategy", blue), ("Puzzle", amber), ("Indie", teal)])},
                {"key": "year", "name": "Year", "type": "number"},
                {"key": "hours", "name": "Hours played", "type": "number"},
                {"key": "finished", "name": "Finished", "type": "date"},
                {"key": "cover", "name": "Cover", "type": "url"},
                {"key": "link", "name": "Link", "type": "url"}
            ],
            "views": [
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["platform", "rating"]},
                {"id": "all", "name": "All games", "type": "table", "sortBy": "finished", "sortDesc": true, "fields": ["developer", "status", "platform", "hours", "rating", "finished"]}
            ],
            "template": "## First impressions\n\n\n## Thoughts after finishing\n\n",
            "lookup": {"provider": "games", "map": {"author": "developer", "genres": "genre", "year": "year", "cover": "cover", "link": "link"}}
        }),
        json!({
            "name": "Music", "icon": "🎧", "color": green,
            "description": "Albums and EPs you want to hear and have listened to.",
            "fields": [
                {"key": "artist", "name": "Artist", "type": "text"},
                {"key": "status", "name": "Status", "type": "status", "options": opts(&[("To listen", gray), ("On repeat", blue), ("Listened", green)])},
                {"key": "kind", "name": "Type", "type": "select", "options": opts(&[("Album", blue), ("EP", violet), ("Single", amber)])},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "year", "name": "Year", "type": "number"},
                {"key": "genre", "name": "Genre", "type": "multi_select", "options": opts(&[("Pop", rose), ("Rock", amber), ("Hip hop", violet), ("Jazz", teal), ("Electronic", blue), ("OPM", green)])},
                {"key": "listened_on", "name": "Listened on", "type": "date"},
                {"key": "cover", "name": "Cover", "type": "url"},
                {"key": "link", "name": "MusicBrainz", "type": "url"}
            ],
            "views": [
                {"id": "wall", "name": "Covers", "type": "gallery", "cover": "cover", "fields": ["artist", "rating"]},
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["artist", "rating"]},
                {"id": "all", "name": "All", "type": "table", "sortBy": "listened_on", "sortDesc": true, "fields": ["artist", "kind", "year", "rating", "listened_on"]}
            ],
            "template": "## Favourite tracks\n- \n\n## Thoughts\n\n",
            "lookup": {"provider": "music", "map": {"author": "artist", "kind": "kind", "year": "year", "genres": "genre", "cover": "cover", "link": "link"}}
        }),
    ];
    let mut raw = raw;
    for j in raw.iter_mut() {
        let name = j["name"].as_str().unwrap_or("").to_string();
        j["category"] = json!(crate::templates::category_of(&name));
        j["examples"] = crate::templates::examples_of(&name);
    }
    raw.extend(crate::templates::extra(chrono::Local::now().date_naive()));
    raw.into_iter()
        .filter_map(|j| {
            let name = j["name"].as_str().unwrap_or("?").to_string();
            serde_json::from_value(j).map_err(|e| eprintln!("template {name} is broken: {e}")).ok()
        })
        .collect()
}

/// Sample Books and Projects collections with a few records.
pub fn sample_collections(v: &Vault) -> Result<()> {
    use crate::modules;
    let templates = collection_templates();
    let books = modules::save(v, &templates[0])?;
    let projects = modules::save(v, &templates[3])?;
    let rec = |m: &str, title: &str, vals: serde_json::Value| -> Result<()> {
        modules::record_create(v, m, title, vals.as_object().unwrap())?;
        Ok(())
    };
    rec(&books.id, "Make It Stick", json!({"author": "Peter Brown", "status": "Finished", "rating": 5, "genre": ["Non-fiction"], "pages": 336, "finished": "2026-11-20", "notes": ["[[Spaced repetition]]"]}))?;
    rec(&books.id, "Project Hail Mary", json!({"author": "Andy Weir", "status": "Reading", "rating": 4, "genre": ["Fiction", "Sci-fi"], "pages": 476, "started": "2026-12-01"}))?;
    rec(&books.id, "Atomic Habits", json!({"author": "James Clear", "status": "Finished", "rating": 4, "genre": ["Self-help"], "pages": 320, "finished": "2026-10-02", "notes": ["[[Habits compound]]"]}))?;
    rec(&books.id, "Piranesi", json!({"author": "Susanna Clarke", "status": "Want to read", "genre": ["Fiction", "Fantasy"], "pages": 272}))?;
    rec(&books.id, "How to Take Smart Notes", json!({"author": "Sönke Ahrens", "status": "Want to read", "genre": ["Non-fiction"], "notes": ["[[Atomic notes]]"]}))?;
    rec(&projects.id, "Commonplace app", json!({"status": "In progress", "priority": "High", "area": "Personal", "start": "2026-12-14", "progress": 40, "related": ["[[Personal knowledge management]]"]}))?;
    rec(&projects.id, "Thesis chapter 2", json!({"status": "Planned", "priority": "High", "area": "Uni", "due": "2027-01-15", "progress": 10}))?;
    rec(&projects.id, "Run a 10K", json!({"status": "Idea", "priority": "Low", "area": "Health", "related": ["[[Run 3 km]]"]}))?;
    Ok(())
}

/// A week of sample events: a repeating lecture and gym, a deadline, a trip.
pub fn sample_events(v: &Vault, today: NaiveDate) -> Result<()> {
    use crate::calendar::{self, Event};
    let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);
    let d = |n: i64| (monday + Duration::days(n)).format("%Y-%m-%d").to_string();
    let ev = |title: &str, date: String, start: Option<&str>, end: Option<&str>, repeat: Option<&str>, cal: &str, loc: &str| Event {
        title: title.into(), date, start: start.map(Into::into), end: end.map(Into::into), all_day: start.is_none(),
        repeat: repeat.map(Into::into), calendar: cal.into(), location: loc.into(), ..Default::default()
    };
    calendar::save(v, &ev("Networks lecture", d(-7), Some("09:00"), Some("10:30"), Some("FREQ=WEEKLY;BYDAY=TU,TH"), "Uni", "Room 304"))?;
    calendar::save(v, &ev("Gym", d(-7), Some("18:00"), Some("19:00"), Some("FREQ=WEEKLY;BYDAY=MO,WE,FR"), "Personal", ""))?;
    calendar::save(v, &ev("Thesis consult", d(1), Some("11:00"), Some("12:00"), None, "Uni", "Faculty office"))?;
    calendar::save(v, &ev("Coffee with Mia", d(2), Some("15:30"), Some("16:30"), None, "Personal", ""))?;
    calendar::save(v, &ev("Group project sync", d(3), Some("13:00"), Some("14:00"), None, "Work", "Zoom"))?;
    calendar::save(v, &ev("Lab write-up due", d(4), None, None, None, "Uni", ""))?;
    let mut trip = ev("Weekend trip", d(5), None, None, None, "Personal", "Tagaytay");
    trip.end_date = Some(d(6));
    calendar::save(v, &trip)?;
    Ok(())
}
