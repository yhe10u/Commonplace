//! The vault itself: opening, closing and remembering vaults, settings, backup and launch at login.
use super::{err, AppState, Res};
use crate::{backup, ideas, index, lock, modules, seed, vault::{self, Vault, VaultInfo}};
use serde::Serialize;
use serde_json::Value as Json;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, State};
use super::ideas::models_dir;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitInfo {
    config: Json,
    vault: Option<VaultInfo>,
    default_vault_path: String,
    /// Why the remembered vault could not be opened, when it could not.
    vault_error: Option<String>,
}

pub(super) fn open_vault(app: &AppHandle, state: &AppState, path: &PathBuf, sample: bool, remember: bool) -> Res<VaultInfo> {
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
pub struct RecentVault {
    path: String,
    name: String,
    opened: String,
    /// The folder is still there and is a vault.
    exists: bool,
}

#[tauri::command]
pub fn vault_recents(app: AppHandle) -> Vec<RecentVault> {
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
pub fn vault_forget(app: AppHandle, path: String) -> Res<()> {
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
pub fn vault_close(state: State<AppState>) {
    lock::lock();
    *state.vault.write().unwrap() = None;
}

#[tauri::command]
pub fn app_init(app: AppHandle, state: State<AppState>) -> Res<InitInfo> {
    let config = vault::read_config(&app);
    let mut info = state.vault.read().unwrap().as_ref().map(|v| v.info());
    let mut vault_error = None;
    // COMMONPLACE_VAULT=/path opens that vault for this run only (testing, a second vault)
    // without changing which vault the app remembers.
    if info.is_none() {
        if let Ok(p) = std::env::var("COMMONPLACE_VAULT") {
            match open_vault(&app, &state, &PathBuf::from(&p), false, false) {
                Ok(i) => info = Some(i),
                Err(e) => vault_error = Some(format!("Could not open {p}: {e}")),
            }
        }
    }
    if info.is_none() {
        if let Some(p) = config.get("lastVault").and_then(|p| p.as_str()) {
            let p = PathBuf::from(p);
            if crate::vault::is_vault(&p) {
                match open_vault(&app, &state, &p, false, true) {
                    Ok(i) => info = Some(i),
                    // say why, instead of showing the start screen as if the vault were gone
                    Err(e) => vault_error = Some(format!("Could not open “{}”: {e}", p.display())),
                }
            }
        }
    }
    let home = std::env::var("HOME").unwrap_or_default();
    Ok(InitInfo { config: vault::read_config(&app), vault: info, default_vault_path: format!("{home}/Documents/Commonplace Vault"), vault_error })
}

#[tauri::command]
pub fn vault_open(app: AppHandle, state: State<AppState>, path: String, sample: bool, force: Option<bool>) -> Res<VaultInfo> {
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
pub fn vault_rebuild_index(state: State<AppState>) -> Res<index::ScanStats> {
    state.vault()?.rebuild_index().map_err(err)
}

#[tauri::command]
pub fn config_set(app: AppHandle, patch: Json) -> Res<Json> {
    let mut cfg = vault::read_config(&app);
    if let (Some(c), Some(p)) = (cfg.as_object_mut(), patch.as_object()) {
        for (k, v) in p {
            c.insert(k.clone(), v.clone());
        }
    }
    vault::write_config(&app, &cfg).map_err(err)?;
    Ok(cfg)
}

/// Zip the vault (without the index) to `dest`.
#[tauri::command]
pub async fn vault_backup(state: State<'_, AppState>, dest: String) -> Res<backup::BackupInfo> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || backup::backup(&v, std::path::Path::new(&dest)))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
pub fn autostart_get(app: AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
pub fn autostart_set(app: AppHandle, on: bool) -> Res<bool> {
    use tauri_plugin_autostart::ManagerExt;
    let al = app.autolaunch();
    if on { al.enable() } else { al.disable() }.map_err(err)?;
    Ok(al.is_enabled().unwrap_or(false))
}

// ----- quitting (see desktop::request_quit) -----

#[tauri::command]
pub fn quit_seen() {
    crate::desktop::quit_seen();
}

/// Bring the window forward: quitting needs an answer, or is taking a moment.
#[tauri::command]
pub fn quit_show(app: AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    crate::desktop::show_main(&app);
}

#[tauri::command]
pub fn quit_now(app: AppHandle) {
    app.exit(0);
}
