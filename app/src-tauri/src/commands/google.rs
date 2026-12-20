//! Google Calendar: sign-in, linking, and the background sync.
use super::{err, AppState, Res};
use crate::{google, vault};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

/// Unix time a sync was asked for (0 = none pending).
static GOOGLE_SOON: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// Sync with Google a few seconds from now (edits in quick succession share one sync).
pub(super) fn google_soon() {
    GOOGLE_SOON.store(chrono::Local::now().timestamp(), std::sync::atomic::Ordering::Relaxed);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleStatus {
    settings: google::Settings,
    connected: bool,
}

#[tauri::command]
pub fn google_status(state: State<AppState>) -> Res<GoogleStatus> {
    let v = state.vault()?;
    Ok(GoogleStatus { settings: google::settings(&v), connected: google::connected(&v) })
}

#[tauri::command]
pub async fn google_connect(app: AppHandle, state: State<'_, AppState>, client_id: String, client_secret: String) -> Res<google::Settings> {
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
pub async fn google_calendars(state: State<'_, AppState>) -> Res<Vec<google::GoogleCal>> {
    let v = state.vault()?;
    tauri::async_runtime::spawn_blocking(move || google::available(&v)).await.map_err(err)?.map_err(err)
}

#[tauri::command]
pub fn google_link(state: State<AppState>, calendars: Vec<google::LinkedCal>) -> Res<google::Settings> {
    let r = google::save_links(&*state.vault()?, calendars).map_err(err);
    google_soon();
    r
}

#[tauri::command]
pub fn google_disconnect(state: State<AppState>) -> Res<google::Settings> {
    google::disconnect(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub async fn google_sync(app: AppHandle, state: State<'_, AppState>) -> Res<google::Report> {
    let v = state.vault()?;
    let r = tauri::async_runtime::spawn_blocking(move || google::sync(&v)).await.map_err(err)?.map_err(err)?;
    if !r.paths.is_empty() {
        let _ = app.emit("vault-changed", vault::ChangeEvent { paths: r.paths.clone(), modules: vec![] });
    }
    Ok(r)
}

/// Background sync: every 10 minutes, and a few seconds after an event changes.
pub fn google_background(app: AppHandle) {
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
