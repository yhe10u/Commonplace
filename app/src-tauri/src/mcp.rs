//! MCP server: lets Claude (Claude Desktop, Claude Code) read and update the
//! vault. Run as `commonplace mcp [--vault <folder>]`; speaks JSON-RPC 2.0 over
//! stdin/stdout (one message per line). Works on the vault files directly, so
//! the app doesn't need to be open; when it is, it refreshes as files change.
//!
//! Deliberately has no delete tools: Claude can read, create and update.

use crate::{calendar, habits, index, journal, lookup, markdown, modules, notes, vault::Vault};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Map, Value as Json};
use std::io::{BufRead, Write};
use std::path::PathBuf;

const INSTRUCTIONS: &str = "Commonplace is the user's local journal, habit tracker, notes (Zettelkasten), collections (Books, Movies, Projects… with typed fields) and calendar. \
Everything is Markdown files in their vault. Start with get_overview to see collections, fields and habits. \
Dates are YYYY-MM-DD in the user's local time. Link pages with [[Page name]]. \
Prefer appending over rewriting the user's writing. There are no delete tools.";


fn config_vault() -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    let p = PathBuf::from(home).join("Library/Application Support/io.github.yhe10u.commonplace/config.json");
    let cfg: Json = serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()?;
    cfg.get("lastVault").and_then(|v| v.as_str()).map(PathBuf::from)
}

fn open_vault() -> Result<Vault> {
    let args: Vec<String> = std::env::args().collect();
    let path = args
        .iter()
        .position(|a| a == "--vault")
        .and_then(|i| args.get(i + 1))
        .map(|p| PathBuf::from(p.replacen('~', &std::env::var("HOME").unwrap_or_default(), 1)))
        .or_else(config_vault)
        .ok_or_else(|| anyhow!("No vault given. Use --vault <folder> or open a vault in the Commonplace app once."))?;
    if !crate::vault::is_vault(&path) {
        bail!("{} is not a Commonplace vault (no .commonplace folder)", path.display());
    }
    Vault::open_for_claude(&path)
}

/// Entry point for `commonplace mcp`.
pub fn serve() {
    let vault = match open_vault() {
        Ok(v) => Some(v),
        Err(e) => {
            eprintln!("commonplace mcp: {e}");
            None
        }
    };
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let msg: Json = match serde_json::from_str(&line) {
            Ok(m) => m,
            Err(e) => {
                let _ = writeln!(out, "{}", json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": e.to_string()}}));
                let _ = out.flush();
                continue;
            }
        };
        let Some(id) = msg.get("id").cloned() else { continue }; // notifications need no reply
        let method = msg["method"].as_str().unwrap_or("");
        let reply = match method {
            "initialize" => Ok(json!({
                "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": "commonplace", "version": env!("CARGO_PKG_VERSION")},
                "instructions": INSTRUCTIONS
            })),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({"tools": tools()})),
            "tools/call" => {
                let name = msg["params"]["name"].as_str().unwrap_or("");
                let args = msg["params"]["arguments"].clone();
                let result = match &vault {
                    Some(v) => call(v, name, &args),
                    None => Err(anyhow!("Commonplace couldn't open a vault. Open one in the Commonplace app, or pass --vault <folder>.")),
                };
                Ok(match result {
                    Ok(v) => json!({"content": [{"type": "text", "text": if v.is_string() { v.as_str().unwrap().to_string() } else { serde_json::to_string_pretty(&v).unwrap_or_default() }}]}),
                    Err(e) => json!({"content": [{"type": "text", "text": e.to_string()}], "isError": true}),
                })
            }
            _ => Err((-32601, format!("Unknown method {method}"))),
        };
        let resp = match reply {
            Ok(r) => json!({"jsonrpc": "2.0", "id": id, "result": r}),
            Err((code, m)) => json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": m}}),
        };
        let _ = writeln!(out, "{resp}");
        let _ = out.flush();
    }
}

// ---------- tool definitions ----------

fn tool(name: &str, description: &str, props: Json, required: &[&str], read_only: bool) -> Json {
    json!({
        "name": name,
        "description": description,
        "inputSchema": {"type": "object", "properties": props, "required": required},
        "annotations": {"readOnlyHint": read_only, "destructiveHint": false}
    })
}

fn tools() -> Vec<Json> {
    let date = json!({"type": "string", "description": "YYYY-MM-DD; defaults to today"});
    vec![
        tool("get_overview", "Start here. Today's date, collections with their fields and options, habits, calendars and counts.", json!({}), &[], true),
        tool("search", "Full-text search across journal, notes, habits and collection records.", json!({"query": {"type": "string"}, "limit": {"type": "integer"}}), &["query"], true),
        tool("read_page", "Read any page (journal day, note, record, habit, event) as Markdown, by vault path or by [[name]].", json!({"path": {"type": "string"}, "name": {"type": "string", "description": "Page name as used in [[links]], or a date"}}), &[], true),
        tool("journal_read", "Read one day's journal entry: title, mood (1-5), energy (1-5), tags, text and habits done.", json!({"date": date}), &[], true),
        tool("journal_recent", "Summaries of recent journal entries (title, mood, energy, excerpt).", json!({"limit": {"type": "integer", "description": "default 14"}}), &[], true),
        tool("journal_append", "Add a timestamped line to a day's journal (creates the entry if needed). Use for logging what happened.", json!({"text": {"type": "string"}, "date": date}), &["text"], false),
        tool("journal_update", "Set a day's title, mood (1-5), energy (1-5) or tags. Doesn't change the written text.", json!({"date": date, "title": {"type": "string"}, "mood": {"type": "integer"}, "energy": {"type": "integer"}, "tags": {"type": "array", "items": {"type": "string"}}}), &[], false),
        tool("note_create", "Create a note. type: fleeting (inbox), literature, permanent (default) or moc (map of content). Body is Markdown; link with [[Name]].", json!({"title": {"type": "string"}, "body": {"type": "string"}, "type": {"type": "string", "enum": ["fleeting", "literature", "permanent", "moc"]}, "tags": {"type": "array", "items": {"type": "string"}}}), &["title"], false),
        tool("note_append", "Append Markdown to the end of an existing note.", json!({"title": {"type": "string"}, "text": {"type": "string"}}), &["title", "text"], false),
        tool("habits_status", "All habits with today's status, current streak, best streak and 30-day completion.", json!({}), &[], true),
        tool("habit_log", "Log a habit for a day. For check habits value defaults to done; for count/duration habits give the amount. value 0 clears the day.", json!({"habit": {"type": "string", "description": "habit name or id"}, "date": date, "value": {"type": "number"}}), &["habit"], false),
        tool("habit_create", "Create a habit. kind: check | count | duration (minutes). schedule: daily | weekdays (with days 1=Mon..7=Sun) | per_week (with times).", json!({"name": {"type": "string"}, "icon": {"type": "string"}, "kind": {"type": "string", "enum": ["check", "count", "duration"]}, "target": {"type": "number"}, "unit": {"type": "string"}, "schedule": {"type": "string", "enum": ["daily", "weekdays", "per_week"]}, "days": {"type": "array", "items": {"type": "integer"}}, "times": {"type": "integer"}, "area": {"type": "string"}}), &["name"], false),
        tool("collection_get", "A collection's full manifest (fields, options, views, lookup).", json!({"id": {"type": "string"}}), &["id"], true),
        tool("collection_save", "Create or update a collection from a manifest: {name, icon, color, description, fields:[{key?, name, type, options?:[{value,color}], to?}], views:[{name, type: table|board|gallery, groupBy?, sortBy?, sortDesc?, cover?, filters?}], template?, lookup?:{provider: books|anime|movies|shows, map:{detail: fieldKey}}}. Field types: text, number, checkbox, select, multi_select, status, date, rating, url, relation. To update, pass the id and the full manifest (get it with collection_get first; keep existing field keys).", json!({"manifest": {"type": "object"}}), &["manifest"], false),
        tool("records_list", "Records of a collection with their field values. Optional filter on one field (exact match; for multi-select, contains).", json!({"collection": {"type": "string"}, "field": {"type": "string"}, "value": {}, "limit": {"type": "integer"}}), &["collection"], true),
        tool("record_create", "Add a record to a collection. values uses field keys from get_overview; relation fields take [\"[[Page]]\"]; dates YYYY-MM-DD; select values must be existing options.", json!({"collection": {"type": "string"}, "title": {"type": "string"}, "values": {"type": "object"}, "notes": {"type": "string", "description": "Markdown body (defaults to the collection's template)"}}), &["collection", "title"], false),
        tool("record_update", "Change field values of a record (found by path, or by title within a collection). Only the given fields change; null clears one.", json!({"collection": {"type": "string"}, "title": {"type": "string"}, "path": {"type": "string"}, "values": {"type": "object"}, "append_notes": {"type": "string"}}), &["values"], false),
        tool("record_from_lookup", "Look a title up in the collection's catalogue (Open Library, AniList, TVmaze, TMDB/Wikipedia) and add it with cover and details filled in. Use pick to choose a result other than the first (see lookup).", json!({"collection": {"type": "string"}, "query": {"type": "string"}, "pick": {"type": "integer"}, "values": {"type": "object", "description": "extra values, e.g. status"}}), &["collection", "query"], false),
        tool("lookup", "Search a public catalogue without saving: provider books | anime | movies | shows.", json!({"provider": {"type": "string", "enum": ["books", "anime", "movies", "shows"]}, "query": {"type": "string"}}), &["provider", "query"], true),
        tool("calendar_events", "Events between two dates: the user's calendars, subscriptions (e.g. Google), journal days and collection dates.", json!({"from": date, "to": date}), &[], true),
        tool("home_widget_add", "Add a custom mini-app widget to the user's Home screen. html is a full widget body (HTML + <style> + <script>) that runs in a sandbox that can't fetch or load anything from the web. The widget starts with no access to the user's data and you can't grant it: after adding it, tell the user which areas it reads so they can allow them in its settings. Read data with commonplace.today(), commonplace.journal.recent(n), commonplace.journal.range(from,to) → [{date,mood,energy,words}], commonplace.habits.list(), commonplace.habits.summary() → {todayDue,todayDone,habits:[{id,streak,best,rate30,doneToday}]}, commonplace.habits.heatmap(from,to,habitId?) → [{date,ratio}], commonplace.notes.list(type?), commonplace.collections(), commonplace.collection(id) → [{title,values}], commonplace.calendar.events(from,to), commonplace.addDays(date,n), commonplace.onRefresh(fn). All return promises, which reject for an area the user hasn't allowed, so show that error. Use theme CSS variables (var(--text), var(--muted), var(--accent), var(--card2), var(--green)…) and helper classes .big .muted .faint .row .bar>i.", json!({"title": {"type": "string"}, "html": {"type": "string"}, "width": {"type": "integer", "description": "grid columns 2-12, default 4"}, "height": {"type": "integer", "description": "rows of 84px, default 3"}}), &["title", "html"], false),
        tool("event_create", "Add a calendar event. Times HH:MM (24h); omit start for all-day. repeat uses RRULE, e.g. FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270601.", json!({"title": {"type": "string"}, "date": date, "start": {"type": "string"}, "end": {"type": "string"}, "end_date": {"type": "string"}, "repeat": {"type": "string"}, "calendar": {"type": "string"}, "location": {"type": "string"}, "notes": {"type": "string"}}), &["title"], false),
    ]
}

// ---------- tool implementations ----------

fn arg<'a>(a: &'a Json, k: &str) -> Option<&'a str> {
    a.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty())
}
fn date_arg(a: &Json) -> Result<String> {
    let d = arg(a, "date").map(String::from).unwrap_or_else(markdown::today);
    journal::parse_date(&d)?;
    Ok(d)
}

fn call(v: &Vault, name: &str, a: &Json) -> Result<Json> {
    v.refresh_for_claude()?;
    match name {
        "get_overview" => overview(v),
        "search" => Ok(serde_json::to_value(journal::search(v, arg(a, "query").ok_or_else(|| anyhow!("query is required"))?, None, a["limit"].as_i64().unwrap_or(20))?)?),
        "read_page" => read_page(v, a),
        "journal_read" => {
            let d = date_arg(a)?;
            let e = journal::get(v, &d)?;
            let done: Vec<String> = habits::done_on_day(v, &d)?.into_iter().map(|h| h.name).collect();
            Ok(json!({"date": d, "exists": e.exists, "title": e.title, "mood": e.mood, "energy": e.energy, "tags": e.tags, "text": if e.exists { markdown::redact_private(&e.body).into_owned() } else { String::new() }, "habitsDone": done, "path": e.path}))
        }
        "journal_recent" => Ok(serde_json::to_value(journal::list(v, a["limit"].as_i64().unwrap_or(14).clamp(1, 100), None)?)?),
        "journal_append" => {
            let e = journal::append(v, &date_arg(a)?, arg(a, "text").ok_or_else(|| anyhow!("text is required"))?)?;
            Ok(json!(format!("Added to the journal for {} ({})", e.date, e.path)))
        }
        "journal_update" => {
            let d = date_arg(a)?;
            let mut e = journal::get(v, &d)?;
            if let Some(t) = a.get("title").and_then(|x| x.as_str()) {
                e.title = t.into();
            }
            if let Some(m) = a.get("mood").and_then(|x| x.as_i64()) {
                e.mood = Some(m.clamp(1, 5));
            }
            if let Some(m) = a.get("energy").and_then(|x| x.as_i64()) {
                e.energy = Some(m.clamp(1, 5));
            }
            if let Some(t) = a.get("tags").and_then(|x| x.as_array()) {
                e.tags = t.iter().filter_map(|x| x.as_str().map(String::from)).collect();
            }
            let e = journal::save(v, &e)?;
            Ok(json!({"date": e.date, "title": e.title, "mood": e.mood, "energy": e.energy, "tags": e.tags}))
        }
        "note_create" => {
            let kind = arg(a, "type").unwrap_or("permanent");
            let mut n = notes::create(v, arg(a, "title").ok_or_else(|| anyhow!("title is required"))?, kind, a["body"].as_str().unwrap_or(""), "")?;
            if let Some(t) = a.get("tags").and_then(|x| x.as_array()) {
                n.tags = t.iter().filter_map(|x| x.as_str().map(String::from)).collect();
                n = notes::save(v, &n)?;
            }
            Ok(json!(format!("Created [[{}]] ({})", n.title, n.path)))
        }
        "note_append" => {
            let title = arg(a, "title").ok_or_else(|| anyhow!("title is required"))?;
            let n = notes::list(v, None, None)?.into_iter().find(|n| n.title.eq_ignore_ascii_case(title)).ok_or_else(|| anyhow!("No note called “{title}”"))?;
            let mut full = notes::get(v, &n.path)?;
            full.body = format!("{}\n\n{}\n", full.body.trim_end(), a["text"].as_str().unwrap_or("").trim());
            notes::save(v, &full)?;
            Ok(json!(format!("Appended to [[{}]]", full.title)))
        }
        "habits_status" => {
            let list = habits::list(v)?;
            let s = habits::summary(v, &markdown::today())?;
            let rows: Vec<Json> = list
                .iter()
                .filter(|h| !h.archived)
                .map(|h| {
                    let st = s.habits.iter().find(|x| x.id == h.id);
                    json!({"id": h.id, "name": h.name, "kind": h.kind, "target": h.target, "unit": h.unit, "schedule": h.schedule,
                        "dueToday": st.map(|x| x.due_today), "doneToday": st.map(|x| x.done_today), "valueToday": st.map(|x| x.value_today),
                        "streak": st.map(|x| x.streak), "best": st.map(|x| x.best), "rate30": st.and_then(|x| x.rate30)})
                })
                .collect();
            Ok(json!({"today": markdown::today(), "dueToday": s.today_due, "doneToday": s.today_done, "perfectDays": s.perfect_days, "habits": rows}))
        }
        "habit_log" => {
            let key = arg(a, "habit").ok_or_else(|| anyhow!("habit is required"))?;
            let h = habits::list(v)?
                .into_iter()
                .find(|h| h.id.eq_ignore_ascii_case(key) || h.name.eq_ignore_ascii_case(key))
                .ok_or_else(|| anyhow!("No habit called “{key}”. Use habits_status to see names."))?;
            let d = date_arg(a)?;
            let value = a.get("value").and_then(|x| x.as_f64()).unwrap_or(if h.kind == "check" { 1.0 } else { h.target });
            habits::set_checkin(v, &d, &h.id, Some(value).filter(|x| *x > 0.0), "")?;
            Ok(json!(match (value > 0.0, h.kind == "check") {
                (false, _) => format!("Cleared {} for {d}", h.name),
                (true, true) => format!("Marked {} done for {d}", h.name),
                (true, false) => format!("Logged {} for {d}: {value} {}", h.name, h.unit).trim_end().to_string(),
            }))
        }
        "habit_create" => {
            let h = habits::Habit {
                id: String::new(),
                path: String::new(),
                name: arg(a, "name").ok_or_else(|| anyhow!("name is required"))?.into(),
                icon: arg(a, "icon").unwrap_or("✓").into(),
                color: "#7cc79a".into(),
                kind: arg(a, "kind").unwrap_or("check").into(),
                target: a["target"].as_f64().unwrap_or(1.0),
                unit: arg(a, "unit").unwrap_or("").into(),
                schedule: habits::Schedule {
                    kind: arg(a, "schedule").unwrap_or("daily").into(),
                    days: a["days"].as_array().map(|d| d.iter().filter_map(|x| x.as_u64().map(|n| n as u32)).collect()).unwrap_or_default(),
                    times: a["times"].as_u64().unwrap_or(3) as u32,
                },
                area: arg(a, "area").unwrap_or("").into(),
                archived: false,
                created: String::new(),
                order: habits::list(v)?.len() as i64,
                notes: None,
            };
            let h = habits::save(v, &h, &markdown::today())?;
            Ok(json!(format!("Created habit “{}” (id {})", h.name, h.id)))
        }
        "collection_get" => {
            let mut m = modules::get(v, arg(a, "id").ok_or_else(|| anyhow!("id is required"))?)?;
            for view in &mut m.views {
                view.sizes.retain(|path, _| v.page(path).is_ok());
            }
            Ok(serde_json::to_value(m)?)
        }
        "collection_save" => {
            let mut m: modules::Module = serde_json::from_value(a["manifest"].clone()).map_err(|e| anyhow!("Manifest not understood: {e}"))?;
            // the card sizes that collection_get holds back stay as they were
            if let Ok(old) = modules::get(v, &m.id) {
                for view in &mut m.views {
                    for was in old.views.iter().filter(|x| x.id == view.id) {
                        for (path, size) in was.sizes.iter().filter(|(path, _)| v.page(path).is_err()) {
                            view.sizes.entry(path.clone()).or_insert(*size);
                        }
                    }
                }
            }
            let saved = modules::save(v, &m)?;
            Ok(json!({"saved": saved.id, "folder": saved.folder, "fields": saved.fields.iter().map(|f| json!({"key": f.key, "name": f.name, "type": f.kind})).collect::<Vec<_>>()}))
        }
        "records_list" => {
            let id = collection_id(v, arg(a, "collection"))?;
            let mut rs = modules::records(v, &id)?;
            if let Some(f) = arg(a, "field") {
                let want = &a["value"];
                rs.retain(|r| match r.values.get(f) {
                    Some(Json::Array(xs)) => xs.iter().any(|x| x == want || x.as_str() == want.as_str()),
                    Some(x) => x == want || (x.as_str().is_some() && x.as_str() == want.as_str()),
                    None => want.is_null(),
                });
            }
            rs.truncate(a["limit"].as_u64().unwrap_or(100) as usize);
            Ok(json!(rs.into_iter().map(|r| json!({"title": r.title, "path": r.path, "values": r.values})).collect::<Vec<_>>()))
        }
        "record_create" => {
            let id = collection_id(v, arg(a, "collection"))?;
            v.page(&modules::get(v, &id)?.folder)?;
            let vals = a["values"].as_object().cloned().unwrap_or_default();
            let mut r = modules::record_create(v, &id, arg(a, "title").ok_or_else(|| anyhow!("title is required"))?, &vals)?;
            if let Some(n) = a["notes"].as_str() {
                r.body = Some(n.into());
                r = modules::record_save(v, &r)?;
            }
            Ok(json!(format!("Added [[{}]] ({})", r.title, r.path)))
        }
        "record_update" => {
            let path = match arg(a, "path") {
                Some(p) => p.to_string(),
                None => {
                    let id = collection_id(v, arg(a, "collection"))?;
                    let t = arg(a, "title").ok_or_else(|| anyhow!("Give path, or collection and title"))?;
                    modules::records(v, &id)?.into_iter().find(|r| r.title.eq_ignore_ascii_case(t)).map(|r| r.path).ok_or_else(|| anyhow!("No record “{t}”"))?
                }
            };
            let mut r = modules::record_get(v, &path)?;
            if r.module.is_empty() || !path.ends_with(".md") {
                bail!("That file is not a record in a collection");
            }
            for (k, val) in a["values"].as_object().cloned().unwrap_or_default() {
                r.values.insert(k, val);
            }
            if let Some(extra) = a["append_notes"].as_str() {
                r.body = Some(format!("{}\n\n{}\n", r.body.unwrap_or_default().trim_end(), extra.trim()));
            } else {
                r.body = None;
            }
            let r = modules::record_save(v, &r)?;
            Ok(json!({"updated": r.path, "values": r.values}))
        }
        "record_from_lookup" => record_from_lookup(v, a),
        "lookup" => Ok(serde_json::to_value(lookup::search(arg(a, "provider").unwrap_or("books"), arg(a, "query").unwrap_or(""), tmdb_key().as_deref())?)?),
        "calendar_events" => {
            let from = arg(a, "from").map(String::from).unwrap_or_else(markdown::today);
            let to = arg(a, "to").map(String::from).unwrap_or_else(|| (chrono::Local::now().date_naive() + chrono::Duration::days(7)).format("%Y-%m-%d").to_string());
            let evs = calendar::events(v, &from, &to)?;
            Ok(json!(evs.into_iter().map(|e| json!({"title": e.title, "date": e.date, "endDate": e.end_date, "start": e.start, "end": e.end, "allDay": e.all_day, "calendar": e.calendar, "location": e.location, "recurring": e.recurring})).collect::<Vec<_>>()))
        }
        "home_widget_add" => {
            let mut layout = v.read_json("layouts/home.json").unwrap_or_else(crate::seed::default_layout);
            let widgets = layout["widgets"].as_array_mut().ok_or_else(|| anyhow!("Home layout is malformed"))?;
            let bottom = widgets.iter().map(|w| w["y"].as_i64().unwrap_or(0) + w["h"].as_i64().unwrap_or(1)).max().unwrap_or(0);
            let id = format!("w-{}", chrono::Local::now().format("%H%M%S%3f"));
            widgets.push(json!({
                "id": id, "type": "custom", "x": 0, "y": bottom,
                "w": a["width"].as_i64().unwrap_or(4).clamp(2, 12), "h": a["height"].as_i64().unwrap_or(3).clamp(1, 8),
                "config": {"title": arg(a, "title").unwrap_or("Custom widget"), "code": a["html"].as_str().unwrap_or(""), "grants": []}
            }));
            v.write_json("layouts/home.json", &layout)?;
            Ok(json!(format!("Added “{}” to the bottom of Home. It can't read any of the user's data yet, and only the user can allow that. Ask them to click “Edit layout” on Home, open the widget's ⚙, and under “This widget may read” tick the areas it needs.", arg(a, "title").unwrap_or("Custom widget"))))
        }
        "event_create" => {
            let cal = arg(a, "calendar").map(String::from).unwrap_or_else(|| calendar::config(v).calendars.first().map(|c| c.name.clone()).unwrap_or_default());
            let e = calendar::Event {
                title: arg(a, "title").ok_or_else(|| anyhow!("title is required"))?.into(),
                date: date_arg(a)?,
                start: arg(a, "start").map(String::from),
                end: arg(a, "end").map(String::from),
                end_date: arg(a, "end_date").map(String::from),
                all_day: arg(a, "start").is_none(),
                repeat: arg(a, "repeat").map(String::from),
                calendar: cal,
                location: arg(a, "location").unwrap_or("").into(),
                notes: a["notes"].as_str().map(String::from),
                ..Default::default()
            };
            let e = calendar::save(v, &e)?;
            Ok(json!(format!("Added “{}” on {}{} ({})", e.title, e.date, e.start.map(|s| format!(" at {s}")).unwrap_or_default(), e.path.unwrap_or_default())))
        }
        _ => bail!("Unknown tool {name}"),
    }
}

fn tmdb_key() -> Option<String> {
    let home = std::env::var("HOME").ok()?;
    let cfg: Json = serde_json::from_str(&std::fs::read_to_string(PathBuf::from(home).join("Library/Application Support/io.github.yhe10u.commonplace/config.json")).ok()?).ok()?;
    cfg.get("tmdbKey").and_then(|k| k.as_str()).filter(|k| !k.is_empty()).map(String::from)
}

/// A collection id from an id or a name ("books", "Books", "Movies & Shows").
fn collection_id(v: &Vault, c: Option<&str>) -> Result<String> {
    let c = c.ok_or_else(|| anyhow!("collection is required"))?;
    let all = modules::list(v)?;
    all.iter()
        .find(|m| m.id.eq_ignore_ascii_case(c) || m.name.eq_ignore_ascii_case(c))
        .map(|m| m.id.clone())
        .ok_or_else(|| anyhow!("No collection “{c}”. Collections: {}", all.iter().map(|m| m.name.as_str()).collect::<Vec<_>>().join(", ")))
}

fn overview(v: &Vault) -> Result<Json> {
    let mods = modules::list(v)?;
    let js = journal::stats(v, &markdown::today())?;
    let nc = notes::counts(v)?;
    let cal = calendar::config(v);
    Ok(json!({
        "today": markdown::today(),
        "weekday": chrono::Local::now().format("%A").to_string(),
        "vault": v.root.to_string_lossy(),
        "journal": {"entries": js.entries, "streak": js.streak, "writtenToday": js.written_today, "moodAvg30": js.mood_avg_30},
        "notes": {"total": nc.total, "byType": nc.by_kind, "topTags": nc.tags.iter().take(15).collect::<Vec<_>>()},
        "habits": habits::list(v)?.into_iter().filter(|h| !h.archived).map(|h| json!({"id": h.id, "name": h.name, "kind": h.kind, "target": h.target, "unit": h.unit, "schedule": h.schedule})).collect::<Vec<_>>(),
        "collections": mods.iter().map(|m| json!({
            "id": m.id, "name": m.name, "records": m.count, "folder": m.folder,
            "lookup": m.lookup.as_ref().map(|l| l.provider.clone()),
            "fields": m.fields.iter().map(|f| {
                let mut o = Map::new();
                o.insert("key".into(), json!(f.key));
                o.insert("name".into(), json!(f.name));
                o.insert("type".into(), json!(f.kind));
                if !f.options.is_empty() { o.insert("options".into(), json!(f.options.iter().map(|x| x.value.clone()).collect::<Vec<_>>())); }
                if let Some(t) = &f.to { o.insert("to".into(), json!(t)); }
                Json::Object(o)
            }).collect::<Vec<_>>()
        })).collect::<Vec<_>>(),
        "calendars": cal.calendars.iter().map(|c| c.name.clone()).collect::<Vec<_>>(),
        "subscribedCalendars": cal.subscriptions.iter().map(|s| s.name.clone()).collect::<Vec<_>>(),
    }))
}

fn read_page(v: &Vault, a: &Json) -> Result<Json> {
    let path = match (arg(a, "path"), arg(a, "name")) {
        (Some(p), _) => p.to_string(),
        (None, Some(n)) if journal::parse_date(n).is_ok() => journal::path_for(journal::parse_date(n)?),
        (None, Some(n)) => {
            let db = v.db();
            db.query_row(
                "SELECT path FROM files WHERE module NOT IN ('habit-log','template') AND (lower(title)=lower(?1) OR lower(id)=lower(?1) OR lower(path) LIKE '%/' || lower(?1) || '.md') LIMIT 1",
                [n],
                |r| r.get::<_, String>(0),
            )
            .map_err(|_| anyhow!("No page called “{n}”"))?
        }
        _ => bail!("Give a path or a name"),
    };
    v.page(&path)?;
    let text = v.read(&path).ok_or_else(|| anyhow!("No file at {path}"))?;
    if text.contains(crate::seal::ARMOR_BEGIN) {
        bail!("That page is locked, so it is not shared with Claude");
    }
    let keys = [journal::stem(&path)];
    let links: Vec<String> = index::backlinks(&v.db(), &keys, &path)?.into_iter().map(|(p, ..)| p).collect();
    // what's inside a private toggle is not shared, not even sealed
    let text: String = markdown::redact_private(&text).chars().take(60_000).collect();
    Ok(json!({"path": path, "markdown": text, "linkedFrom": links}))
}

/// Same mapping rules as the app's lookup dialog: choices must match existing options.
fn record_from_lookup(v: &Vault, a: &Json) -> Result<Json> {
    let id = collection_id(v, arg(a, "collection"))?;
    let m = modules::get(v, &id)?;
    v.page(&m.folder)?;
    let l = m.lookup.clone().ok_or_else(|| anyhow!("{} has no lookup source. Set one in the collection's builder (or with collection_save).", m.name))?;
    let items = lookup::search(&l.provider, arg(a, "query").ok_or_else(|| anyhow!("query is required"))?, tmdb_key().as_deref())?;
    let pick = a["pick"].as_u64().unwrap_or(0) as usize;
    let item = items.get(pick).ok_or_else(|| anyhow!("No result {pick} for that search ({} found)", items.len()))?;
    let mut vals = Map::new();
    for (detail, key) in &l.map {
        let Some(f) = m.fields.iter().find(|f| &f.key == key) else { continue };
        if detail == "cover" {
            if let Some(c) = &item.cover {
                let p = lookup::download_cover(v, c, &item.title).unwrap_or_else(|_| c.clone());
                vals.insert(key.clone(), json!(p));
            }
            continue;
        }
        let Some(raw) = item.fields.get(detail) else { continue };
        let as_list: Vec<String> = match raw {
            Json::Array(xs) => xs.iter().filter_map(|x| x.as_str().map(String::from).or_else(|| x.as_i64().map(|n| n.to_string()))).collect(),
            Json::String(s) if !s.is_empty() => vec![s.clone()],
            Json::Number(n) => vec![n.to_string()],
            _ => vec![],
        };
        let matched = |x: &str| f.options.iter().find(|o| o.value.eq_ignore_ascii_case(x) || x.to_lowercase().contains(&o.value.to_lowercase())).map(|o| o.value.clone());
        match f.kind.as_str() {
            "multi_select" => {
                let mut picked: Vec<String> = as_list.iter().filter_map(|x| matched(x)).collect();
                picked.dedup();
                if !picked.is_empty() {
                    vals.insert(key.clone(), json!(picked));
                }
            }
            "select" | "status" => {
                if let Some(o) = as_list.iter().find_map(|x| matched(x)) {
                    vals.insert(key.clone(), json!(o));
                }
            }
            "number" | "rating" => {
                if let Some(n) = as_list.first().and_then(|x| x.parse::<f64>().ok()) {
                    vals.insert(key.clone(), json!(n));
                }
            }
            _ => {
                if !as_list.is_empty() {
                    vals.insert(key.clone(), json!(as_list.join(", ")));
                }
            }
        }
    }
    for (k, val) in a["values"].as_object().cloned().unwrap_or_default() {
        vals.insert(k, val);
    }
    let r = modules::record_create(v, &id, &item.title, &vals)?;
    Ok(json!({"added": r.title, "path": r.path, "values": r.values, "otherResults": items.iter().skip(1).take(4).map(|i| format!("{}{}", i.title, i.year.map(|y| format!(" ({y})")).unwrap_or_default())).collect::<Vec<_>>()}))
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::Path;

    const PRIVATE: &str = "---\nsecret: hunter2\n---\nkeep me";

    /// A folder holding a vault with a Books collection and one record, next to a file that is not the vault's.
    fn setup() -> (tempfile::TempDir, Vault) {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("outside")).unwrap();
        fs::write(dir.path().join("outside/other.md"), PRIVATE).unwrap();
        let v = Vault::open_for_claude(&dir.path().join("vault")).unwrap();
        let manifest = json!({"name": "Books", "fields": [{"name": "Year", "type": "number"}]});
        call(&v, "collection_save", &json!({"manifest": manifest})).unwrap();
        call(&v, "record_create", &json!({"collection": "Books", "title": "Dune", "values": {"year": 1}, "notes": "body"})).unwrap();
        (dir, v)
    }

    /// Every way a path can point somewhere other than a page, or give a page a second name.
    fn bad_paths(dir: &Path, v: &Vault) -> Vec<String> {
        symlink(dir.join("outside"), v.root.join("Books/away")).unwrap();
        symlink(dir.join("outside/other.md"), v.root.join("Books/link.md")).unwrap();
        symlink(v.root.join(crate::vault::META), v.root.join("Books/meta")).unwrap();
        fs::write(v.root.join(".commonplace/calendars.json"), r#"{"url": "hunter2"}"#).unwrap();
        fs::write(v.root.join(".commonplace/private.md"), PRIVATE).unwrap();
        let absolute = dir.join("outside/other.md").to_string_lossy().to_string();
        [
            absolute.as_str(),
            "../outside/other.md",
            "Books/../../outside/other.md",
            "Books/../Books/Dune.md",
            ".commonplace/calendars.json",
            "./.commonplace/calendars.json",
            ".Commonplace/calendars.json",
            "\u{feff}.commonplace/calendars.json",
            "Books/../.commonplace/private.md",
            "Books/./../.commonplace/private.md",
            "Books/away/other.md",
            "Books/link.md",
            "Books/meta/private.md",
            "./Books/Dune.md",
            "Books/./Dune.md",
            "Books//Dune.md",
        ]
        .map(String::from)
        .to_vec()
    }

    fn files_under(dir: &Path) -> Vec<String> {
        let mut all: Vec<String> = walkdir::WalkDir::new(dir).into_iter().flatten().map(|e| e.path().to_string_lossy().to_string()).collect();
        all.sort();
        all
    }

    #[test]
    fn record_update_refuses_paths_that_are_not_records() {
        let (dir, v) = setup();
        let before = v.read("Books/Dune.md").unwrap();
        let mut allowed = vec![];
        for p in bad_paths(dir.path(), &v) {
            if let Ok(got) = call(&v, "record_update", &json!({"path": p, "values": {"year": 2}, "append_notes": "added"})) {
                allowed.push(format!("{p} -> {got}"));
            }
        }
        assert!(allowed.is_empty(), "allowed:\n{}", allowed.join("\n"));
        for f in [dir.path().join("outside/other.md"), v.root.join(".commonplace/private.md")] {
            assert_eq!(fs::read_to_string(&f).unwrap(), PRIVATE, "{f:?} was changed");
        }
        assert_eq!(v.read("Books/Dune.md").unwrap(), before);
    }

    #[test]
    fn read_page_refuses_paths_that_are_not_pages() {
        let (dir, v) = setup();
        let mut allowed = vec![];
        for p in bad_paths(dir.path(), &v) {
            if let Ok(got) = call(&v, "read_page", &json!({"path": p})) {
                allowed.push(format!("{p} -> {got}"));
            }
        }
        assert!(allowed.is_empty(), "allowed:\n{}", allowed.join("\n"));
    }

    #[test]
    fn a_collection_folder_stays_inside_the_vault() {
        let (dir, v) = setup();
        symlink(dir.path().join("outside"), v.root.join("Linked")).unwrap();
        let mut before = files_under(dir.path());
        for (n, folder) in ["..", ".", ".commonplace", ".Commonplace", "\u{feff}..", "../outside", "/", "Linked"].iter().enumerate() {
            let name = format!("Escape {n}");
            let _ = call(&v, "collection_save", &json!({"manifest": {"name": name, "folder": folder, "fields": []}}));
            let _ = call(&v, "record_create", &json!({"collection": name, "title": "Planted", "values": {}}));
        }
        let vault = v.root.to_string_lossy().to_string();
        let mut after = files_under(dir.path());
        let ours = |p: &String| p.starts_with(&format!("{vault}/")) && !p.starts_with(&format!("{vault}/.commonplace/")) || p.ends_with(".module.json") || p.contains("/.commonplace/index.db");
        before.retain(|p| !ours(p));
        after.retain(|p| !ours(p));
        assert_eq!(before, after, "something was written outside the vault's pages");
    }

    /// A collection that an earlier version saved with a folder outside the vault can't be written through.
    #[test]
    fn an_old_collection_that_points_outside_is_not_followed() {
        let (dir, v) = setup();
        symlink(dir.path().join("outside"), v.root.join("Linked")).unwrap();
        for (n, folder) in ["..", "../outside", ".commonplace", "Linked"].iter().enumerate() {
            let id = format!("old{n}");
            fs::write(v.root.join(format!(".commonplace/modules/{id}.module.json")), json!({"id": id, "name": id, "kind": "collection", "folder": folder, "lookup": {"provider": "none"}}).to_string()).unwrap();
            v.reload_modules().unwrap();
            assert!(call(&v, "record_create", &json!({"collection": id, "title": "Planted", "values": {}})).is_err(), "{folder}");
            // refused for its folder, before anything is looked up online
            let e = call(&v, "record_from_lookup", &json!({"collection": id, "query": "Planted"})).unwrap_err().to_string();
            assert!(e.contains("the vault's pages"), "{folder}: {e}");
        }
        assert!(!files_under(dir.path()).iter().any(|p| p.contains("Planted")));
    }

    #[test]
    fn records_are_still_updated_by_title_and_by_path() {
        let (_dir, v) = setup();
        call(&v, "record_update", &json!({"collection": "Books", "title": "dune", "values": {"year": 1965}})).unwrap();
        assert!(v.read("Books/Dune.md").unwrap().contains("year: 1965"));
        call(&v, "record_update", &json!({"path": "Books/Dune.md", "values": {"year": 1966}, "append_notes": "more"})).unwrap();
        let text = v.read("Books/Dune.md").unwrap();
        assert!(text.contains("year: 1966") && text.contains("body") && text.contains("more"), "{text}");

        // spaces, accents, dots inside a name, and sub-folders are ordinary
        fs::create_dir_all(v.root.join("Books/Ciencia ficción")).unwrap();
        for p in ["Books/Cien años de soledad.md", "Books/Ciencia ficción/L'Étranger… vol. 2.md", "Books/日本語 ノート.md", "Books/Wait... what.md"] {
            fs::write(v.root.join(p), "---\nyear: 1\n---\nbody").unwrap();
            call(&v, "record_update", &json!({"path": p, "values": {"year": 1967}})).unwrap();
            let page = call(&v, "read_page", &json!({"path": p})).unwrap();
            assert!(page["markdown"].as_str().unwrap().contains("year: 1967"), "{p}: {page}");
        }
        assert_eq!(call(&v, "records_list", &json!({"collection": "Books"})).unwrap().as_array().unwrap().len(), 5);
    }

    #[test]
    fn record_update_leaves_pages_that_are_not_records_alone() {
        let (_dir, v) = setup();
        for p in ["Journal/2026/12/2026-12-14.md", "Notes/Plan.md", "Tasks.md", "Habits/_log/2026-12.csv", "Books/list.txt"] {
            fs::create_dir_all(v.abs(p).parent().unwrap()).unwrap();
            fs::write(v.abs(p), "plain text").unwrap();
            assert!(call(&v, "record_update", &json!({"path": p, "values": {"year": 2}, "append_notes": "x"})).is_err(), "{p}");
            assert_eq!(fs::read_to_string(v.abs(p)).unwrap(), "plain text", "{p}");
        }
    }

    #[test]
    fn a_collection_made_in_the_app_later_can_be_updated() {
        for by_path in [true, false] {
            let (_dir, claude) = setup();
            let app = Vault::open(&claude.root).unwrap();
            call(&app, "collection_save", &json!({"manifest": {"name": "Films", "fields": [{"name": "Year", "type": "number"}]}})).unwrap();
            call(&app, "record_create", &json!({"collection": "Films", "title": "Alien", "values": {"year": 1}})).unwrap();
            let which = if by_path { json!({"path": "Films/Alien.md", "values": {"year": 1979}}) } else { json!({"collection": "Films", "title": "Alien", "values": {"year": 1979}}) };
            call(&claude, "record_update", &which).unwrap();
            assert!(claude.read("Films/Alien.md").unwrap().contains("year: 1979"));
        }
    }

    #[test]
    fn a_title_that_starts_with_a_dot_makes_an_ordinary_page() {
        let (_dir, v) = setup();
        for title in [".hack//SIGN", "...And Justice for All", ".NET notes", ".."] {
            call(&v, "record_create", &json!({"collection": "Books", "title": title, "values": {"year": 2}})).unwrap();
            call(&v, "record_update", &json!({"collection": "Books", "title": title, "values": {"year": 2002}})).unwrap_or_else(|e| panic!("{title}: {e}"));
            call(&v, "note_create", &json!({"title": format!("{title} note"), "body": "x", "tags": ["a"]})).unwrap_or_else(|e| panic!("{title}: {e}"));
        }
    }

    #[test]
    fn folders_linked_elsewhere_work_in_the_app_and_stay_closed_to_claude() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let app = Vault::open(&root).unwrap();
        let books = json!({"manifest": {"id": "books", "name": "Books", "fields": []}});
        call(&app, "collection_save", &json!({"manifest": {"name": "Books", "fields": []}})).unwrap();
        for name in ["Journal", "Notes", "Calendar", "Habits", "Books"] {
            fs::rename(root.join(name), dir.path().join(name)).unwrap();
            symlink(dir.path().join(name), root.join(name)).unwrap();
        }
        // open before the app writes, so what it saves through the links stays in the shared index
        let claude = Vault::open_for_claude(&root).unwrap();
        for (tool, args) in [
            ("journal_append", json!({"date": "2026-12-01", "text": "zebra in the journal"})),
            ("journal_update", json!({"date": "2026-12-01", "mood": 5})),
            ("note_create", json!({"title": "Zebra note", "body": "zebra body", "tags": ["zebratag"]})),
            ("event_create", json!({"title": "Zebra meeting", "date": "2026-12-01"})),
            ("habit_create", json!({"name": "Zebra walk"})),
        ] {
            call(&app, tool, &args).unwrap_or_else(|e| panic!("the app could not {tool}: {e}"));
        }
        // the app's own function: the record_create tool has a check of its own
        modules::record_create(&app, "books", "Zebra book", &Default::default()).unwrap();
        assert!(journal::search(&app, "zebra", None, 20).unwrap().len() >= 3, "the index does list them");

        let overview = call(&claude, "get_overview", &json!({})).unwrap();
        assert_eq!((&overview["journal"]["entries"], &overview["journal"]["moodAvg30"], &overview["notes"]["total"]), (&json!(0), &Json::Null, &json!(0)), "{overview}");
        for (tool, args) in [
            ("search", json!({"query": "zebra"})),
            ("journal_recent", json!({})),
            ("records_list", json!({"collection": "Books"})),
            ("calendar_events", json!({"from": "2026-12-01", "to": "2026-12-02"})),
            ("habits_status", json!({})),
            ("get_overview", json!({})),
        ] {
            let got = call(&claude, tool, &args).map(|g| g.to_string()).unwrap_or_default();
            assert!(!got.to_lowercase().contains("zebra"), "{tool}: {got}");
        }
        for (tool, args) in [
            ("journal_read", json!({"date": "2026-12-01"})),
            ("journal_append", json!({"date": "2026-12-01", "text": "Planted"})),
            ("journal_update", json!({"date": "2026-12-01", "title": "Planted"})),
            ("note_create", json!({"title": "Planted"})),
            ("note_append", json!({"title": "Zebra note", "text": "Planted"})),
            ("event_create", json!({"title": "Planted", "date": "2026-12-01"})),
            ("habit_create", json!({"name": "Planted"})),
            ("habit_log", json!({"habit": "Zebra walk"})),
            ("record_create", json!({"collection": "Books", "title": "Planted"})),
            ("record_update", json!({"collection": "Books", "title": "Zebra book", "append_notes": "Planted"})),
            ("read_page", json!({"name": "Zebra note"})),
            ("collection_save", books),
        ] {
            assert!(call(&claude, tool, &args).is_err(), "{tool} was allowed");
        }
        assert!(journal::search(&app, "zebra", None, 20).unwrap().len() >= 3, "Claude's scans leave the app's index alone");
        for f in files_under(dir.path()).iter().filter(|p| !p.contains(".commonplace")) {
            assert!(!f.contains("Planted") && !fs::read_to_string(f).is_ok_and(|t| t.contains("Planted")), "{f}");
        }
    }

    #[test]
    fn a_widget_claude_adds_can_read_nothing_until_the_user_allows_it() {
        let (_dir, v) = setup();
        let areas = json!(["journal", "habits", "notes", "collections", "calendar"]);
        let said = call(&v, "home_widget_add", &json!({"title": "Mood", "html": "<div></div>", "grants": areas})).unwrap();
        let layout = v.read_json("layouts/home.json").unwrap();
        let added = layout["widgets"].as_array().unwrap().last().unwrap();
        assert_eq!(added["config"], json!({"title": "Mood", "code": "<div></div>", "grants": []}));
        assert!(said.as_str().unwrap().contains("⚙"), "Claude is told where the user allows it: {said}");
        let tool = tools().into_iter().find(|t| t["name"] == "home_widget_add").unwrap();
        assert!(tool["inputSchema"]["properties"].get("grants").is_none(), "{tool}");
    }

    #[test]
    fn check_ins_in_a_linked_log_are_not_told_to_claude() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let app = Vault::open(&root).unwrap();
        call(&app, "habit_create", &json!({"name": "Walk"})).unwrap();
        fs::rename(root.join("Habits/_log"), dir.path().join("log")).unwrap();
        symlink(dir.path().join("log"), root.join("Habits/_log")).unwrap();
        let claude = Vault::open_for_claude(&root).unwrap();
        call(&app, "habit_log", &json!({"habit": "Walk"})).unwrap();
        assert_eq!(call(&app, "habits_status", &json!({})).unwrap()["doneToday"], 1);

        let status = call(&claude, "habits_status", &json!({})).unwrap();
        assert_eq!((&status["doneToday"], &status["habits"][0]["doneToday"]), (&json!(0), &json!(false)), "{status}");
        assert_eq!(call(&claude, "journal_read", &json!({})).unwrap()["habitsDone"], json!([]));
        assert!(call(&claude, "habit_log", &json!({"habit": "Walk"})).is_err());
    }

    #[test]
    fn card_sizes_claude_is_not_shown_survive_its_save() {
        let (dir, v) = setup();
        symlink(dir.path().join("outside/other.md"), v.root.join("Books/Linked.md")).unwrap();
        let app = Vault::open(&v.root).unwrap();
        let mut m = modules::get(&app, "books").unwrap();
        m.views[0].sizes.insert("Books/Linked.md".into(), [2, 2]);
        m.views[0].sizes.insert("Books/Dune.md".into(), [3, 1]);
        modules::save(&app, &m).unwrap();

        let shown = call(&v, "collection_get", &json!({"id": "books"})).unwrap();
        assert!(shown.to_string().contains("Books/Dune.md") && !shown.to_string().contains("Linked.md"), "{shown}");
        call(&v, "collection_save", &json!({"manifest": shown})).unwrap();
        app.reload_modules().unwrap();
        assert_eq!(modules::get(&app, "books").unwrap().views[0].sizes.len(), 2);
    }
}
