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
        if !v.abs(&rel).exists() {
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
        {"id": "w-note", "type": "note", "x": 0, "y": 11, "w": 6, "h": 2, "config": {"title": "Scratchpad", "text": "Welcome to LTMS.\n\nPress **Edit layout** to drag, resize, add or remove widgets.\nRight-click a Launchpad tile to edit it. Drag a tile onto a folder to move it inside.\n\n⌘K opens the command palette. ⌘J opens today's journal. ⇧⌘N captures an idea to the Notes inbox."}}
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
        std::fs::remove_file(v.root.join(".ltms/index.db")).ok();
        let v2 = Vault::open(dir.path()).unwrap();
        assert_eq!(habits::list(&v2).unwrap().len(), 6);
        assert_eq!(habits::summary(&v2, t).unwrap().perfect_days, before);
    }
}
