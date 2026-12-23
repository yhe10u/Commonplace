//! A vault is a folder of plain files plus `.commonplace/` (index, layouts, settings).

use crate::{index, index::Registry, markdown};
use anyhow::{Context, Result};
use notify_debouncer_mini::{
    new_debouncer,
    notify::{RecommendedWatcher, RecursiveMode},
    DebounceEventResult, DebouncedEventBatch, Debouncer,
};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tauri::{AppHandle, Emitter};

/// The hidden folder inside a vault for the index, layouts, settings and trash.
pub const META: &str = ".commonplace";

/// Characters that exFAT and HFS+ drives skip over in a file name on macOS, so that there
/// "\u{feff}.." means ".." and "\u{feff}.commonplace" means ".commonplace".
pub fn ignorable(c: char) -> bool {
    matches!(c, '\u{200c}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{206a}'..='\u{206f}' | '\u{feff}')
}

/// A name as a drive may read it: without `ignorable` characters, and with exFAT's stand-in for a dot as a dot.
fn as_read(name: &str) -> String {
    name.chars().filter(|c| !ignorable(*c)).map(|c| if c == '\u{f029}' { '.' } else { c }).collect()
}

/// A name that Claude may not use in a path: empty, hidden, "." or "..".
fn off_limits(name: &str) -> bool {
    let name = as_read(name);
    name.is_empty() || name.starts_with('.')
}

/// Is this folder a Commonplace vault (including one made by an earlier version)?
pub fn is_vault(p: &Path) -> bool {
    p.join(META).exists() || crate::migrate::legacy_meta(p).exists()
}

pub struct Vault {
    pub root: PathBuf,
    db: Mutex<Connection>,
    registry: std::sync::RwLock<Registry>,
    /// Paths this process wrote in the last few seconds. Watcher events for
    /// any other path come from outside (an editor, sync, or the Claude server).
    touched: Mutex<std::collections::HashMap<String, std::time::Instant>>,
    watcher: Mutex<Option<Debouncer<RecommendedWatcher>>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub path: String,
    pub name: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEvent {
    /// Vault-relative paths that changed outside the app (empty = everything).
    pub paths: Vec<String>,
    pub modules: Vec<String>,
}

impl Vault {
    pub fn open(root: &Path) -> Result<Vault> {
        crate::migrate::vault(root);
        fs::create_dir_all(root.join(".commonplace/layouts"))
            .with_context(|| format!("cannot create vault at {}", root.display()))?;
        for dir in ["Journal", "Notes", "Calendar", "Habits/_log", "Templates", "Attachments"] {
            fs::create_dir_all(root.join(dir))?;
        }
        let conn = index::open(&root.join(".commonplace/index.db"))?;
        let registry = crate::modules::load_registry(root);
        index::full_scan(&conn, root, &registry)?;
        Ok(Vault { root: root.to_path_buf(), db: Mutex::new(conn), registry: std::sync::RwLock::new(registry), touched: Mutex::new(Default::default()), watcher: Mutex::new(None) })
    }

    pub fn info(&self) -> VaultInfo {
        VaultInfo {
            path: self.root.to_string_lossy().to_string(),
            name: self.root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        }
    }

    pub fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn registry(&self) -> Registry {
        self.registry.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Re-read collection manifests and re-index anything whose module changed.
    pub fn reload_modules(&self) -> Result<index::ScanStats> {
        let reg = crate::modules::load_registry(&self.root);
        *self.registry.write().unwrap_or_else(|e| e.into_inner()) = reg.clone();
        index::full_scan(&self.db(), &self.root, &reg)
    }

    fn touch(&self, rel: &str) {
        let mut t = self.touched.lock().unwrap_or_else(|e| e.into_inner());
        let now = std::time::Instant::now();
        t.retain(|_, at| now.duration_since(*at).as_secs() < 10);
        t.insert(rel.to_string(), now);
    }

    fn touched_recently(&self, rel: &str) -> bool {
        self.touched.lock().unwrap_or_else(|e| e.into_inner()).get(rel).is_some_and(|at| at.elapsed().as_secs() < 5)
    }

    pub fn index(&self, rel: &str) -> Result<bool> {
        index::index_file(&self.db(), &self.root, rel, &self.registry())
    }

    pub fn rebuild_index(&self) -> Result<index::ScanStats> {
        index::rebuild(&self.db(), &self.root, &self.registry())
    }

    pub fn abs(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    /// `abs` for a page: refuses absolute paths, `..`, `.`, empty parts (`a//b`) and `.commonplace`.
    /// Every read, write, move and delete of a page goes through it. Hidden files and links that the
    /// user made themselves keep working; `page` is the stricter check for paths that Claude names.
    pub(crate) fn inside(&self, rel: &str) -> Result<PathBuf> {
        // split by hand: `Path::components` skips "." and empty parts, and "Books/./Dune.md" would then
        // be a second name for a page the index knows as "Books/Dune.md"
        let parts: Vec<String> = rel.split('/').map(as_read).collect();
        if parts.iter().any(|p| matches!(p.as_str(), "" | "." | "..")) || parts[0].eq_ignore_ascii_case(META) {
            anyhow::bail!("That path is outside the vault's pages");
        }
        Ok(self.abs(rel))
    }

    /// `inside` for a path that Claude names, and for the folder of a new collection. It also refuses
    /// hidden files and folders, and a symlink that leads out of the vault or into a hidden folder.
    pub fn page(&self, rel: &str) -> Result<PathBuf> {
        let abs = self.inside(rel)?;
        if rel.split('/').any(off_limits) {
            anyhow::bail!("That path is outside the vault's pages");
        }
        let root = self.root.canonicalize()?;
        // the nearest part already on disk says where the whole path leads (a link to nowhere counts as on disk)
        let near = abs.ancestors().find(|p| p.symlink_metadata().is_ok()).unwrap_or(&self.root);
        let leads_to_a_page = near.canonicalize().is_ok_and(|real| {
            real.strip_prefix(&root).is_ok_and(|rest| !rest.components().any(|c| off_limits(&c.as_os_str().to_string_lossy())))
        });
        if !leads_to_a_page {
            anyhow::bail!("{rel} is a link that leads out of the vault's pages");
        }
        Ok(abs)
    }

    pub fn read(&self, rel: &str) -> Option<String> {
        fs::read_to_string(self.inside(rel).ok()?).ok()
    }

    /// Write a file atomically (temp file + rename), then index it right away so
    /// the watcher sees an unchanged mtime and does not echo the change back.
    pub fn write(&self, rel: &str, content: &str) -> Result<()> {
        let abs = self.inside(rel)?;
        if let Some(dir) = abs.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = abs.with_extension(format!(
            "{}.commonplace-tmp",
            abs.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default()
        ));
        self.touch(rel);
        fs::write(&tmp, content)?;
        fs::rename(&tmp, &abs)?;
        index::reindex_file(&self.db(), &self.root, rel, &self.registry())?;
        Ok(())
    }

    pub fn remove_to_trash(&self, rel: &str) -> Result<()> {
        let abs = self.inside(rel)?;
        self.touch(rel);
        if abs.exists() {
            let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let name = abs.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let dest = self.root.join(".commonplace/trash").join(format!("{stamp} {name}"));
            fs::create_dir_all(dest.parent().unwrap())?;
            fs::rename(&abs, dest)?;
        }
        index::remove_file(&self.db(), rel)?;
        Ok(())
    }

    pub fn rename(&self, from: &str, to: &str) -> Result<()> {
        let (a, b) = (self.inside(from)?, self.inside(to)?);
        if let Some(dir) = b.parent() {
            fs::create_dir_all(dir)?;
        }
        self.touch(from);
        self.touch(to);
        fs::rename(a, b)?;
        index::remove_file(&self.db(), from)?;
        self.index(to)?;
        Ok(())
    }

    /// Move or rename a whole folder and re-index the files inside it.
    pub fn rename_dir(&self, from: &str, to: &str) -> Result<()> {
        let (a, b) = (self.inside(from)?, self.inside(to)?);
        if b.exists() {
            anyhow::bail!("A folder named “{}” is already there", to.rsplit('/').next().unwrap_or(to));
        }
        if let Some(dir) = b.parent() {
            fs::create_dir_all(dir)?;
        }
        let old: Vec<String> = {
            let db = self.db();
            let mut st = db.prepare("SELECT path FROM files WHERE path LIKE ?1 ESCAPE '\\'")?;
            let like = format!("{}/%", from.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
            let rows = st.query_map([like], |r| r.get::<_, String>(0))?.flatten().collect();
            rows
        };
        for p in &old {
            self.touch(p);
            self.touch(&format!("{to}{}", &p[from.len()..]));
        }
        fs::rename(&a, &b)?;
        for p in &old {
            index::remove_file(&self.db(), p)?;
            self.index(&format!("{to}{}", &p[from.len()..]))?;
        }
        Ok(())
    }

    /// Rewrite `[[old]]` → `[[new]]` in every file that links to `old`.
    pub fn rewrite_links(&self, old: &str, new: &str) -> Result<usize> {
        if old.trim().is_empty() || old.trim().eq_ignore_ascii_case(new.trim()) {
            return Ok(0);
        }
        let files = index::files_linking_to(&self.db(), old)?;
        let mut n = 0;
        for rel in files {
            let rel = rel.to_string_lossy().to_string();
            let Some(src) = self.read(&rel) else { continue };
            let mut doc = markdown::parse(&src);
            if let Some(body) = markdown::rewrite_links(&doc.body, old, new) {
                doc.body = body;
                self.write(&rel, &markdown::render(&doc))?;
                n += 1;
            }
        }
        Ok(n)
    }

    pub fn start_watcher(self: &Arc<Self>, app: AppHandle) -> Result<()> {
        let vault = Arc::downgrade(self);
        let mut debouncer = new_debouncer(Duration::from_millis(350), move |res: DebounceEventResult| {
            let Some(v) = vault.upgrade() else { return };
            let mut paths = vec![];
            let mut modules = vec![];
            match res {
                Ok(DebouncedEventBatch::Events(events)) => {
                    let reg = v.registry();
                    for ev in events {
                        let Some(rel) = index::rel_path(&v.root, &ev.path) else { continue };
                        // a collection manifest was added, edited or removed (e.g. by hand or by Claude)
                        if rel.starts_with(".commonplace/modules/") && rel.ends_with(".json") {
                            if v.reload_modules().is_ok() && !modules.contains(&"*".to_string()) {
                                modules.push("*".into());
                            }
                            continue;
                        }
                        // Home layout edited outside the app (e.g. Claude added a widget)
                        if rel.starts_with(".commonplace/layouts/") && rel.ends_with(".json") {
                            if !v.touched_recently(&rel) {
                                paths.push(rel);
                                if !modules.contains(&"layout".to_string()) {
                                    modules.push("layout".into());
                                }
                            }
                            continue;
                        }
                        let Some(module) = index::module_for(&rel, &reg) else { continue };
                        let changed = if ev.path.exists() {
                            v.index(&rel).unwrap_or(false)
                        } else {
                            index::remove_file(&v.db(), &rel).unwrap_or(false)
                        };
                        // another process (e.g. Claude's MCP server) may already have
                        // indexed it; still tell the UI when the change wasn't ours
                        if changed || !v.touched_recently(&rel) {
                            if !modules.contains(&module.to_string()) {
                                modules.push(module.to_string());
                            }
                            paths.push(rel);
                        }
                    }
                }
                Ok(DebouncedEventBatch::Rescan) => {
                    if let Ok(s) = index::full_scan(&v.db(), &v.root, &v.registry()) {
                        if s.updated + s.removed > 0 {
                            modules.push("*".into());
                        }
                    }
                }
                _ => {}
            }
            if !modules.is_empty() {
                let _ = app.emit("vault-changed", ChangeEvent { paths, modules });
            }
        })?;
        debouncer.watcher().watch(&self.root, RecursiveMode::Recursive)?;
        *self.watcher.lock().unwrap() = Some(debouncer);
        Ok(())
    }

    // ---------- small JSON stores under .commonplace ----------

    pub fn read_json(&self, rel: &str) -> Option<serde_json::Value> {
        serde_json::from_str(&fs::read_to_string(self.root.join(".commonplace").join(rel)).ok()?).ok()
    }

    pub fn write_json(&self, rel: &str, value: &serde_json::Value) -> Result<()> {
        self.touch(&format!(".commonplace/{rel}"));
        let p = self.root.join(".commonplace").join(rel);
        if let Some(dir) = p.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = p.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(value)?)?;
        fs::rename(tmp, p)?;
        Ok(())
    }
}

// ---------- app-level config (outside any vault) ----------

pub fn config_path(app: &AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    Some(app.path().app_config_dir().ok()?.join("config.json"))
}

pub fn read_config(app: &AppHandle) -> serde_json::Value {
    config_path(app)
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

pub fn write_config(app: &AppHandle, value: &serde_json::Value) -> Result<()> {
    let p = config_path(app).context("no config dir")?;
    fs::create_dir_all(p.parent().unwrap())?;
    fs::write(p, serde_json::to_string_pretty(value)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_that_claude_may_not_use() {
        for bad in ["", ".", "..", ".x", "\u{feff}", "\u{feff}..", "\u{200e}.commonplace", "\u{f029}commonplace"] {
            assert!(off_limits(bad), "{bad:?}");
        }
        for fine in ["Wait... what.md", "日本語.md", "x."] {
            assert!(!off_limits(fine), "{fine:?}");
        }
        assert_eq!(crate::markdown::safe_filename("\u{feff}.."), "Untitled");
        assert_eq!(crate::markdown::safe_filename(".hack SIGN"), "hack SIGN");
    }

    #[test]
    fn page_work_stays_out_of_other_folders_and_the_hidden_one() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(&dir.path().join("vault")).unwrap();
        fs::write(dir.path().join("x.md"), "keep me").unwrap();
        fs::write(v.abs(".commonplace/x.md"), "keep me").unwrap();
        v.write("Notes/a.md", "a").unwrap();
        let absolute = dir.path().join("x.md").to_string_lossy().to_string();
        for bad in [absolute.as_str(), "../x.md", "Notes/../../x.md", ".commonplace/x.md", ".Commonplace/x.md", "./.commonplace/x.md", "\u{feff}.commonplace/x.md", "\u{f029}commonplace/x.md"] {
            assert!(v.read(bad).is_none(), "read {bad:?}");
            assert!(v.write(bad, "changed").is_err(), "write {bad:?}");
            assert!(v.remove_to_trash(bad).is_err(), "trash {bad:?}");
            assert!(v.rename(bad, "Notes/b.md").is_err() && v.rename("Notes/a.md", bad).is_err(), "rename {bad:?}");
            assert!(v.rename_dir(bad, "Notes/b").is_err() && v.rename_dir("Notes", bad).is_err(), "rename_dir {bad:?}");
            assert!(v.page(bad).is_err(), "page {bad:?}");
        }
        for kept in [dir.path().join("x.md"), v.abs(".commonplace/x.md")] {
            assert_eq!(fs::read_to_string(kept).unwrap(), "keep me");
        }
        assert_eq!(v.read("Notes/a.md").as_deref(), Some("a"));
    }

    /// What people set up by hand before this version keeps working in the app, though not for Claude.
    #[test]
    fn hidden_files_and_links_the_user_made_still_work_in_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(&dir.path().join("vault")).unwrap();
        v.write("Calendar/.hidden.md", "one").unwrap();
        v.rename("Calendar/.hidden.md", "Calendar/.old/hidden.md").unwrap();
        assert_eq!(v.read("Calendar/.old/hidden.md").as_deref(), Some("one"));
        assert!(v.page("Calendar/.old/hidden.md").is_err());

        let books = crate::modules::save(&v, &serde_json::from_value(serde_json::json!({"name": "Books"})).unwrap()).unwrap();
        fs::rename(v.abs("Books"), dir.path().join("Books")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("Books"), v.abs("Books")).unwrap();
        crate::modules::save(&v, &crate::modules::Module { icon: "B".into(), ..books }).unwrap();
        assert_eq!(crate::modules::get(&v, "books").unwrap().icon, "B");
    }
}
