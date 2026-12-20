//! Searching public catalogues and saving cover images.
use super::{err, AppState, Res};
use crate::{lookup, vault};
use tauri::{AppHandle, State};

/// Search a public catalogue (books, anime, movies, shows). Runs off the UI thread.
#[tauri::command]
pub async fn lookup_search(app: AppHandle, provider: String, query: String) -> Res<Vec<lookup::Item>> {
    let key = vault::read_config(&app).get("tmdbKey").and_then(|k| k.as_str()).map(String::from);
    tauri::async_runtime::spawn_blocking(move || lookup::search(&provider, &query, key.as_deref()))
        .await
        .map_err(err)?
        .map_err(err)
}

/// "Log media": search every catalogue at once.
#[tauri::command]
pub async fn lookup_search_all(app: AppHandle, query: String) -> Res<Vec<lookup::Item>> {
    let key = vault::read_config(&app).get("tmdbKey").and_then(|k| k.as_str()).map(String::from);
    tauri::async_runtime::spawn_blocking(move || lookup::search_all(&query, key.as_deref(), 6))
        .await
        .map_err(err)?
        .map_err(err)
}

/// Save a cover image into the vault; returns its vault path.
#[tauri::command]
pub async fn cover_download(state: State<'_, AppState>, url: String, title: String) -> Res<String> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || lookup::download_cover(&v, &url, &title))
        .await
        .map_err(err)?
        .map_err(err)
}
