//! The idea engine: related entries by meaning.
use super::{err, AppState, Res};
use crate::{ideas, journal};
use serde_json::Value as Json;
use std::path::PathBuf;
use tauri::{AppHandle, State};

pub(super) fn models_dir(app: &AppHandle) -> PathBuf {
    use tauri::Manager;
    app.path().app_data_dir().map(|d| d.join("models")).unwrap_or_else(|_| std::env::temp_dir().join("commonplace-models"))
}

#[tauri::command]
pub fn ideas_status(state: State<AppState>) -> Res<Json> {
    let v = state.vault()?;
    let s = ideas::status();
    Ok(serde_json::json!({ "enabled": ideas::enabled(&v), "state": s.state, "done": s.done, "total": s.total, "error": s.error }))
}

#[tauri::command]
pub fn ideas_start(app: AppHandle, state: State<AppState>) -> Res<()> {
    ideas::start(state.vault()?, models_dir(&app));
    Ok(())
}

#[tauri::command]
pub async fn ideas_related(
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
pub async fn ideas_search(state: State<'_, AppState>, query: String, only: Option<String>) -> Res<Vec<ideas::Related>> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || ideas::search(&v, &query, only.as_deref(), 40)).await.map_err(err)?.map_err(err)
}
