//! macOS helpers: open links/apps/files, list installed apps, extract app icons.

use anyhow::{bail, Result};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

/// Open a URL, file, folder or `.app` with the default handler (`open`).
pub fn open_target(target: &str) -> Result<()> {
    let t = target.trim();
    if t.is_empty() {
        bail!("Nothing to open");
    }
    let is_url = t.contains("://") || t.starts_with("mailto:") || t.starts_with("tel:");
    let arg = if is_url || t.starts_with('/') || t.starts_with('~') {
        expand_home(t)
    } else {
        format!("https://{t}") // bare domain like "github.com"
    };
    let status = Command::new("open").arg(&arg).status()?;
    if !status.success() {
        bail!("Could not open {arg}");
    }
    Ok(())
}

/// Show a file in Finder.
pub fn reveal(path: &str) -> Result<()> {
    Command::new("open").arg("-R").arg(expand_home(path)).status()?;
    Ok(())
}

fn expand_home(p: &str) -> String {
    match (p.strip_prefix("~/"), std::env::var("HOME")) {
        (Some(rest), Ok(home)) => format!("{home}/{rest}"),
        _ => p.to_string(),
    }
}

#[derive(Serialize)]
pub struct AppEntry {
    pub name: String,
    pub path: String,
}

pub fn list_apps() -> Vec<AppEntry> {
    let home = std::env::var("HOME").unwrap_or_default();
    let dirs = [
        "/Applications".to_string(),
        "/Applications/Utilities".to_string(),
        "/System/Applications".to_string(),
        "/System/Applications/Utilities".to_string(),
        format!("{home}/Applications"),
    ];
    let mut out: Vec<AppEntry> = dirs
        .iter()
        .filter_map(|d| fs::read_dir(d).ok())
        .flat_map(|rd| rd.flatten())
        .filter(|e| e.path().extension().is_some_and(|x| x == "app"))
        .map(|e| AppEntry {
            name: e.path().file_stem().unwrap().to_string_lossy().to_string(),
            path: e.path().to_string_lossy().to_string(),
        })
        .collect();
    out.sort_by_key(|a| a.name.to_lowercase());
    out.dedup_by(|a, b| a.name == b.name);
    out
}

/// PNG data URL of an app's icon, cached under `<cache_dir>/icons`.
/// Returns None for apps whose icon lives only in an asset catalog.
pub fn app_icon(app_path: &str, cache_dir: &Path) -> Option<String> {
    let app = PathBuf::from(expand_home(app_path));
    let name = app.file_stem()?.to_string_lossy().to_string();
    let cached = cache_dir.join("icons").join(format!("{name}.png"));
    if !cached.exists() {
        let info = app.join("Contents/Info");
        let out = Command::new("defaults").arg("read").arg(&info).arg("CFBundleIconFile").output().ok()?;
        let mut icon = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if icon.is_empty() {
            return None;
        }
        if !icon.ends_with(".icns") {
            icon.push_str(".icns");
        }
        let icns = app.join("Contents/Resources").join(icon);
        if !icns.exists() {
            return None;
        }
        fs::create_dir_all(cached.parent()?).ok()?;
        let ok = Command::new("sips")
            .args(["-s", "format", "png", "-Z", "128"])
            .arg(&icns)
            .arg("--out")
            .arg(&cached)
            .output()
            .ok()?
            .status
            .success();
        if !ok {
            return None;
        }
    }
    Some(format!("data:image/png;base64,{}", base64(&fs::read(cached).ok()?)))
}

fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        s.push(T[(n >> 18 & 63) as usize] as char);
        s.push(T[(n >> 12 & 63) as usize] as char);
        s.push(if chunk.len() > 1 { T[(n >> 6 & 63) as usize] as char } else { '=' });
        s.push(if chunk.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    s
}

#[cfg(test)]
mod tests {
    #[test]
    fn base64_matches_known_values() {
        assert_eq!(super::base64(b"Man"), "TWFu");
        assert_eq!(super::base64(b"Ma"), "TWE=");
        assert_eq!(super::base64(b"M"), "TQ==");
    }
}

/// Copy a secret to the clipboard and clear it after `seconds`, but only if it is still there
/// (so something you copied in the meantime is left alone).
pub fn copy_secret(text: &str, seconds: u64) -> Result<()> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let put = |t: &str| -> Result<()> {
        let mut c = Command::new("pbcopy").stdin(Stdio::piped()).spawn()?;
        c.stdin.take().ok_or_else(|| anyhow::anyhow!("no clipboard"))?.write_all(t.as_bytes())?;
        c.wait()?;
        Ok(())
    };
    put(text)?;
    let mine = text.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(seconds));
        let now = Command::new("pbpaste").output().ok().map(|o| String::from_utf8_lossy(&o.stdout).to_string());
        if now.as_deref() == Some(mine.as_str()) {
            if let Ok(mut c) = Command::new("pbcopy").stdin(Stdio::piped()).spawn() {
                drop(c.stdin.take());
                let _ = c.wait();
            }
        }
    });
    Ok(())
}
