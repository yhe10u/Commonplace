//! One-time upgrades from the app's working name. Earlier versions stored a
//! vault's hidden data in `.ltms/`, named icons `ltms:<name>`, kept settings
//! under the `com.ltms.app` identifier and registered the Claude server as
//! "ltms". Each step here runs only when old data is found and new data isn't,
//! copies rather than deletes where it can, and is safe to run every launch.
//! This is the one Rust file that still spells the old name.
use std::fs;
use std::path::{Path, PathBuf};

use crate::vault::META;

const OLD_META: &str = ".ltms";
const OLD_ID: &str = "com.ltms.app";
pub const OLD_KEYCHAIN: &str = "com.ltms.app.google";
const OLD_ICON: &str = "\"ltms:";
const NEW_ICON: &str = "\"cp:";

/// The folder an older version would have used for this vault's hidden data.
pub fn legacy_meta(root: &Path) -> PathBuf {
    root.join(OLD_META)
}

/// Upgrade a vault in place before it is opened: move `.ltms/` to
/// `.commonplace/`, and switch stored icon names and widget code to the new
/// spelling. Returns how many files changed (0 when there was nothing to do).
pub fn vault(root: &Path) -> usize {
    let old = legacy_meta(root);
    let new = root.join(META);
    let mut changed = 0;
    if old.is_dir() && !new.exists() && fs::rename(&old, &new).is_ok() {
        changed += 1;
    }
    // JSON stores: collections, Home layouts, settings
    for dir in ["modules", "layouts", ""] {
        let Ok(rd) = fs::read_dir(new.join(dir)) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().is_some_and(|x| x == "json") && rewrite(&p, upgrade_json) {
                changed += 1;
            }
        }
    }
    // icon: lines in the frontmatter of habits, templates and the like
    for dir in ["Habits", "Templates", "Notes", "Calendar"] {
        changed += walk_md(&root.join(dir));
    }
    changed
}

fn walk_md(dir: &Path) -> usize {
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    let mut n = 0;
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            n += walk_md(&p);
        } else if p.extension().is_some_and(|x| x == "md") && rewrite(&p, upgrade_frontmatter) {
            n += 1;
        }
    }
    n
}

/// Rewrite a file only if the upgrade changed it.
fn rewrite(p: &Path, f: fn(&str) -> String) -> bool {
    let Ok(s) = fs::read_to_string(p) else { return false };
    let t = f(&s);
    t != s && fs::write(p, t).is_ok()
}

fn upgrade_json(s: &str) -> String {
    // icon values, and the helper object custom widgets call (`ltms.today()` → `commonplace.today()`)
    let s = s.replace(OLD_ICON, NEW_ICON);
    let re = regex::Regex::new(r"\bltms\.").unwrap();
    re.replace_all(&s, "commonplace.").into_owned()
}

fn upgrade_frontmatter(s: &str) -> String {
    let Some(rest) = s.strip_prefix("---\n") else { return s.to_string() };
    let Some(end) = rest.find("\n---") else { return s.to_string() };
    let (fm, body) = rest.split_at(end);
    let fm: Vec<String> = fm
        .lines()
        .map(|l| if l.trim_start().starts_with("icon:") { l.replacen("ltms:", "cp:", 1) } else { l.to_string() })
        .collect();
    format!("---\n{}{}", fm.join("\n"), body)
}

/// Before the window opens: copy settings and saved preferences from the old
/// app identifier to the new one, so nothing looks reset after the rename.
pub fn app_data(new_id: &str) {
    let Ok(home) = std::env::var("HOME") else { return };
    let lib = PathBuf::from(home).join("Library");
    for base in ["Application Support", "WebKit"] {
        let (from, to) = (lib.join(base).join(OLD_ID), lib.join(base).join(new_id));
        if from.is_dir() && !to.exists() {
            let _ = copy_dir(&from, &to);
        }
    }
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)?.flatten() {
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if e.file_type()?.is_dir() {
            copy_dir(&src, &dst)?;
        } else {
            fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// Claude Desktop: if it still lists this app's server under the old name,
/// re-register it as "commonplace" with the current program path. Only an
/// entry that points into Commonplace.app is touched; a backup is kept.
pub fn claude_desktop(exe: &str) {
    let Ok(home) = std::env::var("HOME") else { return };
    // only an installed copy re-points Claude, never a test build
    if !(exe.starts_with("/Applications/") || exe.starts_with(&format!("{home}/Applications/"))) {
        return;
    }
    let path = PathBuf::from(home).join("Library/Application Support/Claude/claude_desktop_config.json");
    let Ok(text) = fs::read_to_string(&path) else { return };
    let Ok(mut cfg) = serde_json::from_str::<serde_json::Value>(&text) else { return };
    let Some(servers) = cfg.get_mut("mcpServers").and_then(|s| s.as_object_mut()) else { return };
    let ours = servers.get("ltms").and_then(|e| e["command"].as_str()).is_some_and(|c| c.contains("Commonplace.app/Contents/MacOS/"));
    if !ours || servers.contains_key("commonplace") {
        return;
    }
    let mut entry = servers.remove("ltms").unwrap();
    entry["command"] = serde_json::Value::String(exe.to_string());
    servers.insert("commonplace".into(), entry);
    let _ = fs::write(path.with_extension("json.before-commonplace"), &text);
    if let Ok(out) = serde_json::to_string_pretty(&cfg) {
        let _ = fs::write(&path, out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_vaults_are_upgraded_once() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join(".ltms/modules")).unwrap();
        fs::create_dir_all(root.join(".ltms/layouts")).unwrap();
        fs::create_dir_all(root.join("Habits")).unwrap();
        fs::write(root.join(".ltms/modules/books.module.json"), r#"{"icon": "ltms:book", "name": "Books"}"#).unwrap();
        fs::write(root.join(".ltms/layouts/home.json"), r#"{"widgets":[{"config":{"code":"ltms.today().then(t => x(t)); myltms.foo"}}]}"#).unwrap();
        fs::write(root.join("Habits/Gym.md"), "---\nicon: ltms:dumbbell\nname: Gym\n---\nNotes about ltms: stay.\n").unwrap();
        assert!(vault(root) >= 3);
        assert!(!root.join(".ltms").exists() && root.join(META).is_dir());
        assert_eq!(fs::read_to_string(root.join(META).join("modules/books.module.json")).unwrap(), r#"{"icon": "cp:book", "name": "Books"}"#);
        let home = fs::read_to_string(root.join(META).join("layouts/home.json")).unwrap();
        assert!(home.contains("commonplace.today()") && home.contains("myltms.foo"), "only the helper object is renamed: {home}");
        assert_eq!(fs::read_to_string(root.join("Habits/Gym.md")).unwrap(), "---\nicon: cp:dumbbell\nname: Gym\n---\nNotes about ltms: stay.\n");
        assert_eq!(vault(root), 0, "a second run changes nothing");
    }
}
