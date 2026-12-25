//! Home layouts, icon packs and talks to macOS (open, reveal, app icons).
use super::{err, AppState, Res};
use crate::{icons, markdown, seed, system, vault};
use serde_json::Value as Json;
use tauri::{State};

#[tauri::command]
pub fn layout_get(state: State<AppState>, name: String) -> Res<Json> {
    let v = state.vault()?;
    Ok(v.read_json(&format!("layouts/{}.json", markdown::slug(&name))).unwrap_or_else(seed::default_layout))
}

#[tauri::command]
pub fn layout_save(state: State<AppState>, name: String, layout: Json) -> Res<()> {
    state.vault()?.write_json(&format!("layouts/{}.json", markdown::slug(&name)), &layout).map_err(err)
}

#[tauri::command]
pub fn layout_reset(state: State<AppState>, name: String) -> Res<Json> {
    let layout = seed::default_layout();
    state.vault()?.write_json(&format!("layouts/{}.json", markdown::slug(&name)), &layout).map_err(err)?;
    Ok(layout)
}

#[tauri::command]
pub fn icon_packs(state: State<AppState>) -> Res<Vec<icons::Pack>> {
    Ok(icons::list(&state.vault()?.root))
}

#[tauri::command]
pub fn icon_pack_import(state: State<AppState>, folder: String, name: String) -> Res<icons::Pack> {
    icons::import(&state.vault()?.root, std::path::Path::new(&folder), &name).map_err(err)
}

#[tauri::command]
pub fn icon_pack_remove(state: State<AppState>, name: String) -> Res<()> {
    icons::remove(&state.vault()?.root, &name).map_err(err)
}

/// Close this window's ways out for custom widgets that their own policy can't (see widget_net.rs).
#[tauri::command]
pub async fn widget_network_block(window: tauri::WebviewWindow) -> Res<()> {
    tauri::async_runtime::spawn_blocking(move || crate::widget_net::block(&window)).await.map_err(err)?
}

#[tauri::command]
pub fn open_target(target: String) -> Res<()> {
    system::open_target(&target).map_err(err)
}

#[tauri::command]
pub fn reveal(state: State<AppState>, path: String) -> Res<()> {
    let p = if path.starts_with('/') { path } else { state.vault()?.abs(&path).to_string_lossy().to_string() };
    system::reveal(&p).map_err(err)
}

#[tauri::command]
pub fn list_apps() -> Vec<system::AppEntry> {
    system::list_apps()
}

#[tauri::command]
pub async fn app_icon(state: State<'_, AppState>, path: String) -> Res<Option<String>> {
    let cache = state.vault()?.root.join(vault::META).join("cache");
    Ok(system::app_icon(&path, &cache))
}
