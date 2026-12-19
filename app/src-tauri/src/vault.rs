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

    pub fn read(&self, rel: &str) -> Option<String> {
        fs::read_to_string(self.abs(rel)).ok()
    }

    /// Write a file atomically (temp file + rename), then index it right away so
    /// the watcher sees an unchanged mtime and does not echo the change back.
    pub fn write(&self, rel: &str, content: &str) -> Result<()> {
        // a locked note is never overwritten with plain text (by an edit, an import or the Claude server)
        if rel.ends_with(".md") && !content.contains(crate::seal::ARMOR_BEGIN) {
            if let Ok(old) = fs::read_to_string(self.abs(rel)) {
                if old.contains(crate::seal::ARMOR_BEGIN) {
                    anyhow::bail!("This note is locked. Open it in Commonplace to unlock it.");
                }
            }
        }
        self.write_unchecked(rel, content)
    }

    /// `write` without the locked-note guard: for locking and unlocking themselves.
    pub fn write_unchecked(&self, rel: &str, content: &str) -> Result<()> {
        let abs = self.abs(rel);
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
        self.touch(rel);
        let abs = self.abs(rel);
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
        let (a, b) = (self.abs(from), self.abs(to));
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
        let (a, b) = (self.abs(from), self.abs(to));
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
    /// After `renamed` changed its title from `old` to `new`, point `[[old]]`
    /// links at the new title: in note bodies and in fields (relations).
    /// If another file of the same kind still has the old title, `[[old]]` may
    /// mean that one, so nothing is rewritten rather than guessing.
    pub fn rewrite_links(&self, old: &str, new: &str, renamed: &str) -> Result<usize> {
        if old.trim().is_empty() || old.trim().eq_ignore_ascii_case(new.trim()) {
            return Ok(0);
        }
        // only another file of the same kind counts (two books, two notes), not
        // e.g. a habit and a calendar event that happen to share a name
        let same_name: i64 = self
            .db()
            .query_row(
                "SELECT COUNT(*) FROM files WHERE lower(title) = lower(?1) AND path != ?2 AND module = (SELECT module FROM files WHERE path = ?2)",
                rusqlite::params![old.trim(), renamed],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if same_name > 0 {
            return Ok(0);
        }
        let files = index::files_linking_to(&self.db(), old)?;
        let mut n = 0;
        for rel in files {
            let rel = rel.to_string_lossy().to_string();
            let Some(src) = self.read(&rel) else { continue };
            let mut doc = markdown::parse(&src);
            let mut changed = markdown::rewrite_links_in_fm(&mut doc.fm, old, new);
            if let Some(body) = markdown::rewrite_links(&doc.body, old, new) {
                doc.body = body;
                changed = true;
            }
            if changed {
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
