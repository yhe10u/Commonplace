//! Connecting Commonplace to Claude Desktop.
use super::{err, AppState, Res};
use serde::Serialize;
use serde_json::Value as Json;
use std::path::PathBuf;
use tauri::{State};

fn claude_desktop_config() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var("HOME").ok()?).join("Library/Application Support/Claude/claude_desktop_config.json"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeStatus {
    /// The binary Claude should start (`<it> mcp --vault <folder>`).
    exe: String,
    installed_in_applications: bool,
    desktop_found: bool,
    desktop_connected: bool,
}

#[tauri::command]
pub fn claude_status() -> ClaudeStatus {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let cfg = claude_desktop_config();
    let text = cfg.as_ref().and_then(|p| std::fs::read_to_string(p).ok());
    let connected = text
        .as_deref()
        .and_then(|t| serde_json::from_str::<Json>(t).ok())
        .is_some_and(|j| j["mcpServers"]["commonplace"].is_object());
    ClaudeStatus {
        installed_in_applications: exe.starts_with("/Applications/"),
        desktop_found: cfg.is_some_and(|p| p.parent().is_some_and(|d| d.exists())),
        desktop_connected: connected,
        exe,
    }
}

/// Add (or update) the "commonplace" server in Claude Desktop's config, keeping
/// everything else in that file. A backup is written next to it first.
#[tauri::command]
pub fn claude_desktop_connect(state: State<AppState>) -> Res<String> {
    let v = state.vault()?;
    let path = claude_desktop_config().ok_or("Couldn't find your home folder")?;
    let dir = path.parent().ok_or("bad path")?;
    if !dir.exists() {
        return Err("Claude Desktop doesn't seem to be installed (no ~/Library/Application Support/Claude folder).".into());
    }
    let mut cfg: Json = match std::fs::read_to_string(&path) {
        Ok(t) => {
            std::fs::write(path.with_extension("json.before-commonplace"), &t).map_err(err)?;
            serde_json::from_str(&t).map_err(|e| format!("Claude Desktop's config isn't valid JSON, so I didn't change it: {e}"))?
        }
        Err(_) => serde_json::json!({}),
    };
    let exe = std::env::current_exe().map_err(err)?.to_string_lossy().to_string();
    if !cfg.is_object() {
        return Err("Claude Desktop's config has an unexpected shape; not changed.".into());
    }
    if !cfg["mcpServers"].is_object() {
        cfg["mcpServers"] = serde_json::json!({});
    }
    cfg["mcpServers"]["commonplace"] = serde_json::json!({ "command": exe, "args": ["mcp", "--vault", v.root.to_string_lossy()] });
    std::fs::write(&path, serde_json::to_string_pretty(&cfg).map_err(err)?).map_err(err)?;
    Ok(path.to_string_lossy().to_string())
}
