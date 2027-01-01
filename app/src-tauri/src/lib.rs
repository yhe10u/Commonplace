#![recursion_limit = "256"]
mod backup;
mod biometric;
mod calendar;
mod demo;
mod desktop;
mod folders;
mod google;
mod habits;
mod icons;
mod lookup;
mod ideas;
mod index;
mod journal;
mod markdown;
mod migrate;
mod mcp;
mod modules;
mod notes;
mod lock;
mod logins;
mod seal;
mod seed;
mod system;
mod tasks;
mod templates;
mod vault;
mod widget_net;
mod commands;

use tauri::{Emitter, Manager};
use vault::Vault;

/// The app's bundle identifier (also in tauri.conf.json).
pub const APP_ID: &str = "io.github.yhe10u.commonplace";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // settings and saved preferences from before the rename, copied before the window opens
    migrate::app_data(APP_ID);
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // launched at login with --hidden: start quietly in the menu bar
        .plugin(tauri_plugin_autostart::Builder::new().args(["--hidden"]).build())
        .manage(commands::AppState::default())
        // Cmd+Q and the menu-bar icon's Quit both arrive here
        .menu(desktop::app_menu)
        .on_menu_event(|app, e| {
            if e.id.as_ref() == desktop::QUIT {
                desktop::request_quit(app);
            }
        })
        .setup(|app| {
            if let Ok(exe) = std::env::current_exe() {
                migrate::claude_desktop(&exe.to_string_lossy());
            }
            {
                // a login item made by an earlier version points at the old program name: refresh it
                use tauri_plugin_autostart::ManagerExt;
                let al = app.autolaunch();
                if al.is_enabled().unwrap_or(false) {
                    let _ = al.enable();
                }
            }
            let handle = app.handle().clone();
            commands::google::google_background(handle.clone());
            if let Err(e) = desktop::tray(&handle) {
                eprintln!("menu bar icon unavailable: {e}");
            }
            if let Err(e) = desktop::register_shortcut(&handle, &desktop::shortcut(&handle)) {
                eprintln!("quick capture shortcut unavailable: {e}");
            }
            // the main window is created hidden; show it unless launched at login
            if !std::env::args().any(|a| a == "--hidden") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                }
            }
            Ok(())
        })
        .on_window_event(|w, ev| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                // closing the window with a vault open closes the vault and shows the
                // start screen (recent vaults); the page saves anything unsaved first
                let has_vault = w.app_handle().state::<commands::AppState>().vault.read().unwrap().is_some();
                if w.label() == "main" && has_vault {
                    api.prevent_close();
                    let _ = w.emit("close-vault", ());
                    return;
                }
                // closing the start screen keeps Commonplace in the menu bar (unless turned off)
                if w.label() == "main" && desktop::keep_running(w.app_handle()) {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app::app_init,
            commands::app::vault_open,
            commands::app::vault_recents,
            commands::app::vault_forget,
            commands::app::vault_close,
            commands::app::vault_rebuild_index,
            commands::app::config_set,
            commands::journal::journal_get,
            commands::journal::journal_save,
            commands::journal::journal_delete,
            commands::journal::journal_list,
            commands::journal::journal_range,
            commands::journal::journal_stats,
            commands::journal::journal_on_this_day,
            commands::journal::journal_templates,
            commands::journal::journal_apply_template,
            commands::journal::journal_template_get,
            commands::journal::journal_find,
            commands::ideas::ideas_status,
            commands::ideas::ideas_start,
            commands::ideas::ideas_related,
            commands::ideas::ideas_search,
            commands::journal::journal_tags,
            commands::notes::note_template,
            commands::notes::notes_find,
            commands::notes::notes_tags,
            commands::journal::journal_template_save,
            commands::journal::journal_template_delete,
            commands::journal::journal_template_default,
            commands::links::search,
            commands::links::backlinks,
            commands::links::resolve_link,
            commands::links::link_targets,
            commands::habits::habits_list,
            commands::habits::habit_get,
            commands::habits::habit_save,
            commands::habits::habit_delete,
            commands::habits::habits_reorder,
            commands::habits::checkins_range,
            commands::habits::checkin_set,
            commands::habits::habits_summary,
            commands::habits::habits_heatmap,
            commands::habits::habits_done_on,
            commands::system::layout_get,
            commands::system::layout_save,
            commands::system::layout_reset,
            commands::system::icon_packs,
            commands::system::icon_pack_import,
            commands::system::icon_pack_remove,
            commands::system::open_target,
            commands::system::widget_network_block,
            commands::system::reveal,
            commands::system::list_apps,
            commands::system::app_icon,
            commands::notes::notes_list,
            commands::notes::note_get,
            commands::notes::note_create,
            commands::notes::note_folders,
            commands::notes::note_folder_create,
            commands::collections::record_folders,
            commands::collections::record_folder_create,
            commands::collections::record_folder_rename,
            commands::collections::record_folder_move,
            commands::collections::record_folder_delete,
            commands::collections::record_move,
            commands::notes::note_folder_rename,
            commands::notes::note_folder_delete,
            commands::notes::note_move,
            commands::notes::note_save,
            commands::locks::lock_status,
            commands::locks::private_seal,
            commands::locks::private_open,
            commands::locks::lock_setup,
            commands::locks::lock_unlock,
            commands::locks::lock_unlock_recovery,
            commands::locks::lock_lock,
            commands::locks::lock_change_password,
            commands::locks::note_lock,
            commands::locks::note_remove_lock,
            commands::locks::note_lock_solo,
            commands::locks::login_create,
            commands::locks::logins_import,
            commands::locks::clipboard_copy_secret,
            commands::locks::set_content_protected,
            commands::locks::lock_bio_enable,
            commands::locks::lock_bio_disable,
            commands::locks::lock_unlock_bio,
            commands::locks::note_bio_enable,
            commands::locks::note_bio_disable,
            commands::locks::note_unlock_solo_bio,
            commands::locks::note_unlock_solo,
            commands::locks::note_unlock_solo_recovery,
            commands::locks::note_change_solo_password,
            commands::notes::note_delete,
            commands::notes::note_unlinked,
            commands::notes::note_link_mention,
            commands::notes::note_graph,
            commands::notes::note_continue,
            commands::notes::graph_all,
            commands::notes::page_part,
            commands::notes::note_related,
            commands::notes::note_sequence,
            commands::notes::notes_counts,
            commands::notes::note_random,
            commands::collections::modules_list,
            commands::collections::module_save,
            commands::collections::module_delete,
            commands::collections::module_rename_option,
            commands::collections::module_templates,
            commands::collections::records_list,
            commands::collections::record_get,
            commands::collections::record_create,
            commands::collections::record_save,
            commands::collections::record_keep_version,
            commands::collections::record_delete,
            commands::calendar::calendar_events,
            commands::calendar::calendar_layers,
            commands::calendar::calendar_config,
            commands::calendar::calendar_config_save,
            commands::calendar::calendar_rename,
            commands::calendar::tasks_list,
            commands::calendar::tasks_save,
            commands::calendar::calendar_sync,
            commands::google::google_status,
            commands::google::google_connect,
            commands::google::google_calendars,
            commands::google::google_link,
            commands::google::google_disconnect,
            commands::google::google_sync,
            commands::calendar::event_get,
            commands::calendar::event_save,
            commands::calendar::event_skip,
            commands::calendar::event_delete,
            commands::lookup::lookup_search,
            commands::lookup::lookup_search_all,
            commands::lookup::cover_download,
            commands::journal::journal_append,
            commands::capture::capture_close,
            commands::capture::capture_open,
            commands::capture::capture_shortcut_get,
            commands::capture::capture_shortcut_set,
            commands::claude::claude_status,
            commands::claude::claude_desktop_connect,
            commands::app::vault_backup,
            commands::app::autostart_get,
            commands::app::autostart_set,
            commands::app::quit_seen,
            commands::app::quit_show,
            commands::app::quit_now,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Commonplace")
        .run(|app, event| {
            // clicking the Dock icon brings the hidden main window back
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                desktop::show_main(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

/// `commonplace mcp`: the Claude (MCP) server on stdin/stdout. See mcp.rs.
pub fn run_mcp() {
    mcp::serve()
}

/// Create the long-running demo vault at `path` (`cargo run --example demo_vault`).
pub fn create_demo_vault(path: &std::path::Path, today: chrono::NaiveDate) -> anyhow::Result<()> {
    let v = Vault::open(path)?;
    demo::create(&v, today)
}

/// Create a vault with sample data at `path` (used by `cargo run --example sample_vault`).
pub fn create_sample_vault(path: &std::path::Path, today: chrono::NaiveDate) -> anyhow::Result<()> {
    let v = Vault::open(path)?;
    seed::ensure_defaults(&v)?;
    seed::sample_data(&v, today)
}
