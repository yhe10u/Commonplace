//! Journal entries and their templates.
use super::{err, AppState, Res};
use crate::journal;
use tauri::Emitter;
use tauri::{State};

#[tauri::command]
pub fn journal_get(state: State<AppState>, date: String) -> Res<journal::Entry> {
    journal::get(&*state.vault()?, &date).map_err(err)
}

#[tauri::command]
pub fn journal_save(state: State<AppState>, entry: journal::Entry) -> Res<journal::Entry> {
    journal::save(&*state.vault()?, &entry).map_err(err)
}

#[tauri::command]
pub fn journal_delete(state: State<AppState>, date: String) -> Res<()> {
    journal::delete(&*state.vault()?, &date).map_err(err)
}

#[tauri::command]
pub fn journal_list(state: State<AppState>, limit: i64, before: Option<String>) -> Res<Vec<journal::EntrySummary>> {
    journal::list(&*state.vault()?, limit, before.as_deref()).map_err(err)
}

#[tauri::command]
pub fn journal_range(state: State<AppState>, from: String, to: String) -> Res<Vec<journal::DayPoint>> {
    journal::range(&*state.vault()?, &from, &to).map_err(err)
}

#[tauri::command]
pub fn journal_stats(state: State<AppState>, today: String) -> Res<journal::Stats> {
    journal::stats(&*state.vault()?, &today).map_err(err)
}

#[tauri::command]
pub fn journal_on_this_day(state: State<AppState>, date: String) -> Res<Vec<journal::EntrySummary>> {
    journal::on_this_day(&*state.vault()?, &date).map_err(err)
}

#[tauri::command]
pub fn journal_templates(state: State<AppState>, target: Option<String>) -> Res<Vec<journal::Template>> {
    journal::templates_for(&*state.vault()?, target.as_deref().unwrap_or("journal")).map_err(err)
}

#[tauri::command]
pub fn journal_find(state: State<AppState>, filter: journal::Filter) -> Res<Vec<journal::EntrySummary>> {
    journal::find(&*state.vault()?, &filter).map_err(err)
}

#[tauri::command]
pub fn journal_tags(state: State<AppState>) -> Res<Vec<(String, i64)>> {
    journal::tags(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub fn journal_template_get(state: State<AppState>, name: String) -> Res<journal::TemplateDoc> {
    journal::template_get(&*state.vault()?, &name).map_err(err)
}

#[tauri::command]
pub fn journal_template_save(state: State<AppState>, old: Option<String>, template: journal::TemplateDoc, target: Option<String>) -> Res<String> {
    journal::template_save_for(&*state.vault()?, target.as_deref().unwrap_or("journal"), old.as_deref(), &template).map_err(err)
}

#[tauri::command]
pub fn journal_template_delete(state: State<AppState>, name: String, target: Option<String>) -> Res<()> {
    journal::template_delete_for(&*state.vault()?, target.as_deref().unwrap_or("journal"), &name).map_err(err)
}

#[tauri::command]
pub fn journal_template_default(state: State<AppState>, name: String, target: Option<String>) -> Res<()> {
    journal::set_default_for(&*state.vault()?, target.as_deref().unwrap_or("journal"), &name).map_err(err)
}

#[tauri::command]
pub fn journal_apply_template(state: State<AppState>, name: String, date: String) -> Res<String> {
    journal::apply_template(&*state.vault()?, &name, &date).map_err(err)
}

#[tauri::command]
pub fn journal_append(app: tauri::AppHandle, state: State<AppState>, date: String, text: String) -> Res<journal::Entry> {
    let entry = journal::append(&*state.vault()?, &date, &text).map_err(err)?;
    // the file watcher stays quiet about the app's own writes, so tell the open pages
    let _ = app.emit("vault-changed", crate::vault::ChangeEvent { paths: vec![entry.path.clone()], modules: vec!["journal".into()] });
    Ok(entry)
}
