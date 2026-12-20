//! Calendar events, calendars, subscriptions and the to-do list.
use super::{err, AppState, Res};
use crate::{calendar, tasks};
use serde_json::Value as Json;
use tauri::{State};
use super::google::google_soon;

#[tauri::command]
pub fn calendar_events(state: State<AppState>, from: String, to: String) -> Res<Vec<calendar::Event>> {
    calendar::events(&*state.vault()?, &from, &to).map_err(err)
}

#[tauri::command]
pub fn calendar_layers(state: State<AppState>) -> Res<Json> {
    calendar::layers(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub fn calendar_config(state: State<AppState>) -> Res<calendar::Config> {
    Ok(calendar::config(&*state.vault()?))
}

#[tauri::command]
pub fn calendar_config_save(state: State<AppState>, config: calendar::Config) -> Res<calendar::Config> {
    calendar::save_config(&*state.vault()?, &config).map_err(err)
}

#[tauri::command]
pub fn tasks_list(state: State<AppState>) -> Res<Vec<tasks::Task>> {
    Ok(tasks::list(&*state.vault()?))
}

#[tauri::command]
pub fn tasks_save(state: State<AppState>, tasks: Vec<tasks::Task>) -> Res<Vec<tasks::Task>> {
    tasks::save(&*state.vault()?, &tasks).map_err(err)
}

#[tauri::command]
pub fn calendar_rename(state: State<AppState>, old: String, new: String) -> Res<calendar::Config> {
    calendar::rename_calendar(&*state.vault()?, &old, &new).map(|(c, _)| c).map_err(err)
}

/// Downloads subscriptions on a background thread so the window stays responsive.
#[tauri::command]
pub async fn calendar_sync(state: State<'_, AppState>, id: Option<String>) -> Res<Vec<calendar::SyncResult>> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || calendar::sync(&v, id.as_deref()))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
pub fn event_get(state: State<AppState>, path: String) -> Res<calendar::Event> {
    calendar::get(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub fn event_save(state: State<AppState>, event: calendar::Event) -> Res<calendar::Event> {
    let r = calendar::save(&*state.vault()?, &event).map_err(err);
    google_soon();
    r
}

#[tauri::command]
pub fn event_skip(state: State<AppState>, path: String, date: String) -> Res<()> {
    let r = calendar::skip_occurrence(&*state.vault()?, &path, &date).map_err(err);
    google_soon();
    r
}

#[tauri::command]
pub fn event_delete(state: State<AppState>, path: String) -> Res<()> {
    let r = calendar::delete(&*state.vault()?, &path).map_err(err);
    google_soon();
    r
}
