//! Quick capture: its window and the global shortcut.
use super::{err, Res};
use crate::{desktop, vault};
use serde_json::Value as Json;
use tauri::{AppHandle};

#[tauri::command]
pub fn capture_close(app: AppHandle) {
    desktop::close_capture(&app);
}

#[tauri::command]
pub fn capture_open(app: AppHandle) {
    desktop::open_capture(&app);
}

#[tauri::command]
pub fn capture_shortcut_get(app: AppHandle) -> String {
    desktop::shortcut(&app)
}

/// Change the global capture shortcut ("" turns it off). Saved only if it registers.
#[tauri::command]
pub fn capture_shortcut_set(app: AppHandle, accel: String) -> Res<String> {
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
