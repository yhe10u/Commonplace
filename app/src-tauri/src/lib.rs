#![recursion_limit = "256"]
mod backup;
mod biometric;
mod calendar;
mod demo;
mod desktop;
mod folders;
mod google;
mod habits;
mod icons;
mod lookup;
mod ideas;
mod index;
mod journal;
mod markdown;
mod migrate;
mod mcp;
mod modules;
mod notes;
mod lock;
mod logins;
mod seal;
mod seed;
mod system;
mod tasks;
mod templates;
mod vault;

use serde::Serialize;
use serde_json::Value as Json;
use std::{
    path::PathBuf,
    sync::{Arc, RwLock},
};
use tauri::{AppHandle, Emitter, Manager, State};
use vault::{Vault, VaultInfo};

type Res<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Default)]
struct AppState {
    vault: RwLock<Option<Arc<Vault>>>,
}

impl AppState {
    fn vault(&self) -> Res<Arc<Vault>> {
        self.vault.read().unwrap().clone().ok_or_else(|| "No vault is open".to_string())
    }
}

// ---------- app & vault ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InitInfo {
    config: Json,
    vault: Option<VaultInfo>,
    default_vault_path: String,
}

fn open_vault(app: &AppHandle, state: &AppState, path: &PathBuf, sample: bool, remember: bool) -> Res<VaultInfo> {
    lock::lock(); // a different vault never inherits the unlocked key
    let was_empty = !crate::vault::is_vault(&path);
    let v = Arc::new(Vault::open(path).map_err(err)?);
    seed::ensure_defaults(&v).map_err(err)?;
    modules::add_synopsis_field(&v).map_err(err)?;
    if sample && was_empty {
        let today = chrono::Local::now().date_naive();
        seed::sample_data(&v, today).map_err(err)?;
    }
    v.start_watcher(app.clone()).map_err(err)?;
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_directory(path, true);
    }
    let info = v.info();
    ideas::resume(v.clone(), models_dir(app));
    *state.vault.write().unwrap() = Some(v);
    if remember {
        let mut cfg = vault::read_config(app);
        cfg["lastVault"] = Json::String(info.path.clone());
        remember_recent(&mut cfg, &info);
        vault::write_config(app, &cfg).map_err(err)?;
    }
    Ok(info)
}

/// Most recently opened first, at most eight, each folder once.
fn remember_recent(cfg: &mut Json, info: &VaultInfo) {
    let mut list: Vec<Json> = cfg.get("recentVaults").and_then(|l| l.as_array()).cloned().unwrap_or_default();
    list.retain(|r| r.get("path").and_then(|p| p.as_str()) != Some(info.path.as_str()));
    list.insert(0, serde_json::json!({ "path": info.path, "name": info.name, "opened": chrono::Local::now().to_rfc3339() }));
    list.truncate(8);
    cfg["recentVaults"] = Json::Array(list);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentVault {
    path: String,
    name: String,
    opened: String,
    /// The folder is still there and is a vault.
    exists: bool,
}

#[tauri::command]
fn vault_recents(app: AppHandle) -> Vec<RecentVault> {
    let cfg = vault::read_config(&app);
    let mut out: Vec<RecentVault> = cfg
        .get("recentVaults")
        .and_then(|l| l.as_array())
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let path = r.get("path")?.as_str()?.to_string();
            Some(RecentVault {
                exists: crate::vault::is_vault(&PathBuf::from(&path)),
                name: r.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string(),
                opened: r.get("opened").and_then(|n| n.as_str()).unwrap_or("").to_string(),
                path,
            })
        })
        .collect();
    // the vault opened before recents were kept still shows up
    if let Some(last) = cfg.get("lastVault").and_then(|p| p.as_str()) {
        if !out.iter().any(|r| r.path == last) {
            out.push(RecentVault {
                exists: crate::vault::is_vault(&PathBuf::from(last)),
                name: PathBuf::from(last).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                opened: String::new(),
                path: last.to_string(),
            });
        }
    }
    out
}

/// Take a folder off the recent list (nothing on disk changes).
#[tauri::command]
fn vault_forget(app: AppHandle, path: String) -> Res<()> {
    let mut cfg = vault::read_config(&app);
    if let Some(list) = cfg.get_mut("recentVaults").and_then(|l| l.as_array_mut()) {
        list.retain(|r| r.get("path").and_then(|p| p.as_str()) != Some(path.as_str()));
    }
    if cfg.get("lastVault").and_then(|p| p.as_str()) == Some(path.as_str()) {
        cfg.as_object_mut().map(|o| o.remove("lastVault"));
    }
    vault::write_config(&app, &cfg).map_err(err)
}

/// Close the open vault (after the window closed): back to the start screen.
#[tauri::command]
fn vault_close(state: State<AppState>) {
    lock::lock();
    *state.vault.write().unwrap() = None;
}

#[tauri::command]
fn app_init(app: AppHandle, state: State<AppState>) -> Res<InitInfo> {
    let config = vault::read_config(&app);
    let mut info = state.vault.read().unwrap().as_ref().map(|v| v.info());
    // COMMONPLACE_VAULT=/path opens that vault for this run only (testing, a second vault)
    // without changing which vault the app remembers.
    if info.is_none() {
        if let Ok(p) = std::env::var("COMMONPLACE_VAULT") {
            info = open_vault(&app, &state, &PathBuf::from(p), false, false).ok();
        }
    }
    if info.is_none() {
        if let Some(p) = config.get("lastVault").and_then(|p| p.as_str()) {
            let p = PathBuf::from(p);
            if crate::vault::is_vault(&p) {
                info = open_vault(&app, &state, &p, false, true).ok();
            }
        }
    }
    let home = std::env::var("HOME").unwrap_or_default();
    Ok(InitInfo { config: vault::read_config(&app), vault: info, default_vault_path: format!("{home}/Documents/Commonplace Vault") })
}

#[tauri::command]
fn vault_open(app: AppHandle, state: State<AppState>, path: String, sample: bool, force: Option<bool>) -> Res<VaultInfo> {
    let p = PathBuf::from(&path);
    // A brand-new vault inside a code project mixes your notes with source files.
    let is_new = !crate::vault::is_vault(&p);
    let looks_like_code = ["package.json", "Cargo.toml", "node_modules", ".git", "pyproject.toml"].iter().any(|f| p.join(f).exists());
    if is_new && looks_like_code && !force.unwrap_or(false) {
        return Err("CODE_FOLDER".into());
    }
    open_vault(&app, &state, &p, sample, true)
}

#[tauri::command]
fn vault_rebuild_index(state: State<AppState>) -> Res<index::ScanStats> {
    state.vault()?.rebuild_index().map_err(err)
}

#[tauri::command]
fn config_set(app: AppHandle, patch: Json) -> Res<Json> {
    let mut cfg = vault::read_config(&app);
    if let (Some(c), Some(p)) = (cfg.as_object_mut(), patch.as_object()) {
        for (k, v) in p {
            c.insert(k.clone(), v.clone());
        }
    }
    vault::write_config(&app, &cfg).map_err(err)?;
    Ok(cfg)
}

// ---------- journal ----------

#[tauri::command]
fn journal_get(state: State<AppState>, date: String) -> Res<journal::Entry> {
    journal::get(&*state.vault()?, &date).map_err(err)
}

#[tauri::command]
fn journal_save(state: State<AppState>, entry: journal::Entry) -> Res<journal::Entry> {
    journal::save(&*state.vault()?, &entry).map_err(err)
}

#[tauri::command]
fn journal_delete(state: State<AppState>, date: String) -> Res<()> {
    journal::delete(&*state.vault()?, &date).map_err(err)
}

#[tauri::command]
fn journal_list(state: State<AppState>, limit: i64, before: Option<String>) -> Res<Vec<journal::EntrySummary>> {
    journal::list(&*state.vault()?, limit, before.as_deref()).map_err(err)
}

#[tauri::command]
fn journal_range(state: State<AppState>, from: String, to: String) -> Res<Vec<journal::DayPoint>> {
    journal::range(&*state.vault()?, &from, &to).map_err(err)
}

#[tauri::command]
fn journal_stats(state: State<AppState>, today: String) -> Res<journal::Stats> {
    journal::stats(&*state.vault()?, &today).map_err(err)
}

#[tauri::command]
fn journal_on_this_day(state: State<AppState>, date: String) -> Res<Vec<journal::EntrySummary>> {
    journal::on_this_day(&*state.vault()?, &date).map_err(err)
}

#[tauri::command]
fn journal_templates(state: State<AppState>, target: Option<String>) -> Res<Vec<journal::Template>> {
    journal::templates_for(&*state.vault()?, target.as_deref().unwrap_or("journal")).map_err(err)
}

#[tauri::command]
fn note_template(state: State<AppState>, name: String, title: String) -> Res<String> {
    Ok(journal::note_template(&*state.vault()?, &name, &title))
}

#[tauri::command]
fn notes_find(state: State<AppState>, filter: notes::Filter) -> Res<Vec<notes::NoteSummary>> {
    notes::find(&*state.vault()?, &filter).map_err(err)
}

#[tauri::command]
fn notes_tags(state: State<AppState>) -> Res<Vec<(String, i64)>> {
    notes::tags(&*state.vault()?).map_err(err)
}

#[tauri::command]
fn journal_find(state: State<AppState>, filter: journal::Filter) -> Res<Vec<journal::EntrySummary>> {
    journal::find(&*state.vault()?, &filter).map_err(err)
}

#[tauri::command]
fn journal_tags(state: State<AppState>) -> Res<Vec<(String, i64)>> {
    journal::tags(&*state.vault()?).map_err(err)
}

#[tauri::command]
fn journal_template_get(state: State<AppState>, name: String) -> Res<journal::TemplateDoc> {
    journal::template_get(&*state.vault()?, &name).map_err(err)
}

#[tauri::command]
fn journal_template_save(state: State<AppState>, old: Option<String>, template: journal::TemplateDoc, target: Option<String>) -> Res<String> {
    journal::template_save_for(&*state.vault()?, target.as_deref().unwrap_or("journal"), old.as_deref(), &template).map_err(err)
}

#[tauri::command]
fn journal_template_delete(state: State<AppState>, name: String, target: Option<String>) -> Res<()> {
    journal::template_delete_for(&*state.vault()?, target.as_deref().unwrap_or("journal"), &name).map_err(err)
}

#[tauri::command]
fn journal_template_default(state: State<AppState>, name: String, target: Option<String>) -> Res<()> {
    journal::set_default_for(&*state.vault()?, target.as_deref().unwrap_or("journal"), &name).map_err(err)
}

#[tauri::command]
fn journal_apply_template(state: State<AppState>, name: String, date: String) -> Res<String> {
    journal::apply_template(&*state.vault()?, &name, &date).map_err(err)
}

#[tauri::command]
fn search(state: State<AppState>, query: String, module: Option<String>, limit: Option<i64>) -> Res<Vec<journal::SearchHit>> {
    journal::search(&*state.vault()?, &query, module.as_deref(), limit.unwrap_or(20)).map_err(err)
}

// ---------- links ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Backlink {
    path: String,
    module: String,
    title: String,
    date: Option<String>,
    snippet: String,
}

/// Pages that link to `path`. A page is known by its file name, title and id.
#[tauri::command]
fn backlinks(state: State<AppState>, path: String) -> Res<Vec<Backlink>> {
    let v = state.vault()?;
    let stem = journal::stem(&path);
    let mut keys = vec![stem.clone()];
    {
        let db = v.db();
        if let Ok((title, id)) = db.query_row(
            "SELECT title, COALESCE(id,'') FROM files WHERE path=?1",
            [&path],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        ) {
            keys.push(title);
            keys.push(id);
        }
    }
    let rows = index::backlinks(&v.db(), &keys, &path).map_err(err)?;
    let needles: Vec<String> = keys.iter().filter(|k| !k.is_empty()).map(|k| k.to_lowercase()).collect();
    Ok(rows
        .into_iter()
        .map(|(p, module, title, body)| {
            // the line that contains the link, as context
            let snippet = body
                .lines()
                .find(|l| {
                    let ll = l.to_lowercase();
                    needles.iter().any(|n| ll.contains(&format!("[[{n}")))
                })
                .map(|l| markdown::excerpt(l, 160))
                .unwrap_or_default();
            let date = (module == "journal").then(|| journal::stem(&p));
            Backlink { path: p, module, title, date, snippet }
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LinkTarget {
    module: String,
    path: Option<String>,
    key: String,
    label: String,
}

/// Where a `[[target]]` points. Dates always resolve to a journal day.
#[tauri::command]
fn resolve_link(state: State<AppState>, target: String) -> Res<Option<LinkTarget>> {
    let v = state.vault()?;
    let (name, _) = notes::split_target(&target);
    let t = name.as_str();
    if journal::parse_date(t).is_ok() {
        return Ok(Some(LinkTarget { module: "journal".into(), path: None, key: t.into(), label: t.into() }));
    }
    let db = v.db();
    let found = db
        .query_row(
            "SELECT path, module, title, COALESCE(id,'') FROM files
             WHERE (module IN ('journal','habit','note','template') OR module LIKE 'record:%')
               AND (lower(title)=lower(?1) OR lower(id)=lower(?1) OR lower(path) LIKE '%/' || lower(?1) || '.md')
             ORDER BY CASE module WHEN 'habit' THEN 0 WHEN 'journal' THEN 1 ELSE 2 END LIMIT 1",
            [t],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)),
        )
        .ok();
    Ok(found.map(|(path, module, title, id)| {
        let key = match module.as_str() {
            "journal" => journal::stem(&path),
            m if m.starts_with("record:") => path.clone(),
            _ => id,
        };
        LinkTarget { module, path: Some(path), key, label: title }
    }))
}

/// Suggestions for `[[` autocomplete: habits, collection records, notes, journal days.
#[tauri::command]
fn link_targets(state: State<AppState>, query: String) -> Res<Vec<LinkTarget>> {
    let v = state.vault()?;
    let db = v.db();
    let q = format!("%{}%", query.to_lowercase());
    let mut st = db
        .prepare(
            "SELECT path, module, title FROM files
             WHERE (module IN ('journal','habit','note') OR module LIKE 'record:%') AND (lower(title) LIKE ?1 OR lower(path) LIKE ?1)
             ORDER BY CASE WHEN module = 'habit' THEN 0 WHEN module LIKE 'record:%' THEN 1 WHEN module = 'note' THEN 2 ELSE 3 END, path DESC LIMIT 30",
        )
        .map_err(err)?;
    let rows = st
        .query_map([q], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .map_err(err)?;
    Ok(rows
        .flatten()
        .map(|(path, module, title)| {
            let stem = journal::stem(&path);
            let (key, label) = match module.as_str() {
                "journal" => (stem.clone(), if title.is_empty() { stem } else { format!("{stem} · {title}") }),
                "habit" => (title.clone(), title),
                _ => (stem.clone(), if title.is_empty() { stem } else { title }),
            };
            LinkTarget { module, path: Some(path), key, label }
        })
        .collect())
}

// ---------- habits ----------

#[tauri::command]
fn habits_list(state: State<AppState>) -> Res<Vec<habits::Habit>> {
    habits::list(&*state.vault()?).map_err(err)
}

#[tauri::command]
fn habit_get(state: State<AppState>, id: String) -> Res<habits::Habit> {
    habits::get(&*state.vault()?, &id).map_err(err)
}

#[tauri::command]
fn habit_save(state: State<AppState>, habit: habits::Habit, today: String) -> Res<habits::Habit> {
    habits::save(&*state.vault()?, &habit, &today).map_err(err)
}

#[tauri::command]
fn habit_delete(state: State<AppState>, id: String) -> Res<()> {
    habits::delete(&*state.vault()?, &id).map_err(err)
}

#[tauri::command]
fn habits_reorder(state: State<AppState>, ids: Vec<String>) -> Res<()> {
    habits::reorder(&*state.vault()?, &ids).map_err(err)
}

#[tauri::command]
fn checkins_range(state: State<AppState>, from: String, to: String) -> Res<Vec<habits::Checkin>> {
    habits::checkins(&*state.vault()?, &from, &to).map_err(err)
}

#[tauri::command]
fn checkin_set(state: State<AppState>, date: String, habit: String, value: Option<f64>, note: Option<String>) -> Res<()> {
    habits::set_checkin(&*state.vault()?, &date, &habit, value, note.as_deref().unwrap_or("")).map_err(err)
}

#[tauri::command]
fn habits_summary(state: State<AppState>, today: String) -> Res<habits::Summary> {
    habits::summary(&*state.vault()?, &today).map_err(err)
}

#[tauri::command]
fn habits_heatmap(state: State<AppState>, from: String, to: String, habit: Option<String>) -> Res<Vec<habits::HeatDay>> {
    habits::heatmap(&*state.vault()?, &from, &to, habit.as_deref()).map_err(err)
}

#[tauri::command]
fn habits_done_on(state: State<AppState>, date: String) -> Res<Vec<habits::Habit>> {
    habits::done_on_day(&*state.vault()?, &date).map_err(err)
}

// ---------- notes ----------

#[tauri::command]
fn notes_list(state: State<AppState>, kind: Option<String>, tag: Option<String>) -> Res<Vec<notes::NoteSummary>> {
    notes::list(&*state.vault()?, kind.as_deref(), tag.as_deref()).map_err(err)
}

#[tauri::command]
fn note_get(state: State<AppState>, path: String) -> Res<notes::Note> {
    notes::get(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
fn note_create(state: State<AppState>, title: String, kind: String, body: Option<String>, folder: Option<String>) -> Res<notes::Note> {
    notes::create_in(&*state.vault()?, folder.as_deref().unwrap_or(""), &title, &kind, body.as_deref().unwrap_or(""), "").map_err(err)
}

#[tauri::command]
fn note_folders(state: State<AppState>) -> Res<Vec<String>> {
    notes::folders(&*state.vault()?).map_err(err)
}

#[tauri::command]
fn note_folder_create(state: State<AppState>, folder: String) -> Res<String> {
    notes::folder_create(&*state.vault()?, &folder).map_err(err)
}

#[tauri::command]
fn note_folder_rename(state: State<AppState>, folder: String, name: String) -> Res<String> {
    notes::folder_rename(&*state.vault()?, &folder, &name).map_err(err)
}

#[tauri::command]
fn note_folder_delete(state: State<AppState>, folder: String) -> Res<()> {
    notes::folder_delete(&*state.vault()?, &folder).map_err(err)
}

#[tauri::command]
fn note_move(state: State<AppState>, path: String, folder: String) -> Res<String> {
    notes::move_note(&*state.vault()?, &path, &folder).map_err(err)
}

#[tauri::command]
fn note_save(state: State<AppState>, note: notes::Note) -> Res<notes::Note> {
    notes::save(&*state.vault()?, &note).map_err(err)
}

// ----- locked notes -----

#[tauri::command]
fn lock_status(state: State<AppState>) -> Res<lock::Status> {
    Ok(lock::status(&*state.vault()?))
}

/// Set up the global password. Returns the 24-word recovery key: show it once.
#[tauri::command]
fn lock_setup(state: State<AppState>, password: String) -> Res<String> {
    lock::setup(&*state.vault()?, &password, seal::Kdf::STRONG).map_err(err)
}

#[tauri::command]
fn lock_unlock(state: State<AppState>, password: String) -> Res<()> {
    lock::unlock(&*state.vault()?, &password).map_err(err)
}

#[tauri::command]
fn lock_unlock_recovery(state: State<AppState>, phrase: String) -> Res<()> {
    lock::unlock_with_recovery(&*state.vault()?, &phrase).map_err(err)
}

#[tauri::command]
fn lock_lock() {
    lock::lock();
}

/// `old` is None right after opening with the recovery key.
#[tauri::command]
fn lock_change_password(state: State<AppState>, old: Option<String>, new: String) -> Res<()> {
    lock::change_password(&*state.vault()?, old.as_deref(), &new, seal::Kdf::STRONG).map_err(err)
}

#[tauri::command]
fn note_lock(state: State<AppState>, path: String, hide_title: bool) -> Res<notes::Note> {
    let v = state.vault()?;
    let path = lock::lock_note(&v, &path, hide_title).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

#[tauri::command]
fn note_remove_lock(state: State<AppState>, path: String) -> Res<notes::Note> {
    let v = state.vault()?;
    let path = lock::remove_lock(&v, &path).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

// Touch ID. These wait for the fingerprint, so they run off the main thread.
#[tauri::command]
async fn lock_bio_enable(state: State<'_, AppState>) -> Res<()> {
    lock::enable_bio(&*state.vault()?).map_err(err)
}

#[tauri::command]
async fn lock_bio_disable(state: State<'_, AppState>) -> Res<()> {
    lock::disable_bio(&*state.vault()?);
    Ok(())
}

#[tauri::command]
async fn lock_unlock_bio(state: State<'_, AppState>) -> Res<()> {
    lock::unlock_bio(&*state.vault()?).map_err(err)
}

#[tauri::command]
async fn note_bio_enable(state: State<'_, AppState>, path: String) -> Res<()> {
    lock::enable_solo_bio(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
async fn note_bio_disable(state: State<'_, AppState>, path: String) -> Res<()> {
    lock::disable_solo_bio(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
async fn note_unlock_solo_bio(state: State<'_, AppState>, path: String) -> Res<notes::Note> {
    let v = state.vault()?;
    lock::unlock_solo_bio(&v, &path).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

// ----- logins -----

#[tauri::command]
fn login_create(state: State<AppState>, title: String, fields: logins::LoginFields, notes: String, hide_title: bool) -> Res<notes::Note> {
    logins::create(&*state.vault()?, &title, &fields, &notes, hide_title).map_err(err)
}

#[tauri::command]
fn logins_import(state: State<AppState>, path: String, hide_title: bool) -> Res<logins::ImportResult> {
    logins::import_csv(&*state.vault()?, &path, hide_title).map_err(err)
}

/// Keep the window out of screenshots and screen recordings (macOS: sharing type none).
#[tauri::command]
fn set_content_protected(window: tauri::WebviewWindow, on: bool) -> Res<()> {
    window.set_content_protected(on).map_err(err)
}

/// Copy a password or code; the clipboard is cleared after `seconds` unless something else was copied.
#[tauri::command]
fn clipboard_copy_secret(text: String, seconds: u64) -> Res<()> {
    system::copy_secret(&text, seconds.clamp(5, 300)).map_err(err)
}

#[derive(Serialize)]
struct SoloLocked {
    note: notes::Note,
    /// The note's own recovery key, if one was asked for. Show it once.
    phrase: Option<String>,
}

#[tauri::command]
fn note_lock_solo(state: State<AppState>, path: String, password: String, recovery: bool, hide_title: bool) -> Res<SoloLocked> {
    let v = state.vault()?;
    let (path, phrase) = lock::lock_note_solo(&v, &path, &password, recovery, hide_title, seal::Kdf::STRONG).map_err(err)?;
    Ok(SoloLocked { note: notes::get(&v, &path).map_err(err)?, phrase })
}

#[tauri::command]
fn note_unlock_solo(state: State<AppState>, path: String, password: String) -> Res<notes::Note> {
    let v = state.vault()?;
    lock::unlock_solo(&v, &path, &password).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

#[tauri::command]
fn note_unlock_solo_recovery(state: State<AppState>, path: String, phrase: String) -> Res<notes::Note> {
    let v = state.vault()?;
    lock::unlock_solo_recovery(&v, &path, &phrase).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

#[tauri::command]
fn note_change_solo_password(state: State<AppState>, path: String, old: Option<String>, new: String) -> Res<()> {
    lock::change_solo_password(&*state.vault()?, &path, old.as_deref(), &new, seal::Kdf::STRONG).map_err(err)
}

#[tauri::command]
fn note_delete(state: State<AppState>, path: String) -> Res<()> {
    notes::delete(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
fn note_unlinked(state: State<AppState>, path: String) -> Res<Vec<notes::Mention>> {
    notes::unlinked_mentions(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
fn note_link_mention(state: State<AppState>, src: String, title: String) -> Res<bool> {
    notes::link_mention(&*state.vault()?, &src, &title).map_err(err)
}

#[tauri::command]
fn note_graph(state: State<AppState>, path: String, depth: Option<u32>) -> Res<notes::Graph> {
    notes::graph(&*state.vault()?, &path, depth.unwrap_or(2), 60).map_err(err)
}

#[tauri::command]
fn page_part(state: State<AppState>, target: String) -> Res<notes::PagePart> {
    notes::page_part(&*state.vault()?, &target).map_err(err)
}

#[tauri::command]
fn note_related(state: State<AppState>, path: String) -> Res<Vec<notes::NoteSummary>> {
    notes::related(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
fn graph_all(state: State<AppState>, include: Vec<String>) -> Res<notes::Graph> {
    notes::graph_all(&*state.vault()?, &include, 800).map_err(err)
}

#[tauri::command]
fn note_continue(state: State<AppState>, path: String, title: String) -> Res<notes::Note> {
    notes::continue_from(&*state.vault()?, &path, &title).map_err(err)
}

#[tauri::command]
fn note_sequence(state: State<AppState>, path: String) -> Res<notes::Sequence> {
    notes::sequence(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
fn notes_counts(state: State<AppState>) -> Res<notes::Counts> {
    notes::counts(&*state.vault()?).map_err(err)
}

#[tauri::command]
fn note_random(state: State<AppState>) -> Res<Option<notes::NoteSummary>> {
    notes::random(&*state.vault()?).map_err(err)
}

// ---------- collections ----------

#[tauri::command]
fn modules_list(state: State<AppState>) -> Res<Vec<modules::Module>> {
    modules::list(&*state.vault()?).map_err(err)
}

#[tauri::command]
fn module_save(state: State<AppState>, module: modules::Module) -> Res<modules::Module> {
    modules::save(&*state.vault()?, &module).map_err(err)
}

#[tauri::command]
fn module_delete(state: State<AppState>, id: String) -> Res<()> {
    modules::delete(&*state.vault()?, &id).map_err(err)
}

#[tauri::command]
fn module_rename_option(state: State<AppState>, id: String, field: String, old: String, new: String) -> Res<usize> {
    modules::rename_option(&*state.vault()?, &id, &field, &old, &new).map_err(err)
}

#[tauri::command]
fn module_templates() -> Vec<modules::Module> {
    seed::collection_templates()
}

#[tauri::command]
fn records_list(state: State<AppState>, module: String) -> Res<Vec<modules::Record>> {
    modules::records(&*state.vault()?, &module).map_err(err)
}

#[tauri::command]
fn record_get(state: State<AppState>, path: String) -> Res<modules::Record> {
    modules::record_get(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
fn record_create(state: State<AppState>, module: String, title: String, values: Option<serde_json::Map<String, Json>>, folder: Option<String>) -> Res<modules::Record> {
    modules::record_create_in(&*state.vault()?, &module, &title, &values.unwrap_or_default(), &folder.unwrap_or_default()).map_err(err)
}

#[tauri::command]
fn record_folders(state: State<AppState>, module: String) -> Res<Vec<String>> {
    modules::record_folders(&*state.vault()?, &module).map_err(err)
}

#[tauri::command]
fn record_folder_create(state: State<AppState>, module: String, folder: String) -> Res<String> {
    modules::record_folder_create(&*state.vault()?, &module, &folder).map_err(err)
}

#[tauri::command]
fn record_folder_rename(state: State<AppState>, module: String, folder: String, name: String) -> Res<String> {
    modules::record_folder_rename(&*state.vault()?, &module, &folder, &name).map_err(err)
}

#[tauri::command]
fn record_folder_move(state: State<AppState>, module: String, folder: String, into: String) -> Res<String> {
    modules::record_folder_move(&*state.vault()?, &module, &folder, &into).map_err(err)
}

#[tauri::command]
fn record_folder_delete(state: State<AppState>, module: String, folder: String) -> Res<()> {
    modules::record_folder_delete(&*state.vault()?, &module, &folder).map_err(err)
}

#[tauri::command]
fn record_move(state: State<AppState>, path: String, folder: String) -> Res<modules::Record> {
    modules::record_move(&*state.vault()?, &path, &folder).map_err(err)
}

#[tauri::command]
fn record_save(state: State<AppState>, record: modules::Record) -> Res<modules::Record> {
    modules::record_save(&*state.vault()?, &record).map_err(err)
}

#[tauri::command]
fn record_delete(state: State<AppState>, path: String) -> Res<()> {
    modules::record_delete(&*state.vault()?, &path).map_err(err)
}

// ---------- calendar ----------

#[tauri::command]
fn calendar_events(state: State<AppState>, from: String, to: String) -> Res<Vec<calendar::Event>> {
    calendar::events(&*state.vault()?, &from, &to).map_err(err)
}

#[tauri::command]
fn calendar_layers(state: State<AppState>) -> Res<Json> {
    calendar::layers(&*state.vault()?).map_err(err)
}

#[tauri::command]
fn calendar_config(state: State<AppState>) -> Res<calendar::Config> {
    Ok(calendar::config(&*state.vault()?))
}

#[tauri::command]
fn calendar_config_save(state: State<AppState>, config: calendar::Config) -> Res<calendar::Config> {
    calendar::save_config(&*state.vault()?, &config).map_err(err)
}

#[tauri::command]
fn tasks_list(state: State<AppState>) -> Res<Vec<tasks::Task>> {
    Ok(tasks::list(&*state.vault()?))
}

#[tauri::command]
fn tasks_save(state: State<AppState>, tasks: Vec<tasks::Task>) -> Res<Vec<tasks::Task>> {
    tasks::save(&*state.vault()?, &tasks).map_err(err)
}

#[tauri::command]
fn calendar_rename(state: State<AppState>, old: String, new: String) -> Res<calendar::Config> {
    calendar::rename_calendar(&*state.vault()?, &old, &new).map(|(c, _)| c).map_err(err)
}

/// Downloads subscriptions on a background thread so the window stays responsive.
#[tauri::command]
async fn calendar_sync(state: State<'_, AppState>, id: Option<String>) -> Res<Vec<calendar::SyncResult>> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || calendar::sync(&v, id.as_deref()))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
fn event_get(state: State<AppState>, path: String) -> Res<calendar::Event> {
    calendar::get(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
fn event_save(state: State<AppState>, event: calendar::Event) -> Res<calendar::Event> {
    let r = calendar::save(&*state.vault()?, &event).map_err(err);
    google_soon();
    r
}

#[tauri::command]
fn event_skip(state: State<AppState>, path: String, date: String) -> Res<()> {
    let r = calendar::skip_occurrence(&*state.vault()?, &path, &date).map_err(err);
    google_soon();
    r
}

#[tauri::command]
fn event_delete(state: State<AppState>, path: String) -> Res<()> {
    let r = calendar::delete(&*state.vault()?, &path).map_err(err);
    google_soon();
    r
}

// ---------- Google Calendar ----------

/// Unix time a sync was asked for (0 = none pending).
static GOOGLE_SOON: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// Sync with Google a few seconds from now (edits in quick succession share one sync).
fn google_soon() {
    GOOGLE_SOON.store(chrono::Local::now().timestamp(), std::sync::atomic::Ordering::Relaxed);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GoogleStatus {
    settings: google::Settings,
    connected: bool,
}

#[tauri::command]
fn google_status(state: State<AppState>) -> Res<GoogleStatus> {
    let v = state.vault()?;
    Ok(GoogleStatus { settings: google::settings(&v), connected: google::connected(&v) })
}

#[tauri::command]
async fn google_connect(app: AppHandle, state: State<'_, AppState>, client_id: String, client_secret: String) -> Res<google::Settings> {
    use tauri_plugin_opener::OpenerExt;
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || {
        google::connect(&v, &client_id, &client_secret, |url| app.opener().open_url(url, None::<&str>).map_err(|e| anyhow::anyhow!("Couldn't open the browser: {e}")))
    })
    .await
    .map_err(err)?
    .map_err(err)
}

#[tauri::command]
async fn google_calendars(state: State<'_, AppState>) -> Res<Vec<google::GoogleCal>> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || google::available(&v)).await.map_err(err)?.map_err(err)
}

#[tauri::command]
fn google_link(state: State<AppState>, calendars: Vec<google::LinkedCal>) -> Res<google::Settings> {
    let r = google::save_links(&*state.vault()?, calendars).map_err(err);
    google_soon();
    r
}

#[tauri::command]
fn google_disconnect(state: State<AppState>) -> Res<google::Settings> {
    google::disconnect(&*state.vault()?).map_err(err)
}

#[tauri::command]
async fn google_sync(app: AppHandle, state: State<'_, AppState>) -> Res<google::Report> {
    let v = state.vault()?;
    let r = tauri::async_runtime::spawn_blocking(move || google::sync(&v)).await.map_err(err)?.map_err(err)?;
    if !r.paths.is_empty() {
        let _ = app.emit("vault-changed", vault::ChangeEvent { paths: r.paths.clone(), modules: vec![] });
    }
    Ok(r)
}

/// Background sync: every 10 minutes, and a few seconds after an event changes.
fn google_background(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = 0i64;
        std::thread::sleep(std::time::Duration::from_secs(8));
        loop {
            let now = chrono::Local::now().timestamp();
            let asked = GOOGLE_SOON.load(std::sync::atomic::Ordering::Relaxed);
            let due = (asked > 0 && now - asked >= 3) || now - last >= 600;
            if due {
                GOOGLE_SOON.store(0, std::sync::atomic::Ordering::Relaxed);
                last = now;
                let v = app.state::<AppState>().vault().ok();
                if let Some(v) = v.filter(|v| google::connected(v)) {
                    match google::sync(&v) {
                        Ok(r) if !r.paths.is_empty() => {
                            let _ = app.emit("vault-changed", vault::ChangeEvent { paths: r.paths, modules: vec![] });
                        }
                        Ok(_) => {}
                        Err(e) => eprintln!("Google sync: {e}"),
                    }
                }
            }
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
    });
}

// ---------- lookup ----------

/// Search a public catalogue (books, anime, movies, shows). Runs off the UI thread.
#[tauri::command]
async fn lookup_search(app: AppHandle, provider: String, query: String) -> Res<Vec<lookup::Item>> {
    let key = vault::read_config(&app).get("tmdbKey").and_then(|k| k.as_str()).map(String::from);
    tauri::async_runtime::spawn_blocking(move || lookup::search(&provider, &query, key.as_deref()))
        .await
        .map_err(err)?
        .map_err(err)
}

/// "Log media": search every catalogue at once.
#[tauri::command]
async fn lookup_search_all(app: AppHandle, query: String) -> Res<Vec<lookup::Item>> {
    let key = vault::read_config(&app).get("tmdbKey").and_then(|k| k.as_str()).map(String::from);
    tauri::async_runtime::spawn_blocking(move || lookup::search_all(&query, key.as_deref(), 6))
        .await
        .map_err(err)?
        .map_err(err)
}

/// Save a cover image into the vault; returns its vault path.
#[tauri::command]
async fn cover_download(state: State<'_, AppState>, url: String, title: String) -> Res<String> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || lookup::download_cover(&v, &url, &title))
        .await
        .map_err(err)?
        .map_err(err)
}

// ---------- quick capture & desktop ----------

#[tauri::command]
fn journal_append(state: State<AppState>, date: String, text: String) -> Res<journal::Entry> {
    journal::append(&*state.vault()?, &date, &text).map_err(err)
}

#[tauri::command]
fn capture_close(app: AppHandle) {
    desktop::close_capture(&app);
}

#[tauri::command]
fn capture_open(app: AppHandle) {
    desktop::open_capture(&app);
}

#[tauri::command]
fn capture_shortcut_get(app: AppHandle) -> String {
    desktop::shortcut(&app)
}

/// Change the global capture shortcut ("" turns it off). Saved only if it registers.
#[tauri::command]
fn capture_shortcut_set(app: AppHandle, accel: String) -> Res<String> {
    let old = desktop::shortcut(&app);
    if let Err(e) = desktop::register_shortcut(&app, &accel) {
        let _ = desktop::register_shortcut(&app, &old);
        return Err(e);
    }
    let mut cfg = vault::read_config(&app);
    cfg["captureShortcut"] = Json::String(accel.clone());
    vault::write_config(&app, &cfg).map_err(err)?;
    Ok(accel)
}

// ---------- connect Claude ----------

fn claude_desktop_config() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var("HOME").ok()?).join("Library/Application Support/Claude/claude_desktop_config.json"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeStatus {
    /// The binary Claude should start (`<it> mcp --vault <folder>`).
    exe: String,
    installed_in_applications: bool,
    desktop_found: bool,
    desktop_connected: bool,
}

#[tauri::command]
fn claude_status() -> ClaudeStatus {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let cfg = claude_desktop_config();
    let text = cfg.as_ref().and_then(|p| std::fs::read_to_string(p).ok());
    let connected = text
        .as_deref()
        .and_then(|t| serde_json::from_str::<Json>(t).ok())
        .is_some_and(|j| j["mcpServers"]["commonplace"].is_object());
    ClaudeStatus {
        installed_in_applications: exe.starts_with("/Applications/"),
        desktop_found: cfg.is_some_and(|p| p.parent().is_some_and(|d| d.exists())),
        desktop_connected: connected,
        exe,
    }
}

/// Add (or update) the "commonplace" server in Claude Desktop's config, keeping
/// everything else in that file. A backup is written next to it first.
#[tauri::command]
fn claude_desktop_connect(state: State<AppState>) -> Res<String> {
    let v = state.vault()?;
    let path = claude_desktop_config().ok_or("Couldn't find your home folder")?;
    let dir = path.parent().ok_or("bad path")?;
    if !dir.exists() {
        return Err("Claude Desktop doesn't seem to be installed (no ~/Library/Application Support/Claude folder).".into());
    }
    let mut cfg: Json = match std::fs::read_to_string(&path) {
        Ok(t) => {
            std::fs::write(path.with_extension("json.before-commonplace"), &t).map_err(err)?;
            serde_json::from_str(&t).map_err(|e| format!("Claude Desktop's config isn't valid JSON, so I didn't change it: {e}"))?
        }
        Err(_) => serde_json::json!({}),
    };
    let exe = std::env::current_exe().map_err(err)?.to_string_lossy().to_string();
    if !cfg.is_object() {
        return Err("Claude Desktop's config has an unexpected shape; not changed.".into());
    }
    if !cfg["mcpServers"].is_object() {
        cfg["mcpServers"] = serde_json::json!({});
    }
    cfg["mcpServers"]["commonplace"] = serde_json::json!({ "command": exe, "args": ["mcp", "--vault", v.root.to_string_lossy()] });
    std::fs::write(&path, serde_json::to_string_pretty(&cfg).map_err(err)?).map_err(err)?;
    Ok(path.to_string_lossy().to_string())
}

// ---------- backup & launch at login ----------

/// Zip the vault (without the index) to `dest`.
#[tauri::command]
async fn vault_backup(state: State<'_, AppState>, dest: String) -> Res<backup::BackupInfo> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || backup::backup(&v, std::path::Path::new(&dest)))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
fn autostart_get(app: AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn autostart_set(app: AppHandle, on: bool) -> Res<bool> {
    use tauri_plugin_autostart::ManagerExt;
    let al = app.autolaunch();
    if on { al.enable() } else { al.disable() }.map_err(err)?;
    Ok(al.is_enabled().unwrap_or(false))
}

// ---------- home layout & system ----------

#[tauri::command]
fn layout_get(state: State<AppState>, name: String) -> Res<Json> {
    let v = state.vault()?;
    Ok(v.read_json(&format!("layouts/{}.json", markdown::slug(&name))).unwrap_or_else(seed::default_layout))
}

#[tauri::command]
fn layout_save(state: State<AppState>, name: String, layout: Json) -> Res<()> {
    state.vault()?.write_json(&format!("layouts/{}.json", markdown::slug(&name)), &layout).map_err(err)
}

#[tauri::command]
fn layout_reset(state: State<AppState>, name: String) -> Res<Json> {
    let layout = seed::default_layout();
    state.vault()?.write_json(&format!("layouts/{}.json", markdown::slug(&name)), &layout).map_err(err)?;
    Ok(layout)
}

#[tauri::command]
fn icon_packs(state: State<AppState>) -> Res<Vec<icons::Pack>> {
    Ok(icons::list(&state.vault()?.root))
}

#[tauri::command]
fn icon_pack_import(state: State<AppState>, folder: String, name: String) -> Res<icons::Pack> {
    icons::import(&state.vault()?.root, std::path::Path::new(&folder), &name).map_err(err)
}

#[tauri::command]
fn icon_pack_remove(state: State<AppState>, name: String) -> Res<()> {
    icons::remove(&state.vault()?.root, &name).map_err(err)
}

#[tauri::command]
fn open_target(target: String) -> Res<()> {
    system::open_target(&target).map_err(err)
}

#[tauri::command]
fn reveal(state: State<AppState>, path: String) -> Res<()> {
    let p = if path.starts_with('/') { path } else { state.vault()?.abs(&path).to_string_lossy().to_string() };
    system::reveal(&p).map_err(err)
}

#[tauri::command]
fn list_apps() -> Vec<system::AppEntry> {
    system::list_apps()
}

#[tauri::command]
async fn app_icon(state: State<'_, AppState>, path: String) -> Res<Option<String>> {
    let cache = state.vault()?.root.join(vault::META).join("cache");
    Ok(system::app_icon(&path, &cache))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// The app's bundle identifier (also in tauri.conf.json).
pub const APP_ID: &str = "io.github.yhe10u.commonplace";

pub fn run() {
    // settings and saved preferences from before the rename, copied before the window opens
    migrate::app_data(APP_ID);
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // launched at login with --hidden: start quietly in the menu bar
        .plugin(tauri_plugin_autostart::Builder::new().args(["--hidden"]).build())
        .manage(AppState::default())
        .setup(|app| {
            if let Ok(exe) = std::env::current_exe() {
                migrate::claude_desktop(&exe.to_string_lossy());
            }
            {
                // a login item made by an earlier version points at the old program name: refresh it
                use tauri_plugin_autostart::ManagerExt;
                let al = app.autolaunch();
                if al.is_enabled().unwrap_or(false) {
                    let _ = al.enable();
                }
            }
            let handle = app.handle().clone();
            google_background(handle.clone());
            if let Err(e) = desktop::tray(&handle) {
                eprintln!("menu bar icon unavailable: {e}");
            }
            if let Err(e) = desktop::register_shortcut(&handle, &desktop::shortcut(&handle)) {
                eprintln!("quick capture shortcut unavailable: {e}");
            }
            // the main window is created hidden; show it unless launched at login
            if !std::env::args().any(|a| a == "--hidden") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                }
            }
            Ok(())
        })
        .on_window_event(|w, ev| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                // closing the window with a vault open closes the vault and shows the
                // start screen (recent vaults); the page saves anything unsaved first
                let has_vault = w.app_handle().state::<AppState>().vault.read().unwrap().is_some();
                if w.label() == "main" && has_vault {
                    api.prevent_close();
                    let _ = w.emit("close-vault", ());
                    return;
                }
                // closing the start screen keeps Commonplace in the menu bar (unless turned off)
                if w.label() == "main" && desktop::keep_running(w.app_handle()) {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_init,
            vault_open,
            vault_recents,
            vault_forget,
            vault_close,
            vault_rebuild_index,
            config_set,
            journal_get,
            journal_save,
            journal_delete,
            journal_list,
            journal_range,
            journal_stats,
            journal_on_this_day,
            journal_templates,
            journal_apply_template,
            journal_template_get,
            journal_find,
            ideas_status,
            ideas_start,
            ideas_related,
            ideas_search,
            journal_tags,
            note_template,
            notes_find,
            notes_tags,
            journal_template_save,
            journal_template_delete,
            journal_template_default,
            search,
            backlinks,
            resolve_link,
            link_targets,
            habits_list,
            habit_get,
            habit_save,
            habit_delete,
            habits_reorder,
            checkins_range,
            checkin_set,
            habits_summary,
            habits_heatmap,
            habits_done_on,
            layout_get,
            layout_save,
            layout_reset,
            icon_packs,
            icon_pack_import,
            icon_pack_remove,
            open_target,
            reveal,
            list_apps,
            app_icon,
            notes_list,
            note_get,
            note_create,
            note_folders,
            note_folder_create,
            record_folders,
            record_folder_create,
            record_folder_rename,
            record_folder_move,
            record_folder_delete,
            record_move,
            note_folder_rename,
            note_folder_delete,
            note_move,
            note_save,
            lock_status,
            lock_setup,
            lock_unlock,
            lock_unlock_recovery,
            lock_lock,
            lock_change_password,
            note_lock,
            note_remove_lock,
            note_lock_solo,
            login_create,
            logins_import,
            clipboard_copy_secret,
            set_content_protected,
            lock_bio_enable,
            lock_bio_disable,
            lock_unlock_bio,
            note_bio_enable,
            note_bio_disable,
            note_unlock_solo_bio,
            note_unlock_solo,
            note_unlock_solo_recovery,
            note_change_solo_password,
            note_delete,
            note_unlinked,
            note_link_mention,
            note_graph,
            note_continue,
            graph_all,
            page_part,
            note_related,
            note_sequence,
            notes_counts,
            note_random,
            modules_list,
            module_save,
            module_delete,
            module_rename_option,
            module_templates,
            records_list,
            record_get,
            record_create,
            record_save,
            record_delete,
            calendar_events,
            calendar_layers,
            calendar_config,
            calendar_config_save,
            calendar_rename,
            tasks_list,
            tasks_save,
            calendar_sync,
            google_status,
            google_connect,
            google_calendars,
            google_link,
            google_disconnect,
            google_sync,
            event_get,
            event_save,
            event_skip,
            event_delete,
            lookup_search,
            lookup_search_all,
            cover_download,
            journal_append,
            capture_close,
            capture_open,
            capture_shortcut_get,
            capture_shortcut_set,
            claude_status,
            claude_desktop_connect,
            vault_backup,
            autostart_get,
            autostart_set,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Commonplace")
        .run(|app, event| {
            // clicking the Dock icon brings the hidden main window back
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                desktop::show_main(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

// ---------- idea engine (related entries by meaning) ----------

fn models_dir(app: &AppHandle) -> PathBuf {
    use tauri::Manager;
    app.path().app_data_dir().map(|d| d.join("models")).unwrap_or_else(|_| std::env::temp_dir().join("commonplace-models"))
}

#[tauri::command]
fn ideas_status(state: State<AppState>) -> Res<Json> {
    let v = state.vault()?;
    let s = ideas::status();
    Ok(serde_json::json!({ "enabled": ideas::enabled(&v), "state": s.state, "done": s.done, "total": s.total, "error": s.error }))
}

#[tauri::command]
fn ideas_start(app: AppHandle, state: State<AppState>) -> Res<()> {
    ideas::start(state.vault()?, models_dir(&app));
    Ok(())
}

#[tauri::command]
async fn ideas_related(
    state: State<'_, AppState>,
    date: Option<String>,
    path: Option<String>,
    body: String,
    only: Option<String>,
) -> Res<Vec<ideas::Related>> {
    let v = state.vault()?;
    ideas::refresh_in_background(v.clone());
    // a journal day is asked for by its date, a note by its path
    let path = match (path, date) {
        (Some(p), _) => p,
        (None, Some(d)) => journal::path_for(journal::parse_date(&d).map_err(err)?),
        (None, None) => String::new(),
    };
    tauri::async_runtime::spawn_blocking(move || ideas::related(&v, &path, &body, only.as_deref(), 6)).await.map_err(err)?.map_err(err)
}

#[tauri::command]
async fn ideas_search(state: State<'_, AppState>, query: String, only: Option<String>) -> Res<Vec<ideas::Related>> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || ideas::search(&v, &query, only.as_deref(), 40)).await.map_err(err)?.map_err(err)
}

/// `commonplace mcp`: the Claude (MCP) server on stdin/stdout. See mcp.rs.
pub fn run_mcp() {
    mcp::serve()
}

/// Create the long-running demo vault at `path` (`cargo run --example demo_vault`).
pub fn create_demo_vault(path: &std::path::Path, today: chrono::NaiveDate) -> anyhow::Result<()> {
    let v = Vault::open(path)?;
    demo::create(&v, today)
}

/// Create a vault with sample data at `path` (used by `cargo run --example sample_vault`).
pub fn create_sample_vault(path: &std::path::Path, today: chrono::NaiveDate) -> anyhow::Result<()> {
    let v = Vault::open(path)?;
    seed::ensure_defaults(&v)?;
    seed::sample_data(&v, today)
}
