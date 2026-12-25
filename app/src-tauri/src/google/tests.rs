//! Sync tests against an in-memory Google Calendar.
use super::*;

/// An in-memory Google Calendar.
#[derive(Default)]
struct Fake {
    events: HashMap<String, Json>, // id → event (cal ignored: one calendar)
    log: Vec<String>,
    next: usize,
    version: usize,
    changed_since: HashMap<String, usize>,
}

impl Fake {
    fn put(&mut self, mut g: Json) -> Json {
        self.version += 1;
        let id = g["id"].as_str().map(String::from).unwrap_or_else(|| {
            self.next += 1;
            format!("g{}", self.next)
        });
        g["id"] = json!(id);
        g["etag"] = json!(format!("\"{}\"", self.version));
        g["updated"] = json!(chrono::Utc::now().to_rfc3339());
        if g["status"].is_null() {
            g["status"] = json!("confirmed");
        }
        self.changed_since.insert(id.clone(), self.version);
        self.events.insert(id, g.clone());
        g
    }
}

impl Remote for Fake {
    fn list(&mut self, _cal: &str, sync_token: Option<&str>, _page: Option<&str>) -> Result<Page> {
        let since: usize = sync_token.and_then(|t| t.parse().ok()).unwrap_or(0);
        let items = self
            .events
            .values()
            .filter(|g| self.changed_since.get(g["id"].as_str().unwrap()).copied().unwrap_or(0) > since)
            .filter(|g| sync_token.is_some() || g["status"] != "cancelled")
            .cloned()
            .collect();
        Ok(Page { items, next_page: None, next_sync: Some(self.version.to_string()), gone: false })
    }
    fn insert(&mut self, _cal: &str, body: &Json) -> Result<Json> {
        self.log.push(format!("insert {}", body["summary"]));
        let mut b = body.clone();
        b.as_object_mut().unwrap().remove("id");
        Ok(self.put(b))
    }
    fn patch(&mut self, _cal: &str, id: &str, body: &Json) -> Result<Option<Json>> {
        self.log.push(format!("patch {id}"));
        let Some(old) = self.events.get(id).cloned().filter(|g| g["status"] != "cancelled") else { return Ok(None) };
        let mut g = old;
        for (k, x) in body.as_object().unwrap() {
            g[k] = x.clone();
        }
        Ok(Some(self.put(g)))
    }
    fn delete(&mut self, _cal: &str, id: &str) -> Result<()> {
        self.log.push(format!("delete {id}"));
        if let Some(mut g) = self.events.get(id).cloned() {
            g["status"] = json!("cancelled");
            self.put(g);
        }
        Ok(())
    }
    fn instances(&mut self, _cal: &str, _id: &str, _from: NaiveDate, _to: NaiveDate) -> Result<Vec<Json>> {
        Ok(vec![json!({"originalStartTime": {"date": "2026-12-08"}}), json!({"originalStartTime": {"date": "2026-12-15"}})])
    }
}

fn setup() -> (tempfile::TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let v = Vault::open(dir.path()).unwrap();
    write_settings(&v, &Settings { client_id: "x".into(), account: "me@example.com".into(), ..Default::default() }).unwrap();
    save_links(&v, vec![LinkedCal { id: "primary".into(), name: "Me".into(), local: "Google".into(), ..Default::default() }]).unwrap();
    (dir, v)
}

fn find(v: &Vault, title: &str) -> Option<(String, serde_yaml::Mapping, String)> {
    local_files(v).into_iter().find(|f| markdown::get_str(&f.fm, "title").as_deref() == Some(title)).map(|f| (f.path, f.fm, f.body))
}

#[test]
fn two_way_sync() {
    let (_d, v) = setup();
    let mut g = Fake::default();
    assert!(calendar::config(&v).calendars.iter().any(|c| c.name == "Google"), "linking creates the local calendar");

    // Google → Commonplace: a timed event, an all-day trip, a weekly series with a skipped and a moved occurrence
    g.put(json!({"id": "a", "summary": "Thesis consult", "start": {"dateTime": "2026-12-15T10:00:00+08:00"}, "end": {"dateTime": "2026-12-15T11:00:00+08:00"}, "location": "Room 3", "description": "Bring <b>draft</b><br>and notes"}));
    g.put(json!({"id": "b", "summary": "Trip", "start": {"date": "2026-12-27"}, "end": {"date": "2026-12-31"}}));
    g.put(json!({"id": "c", "summary": "Lecture", "start": {"date": "2026-12-01"}, "end": {"date": "2026-12-02"}, "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261231", "EXDATE;VALUE=DATE:20261222"]}));
    g.put(json!({"id": "c_1208", "recurringEventId": "c", "originalStartTime": {"date": "2026-12-08"}, "summary": "Lecture (moved)", "start": {"date": "2026-12-09"}, "end": {"date": "2026-12-10"}}));
    g.put(json!({"id": "old", "summary": "Ancient", "start": {"date": "2019-01-01"}, "end": {"date": "2019-01-02"}}));
    let r = sync_with(&v, &mut g).unwrap();
    assert_eq!(r.pulled, 4, "{r:?}");
    assert!(find(&v, "Ancient").is_none(), "one-off events older than a year are left on Google");
    let (_, fm, body) = find(&v, "Thesis consult").unwrap();
    assert_eq!(markdown::get_str(&fm, "calendar").as_deref(), Some("Google"));
    assert_eq!(markdown::get_str(&fm, "location").as_deref(), Some("Room 3"));
    assert!(body.contains("Bring draft\nand notes"), "{body}");
    let (_, fm, _) = find(&v, "Trip").unwrap();
    assert_eq!(markdown::get_str(&fm, "end_date").as_deref(), Some("2026-12-30"), "Google's exclusive end date");
    let evs = calendar::events(&v, "2026-12-01", "2026-12-31").unwrap();
    let lectures: Vec<&str> = evs.iter().filter(|e| e.title.starts_with("Lecture")).map(|e| e.date.as_str()).collect();
    assert_eq!(lectures, vec!["2026-12-01", "2026-12-09", "2026-12-15", "2026-12-29"], "series minus the skipped and moved, plus the moved one");
    assert!(g.log.is_empty(), "nothing pushed back after a pull: {:?}", g.log);

    // a second sync with nothing changed does nothing
    let r = sync_with(&v, &mut g).unwrap();
    assert_eq!((r.pulled, r.pushed, r.removed), (0, 0, 0), "{r:?}");

    // Commonplace → Google: a new event, an edit, a deletion
    calendar::save(&v, &calendar::Event { title: "Gym".into(), date: "2026-12-16".into(), start: Some("18:00".into()), end: Some("19:00".into()), calendar: "Google".into(), ..Default::default() }).unwrap();
    let (p, _, _) = find(&v, "Thesis consult").unwrap();
    let mut e = calendar::get(&v, &p).unwrap();
    e.start = Some("13:00".into());
    e.end = Some("14:00".into());
    calendar::save(&v, &e).unwrap();
    let (trip, _, _) = find(&v, "Trip").unwrap();
    calendar::delete(&v, &trip).unwrap();
    // a plain local event in another calendar stays local
    calendar::save(&v, &calendar::Event { title: "Private".into(), date: "2026-12-17".into(), all_day: true, calendar: "Personal".into(), ..Default::default() }).unwrap();
    let r = sync_with(&v, &mut g).unwrap();
    assert_eq!(r.pushed, 3, "{r:?} {:?}", g.log);
    let gym = g.events.values().find(|x| x["summary"] == "Gym").unwrap();
    assert!(gym["start"]["dateTime"].as_str().unwrap().contains("T18:00:00"));
    assert!(gym["start"]["date"].is_null());
    assert!(g.events["a"]["start"]["dateTime"].as_str().unwrap().contains("T13:00:00"));
    assert_eq!(g.events["b"]["status"], "cancelled");
    assert!(!g.events.values().any(|x| x["summary"] == "Private"));
    let (_, fm, _) = find(&v, "Gym").unwrap();
    assert!(gid(&fm).is_some(), "the new event remembers its Google id");

    // our own pushes don't come back as changes
    let r = sync_with(&v, &mut g).unwrap();
    assert_eq!((r.pulled, r.pushed), (0, 0), "{r:?}");

    // Google-side edit and deletion
    let mut a = g.events["a"].clone();
    a["summary"] = json!("Thesis consult (online)");
    g.put(a);
    g.delete("primary", "c_1208").unwrap();
    g.log.clear();
    let r = sync_with(&v, &mut g).unwrap();
    assert!(find(&v, "Thesis consult (online)").is_some() && find(&v, "Thesis consult").is_none(), "renamed with the title");
    assert!(find(&v, "Lecture (moved)").is_none());
    assert_eq!(r.removed, 1);
    assert!(g.log.is_empty(), "{:?}", g.log);

    // a Google deletion doesn't remove an event edited here meanwhile
    let (p, _, _) = find(&v, "Gym").unwrap();
    let gym_id = gid(&find(&v, "Gym").unwrap().1).unwrap();
    let mut e = calendar::get(&v, &p).unwrap();
    e.location = "New gym".into();
    calendar::save(&v, &e).unwrap();
    g.delete("primary", &gym_id).unwrap();
    sync_with(&v, &mut g).unwrap();
    let (_, fm, _) = find(&v, "Gym").expect("kept");
    assert_ne!(gid(&fm), Some(gym_id), "re-created on Google with a new id");

    // moving an event to an unlinked calendar removes it from Google
    let (p, _, _) = find(&v, "Gym").unwrap();
    let id = gid(&find(&v, "Gym").unwrap().1).unwrap();
    let mut e = calendar::get(&v, &p).unwrap();
    e.calendar = "Personal".into();
    calendar::save(&v, &e).unwrap();
    sync_with(&v, &mut g).unwrap();
    assert_eq!(g.events[&id]["status"], "cancelled");
    assert!(gid(&find(&v, "Gym").unwrap().1).is_none());
}

/// An event file the user made by hand, which the app itself would not have named this way.
fn by_hand(v: &Vault, path: &str, title: &str) {
    fs::create_dir_all(v.abs(path).parent().unwrap()).unwrap();
    fs::write(v.abs(path), format!("---\ntitle: {title}\ndate: 2026-12-20\ncalendar: Google\n---\n")).unwrap();
}

#[test]
fn a_hidden_event_file_is_sent_once() {
    for p in ["Calendar/.2026-12-20 Draft.md", "Calendar/.old/2026-12-20 Draft.md"] {
        let (_d, v) = setup();
        let mut g = Fake::default();
        by_hand(&v, p, "Draft");
        by_hand(&v, "Calendar/zz.md", "Ordinary");
        let errors: Vec<String> = (0..3).flat_map(|_| sync_with(&v, &mut g).unwrap().errors).collect();
        assert_eq!(g.log.iter().filter(|l| l.contains("Draft")).count(), 1, "{p}: {:?}", g.log);
        assert_eq!(g.log.iter().filter(|l| l.contains("Ordinary")).count(), 1, "{p}: {:?}", g.log);
        assert!(errors.is_empty(), "{p}: {errors:?}");
        assert!(gid(&find(&v, "Draft").unwrap().1).is_some());
    }
}

#[test]
fn a_calendar_folder_that_is_a_link_is_sent_once() {
    let (_d, v) = setup();
    let elsewhere = tempfile::tempdir().unwrap();
    let _ = fs::remove_dir_all(v.abs("Calendar"));
    std::os::unix::fs::symlink(elsewhere.path(), v.abs("Calendar")).unwrap();
    by_hand(&v, "Calendar/2026-12-20 Draft.md", "Draft");
    let mut g = Fake::default();
    for _ in 0..3 {
        let r = sync_with(&v, &mut g).unwrap();
        assert!(r.errors.is_empty(), "{r:?}");
    }
    assert!(gid(&find(&v, "Draft").unwrap().1).is_some());
    assert_eq!(g.log, ["insert \"Draft\""]);
}

#[test]
fn a_hidden_event_file_follows_changes_on_both_sides() {
    let (_d, v) = setup();
    let mut g = Fake::default();
    let p = "Calendar/.old/2026-12-20 Draft.md";
    by_hand(&v, p, "Draft");
    sync_with(&v, &mut g).unwrap();
    let id = gid(&find(&v, "Draft").unwrap().1).unwrap();
    g.log.clear();

    // an edit here is sent to the same event
    let text = fs::read_to_string(v.abs(p)).unwrap();
    fs::write(v.abs(p), format!("{text}bring snacks\n")).unwrap();
    sync_with(&v, &mut g).unwrap();
    assert_eq!(g.log, [format!("patch {id}")]);

    // an edit on Google reaches the file
    let mut e = g.events[&id].clone();
    e["summary"] = json!("Final");
    g.put(e);
    let r = sync_with(&v, &mut g).unwrap();
    assert!(r.errors.is_empty(), "{r:?}");
    assert!(find(&v, "Draft").is_none() && gid(&find(&v, "Final").unwrap().1) == Some(id));

    // a deletion on Google moves a hidden file to the trash, and nothing is sent back
    by_hand(&v, p, "Second");
    sync_with(&v, &mut g).unwrap();
    let id = gid(&find(&v, "Second").unwrap().1).unwrap();
    g.delete("primary", &id).unwrap();
    g.log.clear();
    let r = sync_with(&v, &mut g).unwrap();
    assert!(r.errors.is_empty() && r.removed == 1, "{r:?}");
    assert!(find(&v, "Second").is_none() && g.log.is_empty(), "{:?}", g.log);
}

#[test]
fn mass_deletion_is_refused() {
    let (_d, v) = setup();
    let mut g = Fake::default();
    for i in 0..30 {
        g.put(json!({"id": format!("e{i}"), "summary": format!("Event {i}"), "start": {"date": "2026-12-20"}, "end": {"date": "2026-12-21"}}));
    }
    sync_with(&v, &mut g).unwrap();
    fs::remove_dir_all(v.abs("Calendar")).unwrap();
    let r = sync_with(&v, &mut g).unwrap();
    assert!(r.errors.iter().any(|e| e.contains("didn't delete")), "{r:?}");
    assert!(g.events.values().all(|x| x["status"] != "cancelled"));
}

#[test]
fn unsupported_rules_use_google_dates() {
    let (_d, v) = setup();
    let mut g = Fake::default();
    g.put(json!({"id": "m", "summary": "Board meeting", "start": {"date": "2026-12-08"}, "end": {"date": "2026-12-09"}, "recurrence": ["RRULE:FREQ=MONTHLY;BYDAY=2TU"]}));
    sync_with(&v, &mut g).unwrap();
    let evs = calendar::events(&v, "2026-12-01", "2026-12-31").unwrap();
    let dates: Vec<&str> = evs.iter().filter(|e| e.title == "Board meeting").map(|e| e.date.as_str()).collect();
    assert_eq!(dates, vec!["2026-12-08", "2026-12-15"], "dates come from Google's instances");
    assert!(calendar::rule_supported("FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270101"));
    assert!(!calendar::rule_supported("FREQ=MONTHLY;BYDAY=2TU"));
    assert!(!calendar::rule_supported("FREQ=MONTHLY;BYMONTHDAY=-1"));
}

#[test]
fn read_only_calendars_never_push() {
    let (_d, v) = setup();
    save_links(&v, vec![LinkedCal { id: "holidays".into(), name: "Holidays".into(), local: "Holidays".into(), read_only: true, ..Default::default() }]).unwrap();
    let mut g = Fake::default();
    g.put(json!({"id": "h", "summary": "Christmas", "start": {"date": "2026-12-25"}, "end": {"date": "2026-12-26"}}));
    sync_with(&v, &mut g).unwrap();
    let ev = calendar::events(&v, "2026-12-25", "2026-12-25").unwrap();
    assert!(ev.iter().any(|e| e.title == "Christmas" && e.read_only));
    let (p, _, _) = find(&v, "Christmas").unwrap();
    let mut e = calendar::get(&v, &p).unwrap();
    e.title = "Xmas".into();
    calendar::save(&v, &e).unwrap();
    sync_with(&v, &mut g).unwrap();
    assert!(g.log.is_empty(), "{:?}", g.log);
}

#[test]
fn helpers() {
    assert_eq!(dec("a%2Fb+c"), "a/b c");
    assert_eq!(enc("a b/c"), "a%20b%2Fc");
    assert_eq!(html_to_text("x<br>y &amp; <a href=\"https://a.b\">link</a>"), "x\ny & [link](https://a.b)");
    let f = from_google(&json!({"summary": "x", "start": {"dateTime": "2026-12-15T23:00:00Z"}, "end": {"dateTime": "2026-12-16T00:30:00Z"}, "recurrence": ["RRULE:FREQ=DAILY;UNTIL=20261231T155959Z"]})).unwrap();
    let expected_until = calendar::to_local(NaiveDate::from_ymd_opt(2026, 12, 31).unwrap().and_hms_opt(15, 59, 59).unwrap(), None, true).format("%Y%m%d").to_string();
    assert_eq!(f.repeat.unwrap(), format!("FREQ=DAILY;UNTIL={expected_until}"));
}

/// Renaming has to reach every event file the sync can see, or the sync takes the ones left behind
/// for events moved out of the linked calendar and deletes them on Google.
#[test]
fn renaming_a_calendar_keeps_its_events_on_google() {
    for linked_folder in [true, false] {
        let (_d, v) = setup();
        let elsewhere = tempfile::tempdir().unwrap();
        let path = if linked_folder {
            let _ = fs::remove_dir_all(v.abs("Calendar"));
            std::os::unix::fs::symlink(elsewhere.path(), v.abs("Calendar")).unwrap();
            "Calendar/2026-12-20 Draft.md"
        } else {
            "Calendar/.old/2026-12-20 Draft.md"
        };
        by_hand(&v, path, "Draft");
        let mut g = Fake::default();
        sync_with(&v, &mut g).unwrap();
        g.log.clear();

        let (_, moved) = calendar::rename_calendar(&v, "Google", "Uni events").unwrap();
        let r = sync_with(&v, &mut g).unwrap();
        assert!(!g.log.iter().any(|l| l.starts_with("delete")), "{path}: {:?}", g.log);
        assert!(r.errors.is_empty(), "{path}: {r:?}");
        assert_eq!(moved, 1, "{path}");
        let (_, fm, _) = find(&v, "Draft").unwrap();
        assert_eq!(markdown::get_str(&fm, "calendar").as_deref(), Some("Uni events"), "{path}");
        assert!(gid(&fm).is_some(), "{path}");
    }
}
