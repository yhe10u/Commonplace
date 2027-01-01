//! Locked notes, solo passwords, Touch ID, logins and the screen-capture guard.
use super::{err, AppState, Res};
use crate::{lock, logins, notes, seal, system};
use serde::Serialize;
use tauri::{State};

#[tauri::command]
pub fn lock_status(state: State<AppState>) -> Res<lock::Status> {
    Ok(lock::status(&*state.vault()?))
}

/// Set up the global password. Returns the 24-word recovery key: show it once.
#[tauri::command]
pub fn lock_setup(state: State<AppState>, password: String) -> Res<String> {
    lock::setup(&*state.vault()?, &password, seal::Kdf::STRONG).map_err(err)
}

#[tauri::command]
pub fn lock_unlock(state: State<AppState>, password: String) -> Res<()> {
    lock::unlock(&*state.vault()?, &password).map_err(err)
}

#[tauri::command]
pub fn lock_unlock_recovery(state: State<AppState>, phrase: String) -> Res<()> {
    lock::unlock_with_recovery(&*state.vault()?, &phrase).map_err(err)
}

#[tauri::command]
pub fn lock_lock() {
    lock::lock();
}

/// `old` is None right after opening with the recovery key.
#[tauri::command]
pub fn lock_change_password(state: State<AppState>, old: Option<String>, new: String) -> Res<()> {
    lock::change_password(&*state.vault()?, old.as_deref(), &new, seal::Kdf::STRONG).map_err(err)
}

#[tauri::command]
pub fn note_lock(state: State<AppState>, path: String, hide_title: bool) -> Res<notes::Note> {
    let v = state.vault()?;
    let path = lock::lock_note(&v, &path, hide_title).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

#[tauri::command]
pub fn note_remove_lock(state: State<AppState>, path: String) -> Res<notes::Note> {
    let v = state.vault()?;
    let path = lock::remove_lock(&v, &path).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

// Touch ID. These wait for the fingerprint, so they run off the main thread.
#[tauri::command]
pub async fn lock_bio_enable(state: State<'_, AppState>) -> Res<()> {
    lock::enable_bio(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub async fn lock_bio_disable(state: State<'_, AppState>) -> Res<()> {
    lock::disable_bio(&*state.vault()?);
    Ok(())
}

#[tauri::command]
pub async fn lock_unlock_bio(state: State<'_, AppState>) -> Res<()> {
    lock::unlock_bio(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub async fn note_bio_enable(state: State<'_, AppState>, path: String) -> Res<()> {
    lock::enable_solo_bio(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub async fn note_bio_disable(state: State<'_, AppState>, path: String) -> Res<()> {
    lock::disable_solo_bio(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub async fn note_unlock_solo_bio(state: State<'_, AppState>, path: String) -> Res<notes::Note> {
    let v = state.vault()?;
    lock::unlock_solo_bio(&v, &path).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

#[tauri::command]
pub fn login_create(state: State<AppState>, title: String, fields: logins::LoginFields, notes: String, hide_title: bool) -> Res<notes::Note> {
    logins::create(&*state.vault()?, &title, &fields, &notes, hide_title).map_err(err)
}

#[tauri::command]
pub fn logins_import(state: State<AppState>, path: String, hide_title: bool) -> Res<logins::ImportResult> {
    logins::import_csv(&*state.vault()?, &path, hide_title).map_err(err)
}

/// Keep the window out of screenshots and screen recordings (macOS: sharing type none).
#[tauri::command]
pub fn set_content_protected(window: tauri::WebviewWindow, on: bool) -> Res<()> {
    window.set_content_protected(on).map_err(err)
}

/// Copy a password or code; the clipboard is cleared after `seconds` unless something else was copied.
#[tauri::command]
pub fn clipboard_copy_secret(text: String, seconds: u64) -> Res<()> {
    system::copy_secret(&text, seconds.clamp(5, 300)).map_err(err)
}

#[derive(Serialize)]
pub struct SoloLocked {
    note: notes::Note,
    /// The note's own recovery key, if one was asked for. Show it once.
    phrase: Option<String>,
}

#[tauri::command]
pub fn note_lock_solo(state: State<AppState>, path: String, password: String, recovery: bool, hide_title: bool) -> Res<SoloLocked> {
    let v = state.vault()?;
    let (path, phrase) = lock::lock_note_solo(&v, &path, &password, recovery, hide_title, seal::Kdf::STRONG).map_err(err)?;
    Ok(SoloLocked { note: notes::get(&v, &path).map_err(err)?, phrase })
}

#[tauri::command]
pub fn note_unlock_solo(state: State<AppState>, path: String, password: String) -> Res<notes::Note> {
    let v = state.vault()?;
    lock::unlock_solo(&v, &path, &password).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

#[tauri::command]
pub fn note_unlock_solo_recovery(state: State<AppState>, path: String, phrase: String) -> Res<notes::Note> {
    let v = state.vault()?;
    lock::unlock_solo_recovery(&v, &path, &phrase).map_err(err)?;
    notes::get(&v, &path).map_err(err)
}

#[tauri::command]
pub fn private_seal(state: State<AppState>, text: String) -> Res<String> {
    lock::seal_block(&*state.vault()?, &text).map_err(err)
}

#[tauri::command]
pub fn private_open(state: State<AppState>, sealed: String) -> Res<String> {
    lock::open_block(&*state.vault()?, &sealed).map_err(err)
}

#[tauri::command]
pub fn note_change_solo_password(state: State<AppState>, path: String, old: Option<String>, new: String) -> Res<()> {
    lock::change_solo_password(&*state.vault()?, &path, old.as_deref(), &new, seal::Kdf::STRONG).map_err(err)
}
