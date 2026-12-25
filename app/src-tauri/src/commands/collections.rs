//! Collections (modules): their definitions, records and record folders.
use super::{err, AppState, Res};
use crate::{modules, seed};
use serde_json::Value as Json;
use tauri::{State};

#[tauri::command]
pub fn modules_list(state: State<AppState>) -> Res<Vec<modules::Module>> {
    modules::list(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub fn module_save(state: State<AppState>, module: modules::Module) -> Res<modules::Module> {
    modules::save(&*state.vault()?, &module).map_err(err)
}

#[tauri::command]
pub fn module_delete(state: State<AppState>, id: String) -> Res<()> {
    modules::delete(&*state.vault()?, &id).map_err(err)
}

#[tauri::command]
pub fn module_rename_option(state: State<AppState>, id: String, field: String, old: String, new: String) -> Res<usize> {
    modules::rename_option(&*state.vault()?, &id, &field, &old, &new).map_err(err)
}

#[tauri::command]
pub fn module_templates() -> Vec<modules::Module> {
    seed::collection_templates()
}

#[tauri::command]
pub fn records_list(state: State<AppState>, module: String) -> Res<Vec<modules::Record>> {
    modules::records(&*state.vault()?, &module).map_err(err)
}

#[tauri::command]
pub fn record_get(state: State<AppState>, path: String) -> Res<modules::Record> {
    modules::record_get(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub fn record_create(state: State<AppState>, module: String, title: String, values: Option<serde_json::Map<String, Json>>, folder: Option<String>) -> Res<modules::Record> {
    modules::record_create_in(&*state.vault()?, &module, &title, &values.unwrap_or_default(), &folder.unwrap_or_default()).map_err(err)
}

#[tauri::command]
pub fn record_folders(state: State<AppState>, module: String) -> Res<Vec<String>> {
    modules::record_folders(&*state.vault()?, &module).map_err(err)
}

#[tauri::command]
pub fn record_folder_create(state: State<AppState>, module: String, folder: String) -> Res<String> {
    modules::record_folder_create(&*state.vault()?, &module, &folder).map_err(err)
}

#[tauri::command]
pub fn record_folder_rename(state: State<AppState>, module: String, folder: String, name: String) -> Res<String> {
    modules::record_folder_rename(&*state.vault()?, &module, &folder, &name).map_err(err)
}

#[tauri::command]
pub fn record_folder_move(state: State<AppState>, module: String, folder: String, into: String) -> Res<String> {
    modules::record_folder_move(&*state.vault()?, &module, &folder, &into).map_err(err)
}

#[tauri::command]
pub fn record_folder_delete(state: State<AppState>, module: String, folder: String) -> Res<()> {
    modules::record_folder_delete(&*state.vault()?, &module, &folder).map_err(err)
}

#[tauri::command]
pub fn record_move(state: State<AppState>, path: String, folder: String) -> Res<modules::Record> {
    modules::record_move(&*state.vault()?, &path, &folder).map_err(err)
}

/// Before an edit that couldn't be saved is tried again: whatever is on disk by now is kept in history.
#[tauri::command]
pub fn record_keep_version(state: State<AppState>, path: String) -> Res<()> {
    let v = state.vault()?;
    v.inside(&path).map_err(err)?;
    v.mark_unseen(&path);
    Ok(())
}

#[tauri::command]
pub fn record_save(state: State<AppState>, record: modules::Record) -> Res<modules::Record> {
    modules::record_save(&*state.vault()?, &record).map_err(err)
}

#[tauri::command]
pub fn record_delete(state: State<AppState>, path: String) -> Res<()> {
    modules::record_delete(&*state.vault()?, &path).map_err(err)
}
