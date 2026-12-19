//! Desktop integration: a system-wide quick-capture shortcut, a small floating
//! capture window, a menu-bar (tray) icon, and staying alive in the menu bar
//! when the main window is closed (so the shortcut keeps working).

use crate::vault;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+Space";
const CAPTURE: &str = "capture";

/// True when the capture box was opened from another app; closing it then
/// hands focus back to that app instead of raising Commonplace.
static FROM_OTHER_APP: AtomicBool = AtomicBool::new(false);

pub fn shortcut(app: &AppHandle) -> String {
    vault::read_config(app).get("captureShortcut").and_then(|s| s.as_str()).unwrap_or(DEFAULT_SHORTCUT).to_string()
}

pub fn keep_running(app: &AppHandle) -> bool {
    vault::read_config(app).get("keepRunning").and_then(|b| b.as_bool()).unwrap_or(true)
}

/// (Re)register the capture shortcut. An empty string turns it off.
pub fn register_shortcut(app: &AppHandle, accel: &str) -> Result<(), String> {
    let gs = app.global_shortcut();
    gs.unregister_all().map_err(|e| e.to_string())?;
    if accel.trim().is_empty() {
        return Ok(());
    }
    gs.on_shortcut(accel, |app, _s, ev| {
        if ev.state() == ShortcutState::Pressed {
            open_capture(app);
        }
    })
    .map_err(|e| format!("Couldn't use {accel}: {e}. It may be taken by another app."))
}

pub fn open_capture(app: &AppHandle) {
    let main_focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    let capture_focused = app.get_webview_window(CAPTURE).and_then(|w| w.is_focused().ok()).unwrap_or(false);
    if capture_focused {
        return;
    }
    FROM_OTHER_APP.store(!main_focused, Ordering::SeqCst);
    let win = match app.get_webview_window(CAPTURE) {
        Some(w) => w,
        None => {
            let b = WebviewWindowBuilder::new(app, CAPTURE, WebviewUrl::App("index.html".into()))
                .title("Quick capture")
                .inner_size(560.0, 300.0)
                .resizable(false)
                .minimizable(false)
                .maximizable(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible(false)
                .center();
            #[cfg(target_os = "macos")]
            let b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
            match b.build() {
                Ok(w) => w,
                Err(_) => return,
            }
        }
    };
    let _ = win.center();
    let _ = win.show();
    let _ = win.set_focus();
    let _ = app.emit_to(CAPTURE, "capture-open", ());
}

/// Hide the capture box; give focus back to the app the user came from.
pub fn close_capture(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(CAPTURE) {
        let _ = w.hide();
    }
    #[cfg(target_os = "macos")]
    if FROM_OTHER_APP.swap(false, Ordering::SeqCst) {
        let _ = app.hide();
    }
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Menu-bar icon: quick capture, today's journal, open, quit.
pub fn tray(app: &AppHandle) -> tauri::Result<()> {
    let capture = MenuItem::with_id(app, "capture", "Quick capture…", true, None::<&str>)?;
    let journal = MenuItem::with_id(app, "journal", "Today's journal", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Commonplace", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Commonplace", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&capture, &journal, &open, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut b = TrayIconBuilder::with_id("commonplace").tooltip("Commonplace").menu(&menu).show_menu_on_left_click(true);
    // the Commonplace mark as a template image, so macOS tints it to match the menu bar
    match tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png")) {
        Ok(icon) => b = b.icon(icon).icon_as_template(true),
        Err(_) => if let Some(icon) = app.default_window_icon() { b = b.icon(icon.clone()); },
    }
    b.on_menu_event(|app, e| match e.id.as_ref() {
        "capture" => open_capture(app),
        "journal" => {
            show_main(app);
            let _ = app.emit_to("main", "navigate", serde_json::json!({ "view": "journal" }));
        }
        "open" => show_main(app),
        "quit" => app.exit(0),
        _ => {}
    })
    .build(app)?;
    Ok(())
}
