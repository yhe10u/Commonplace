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
    collections::HashMap,
    ffi::OsStr,
    fs,
    io::Write,
    os::unix::fs::MetadataExt,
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
fn as_read(name: &OsStr) -> String {
    name.to_string_lossy().chars().filter(|c| !ignorable(*c)).map(|c| if c == '\u{f029}' { '.' } else { c }).collect()
}

/// A name the vault's pages may not use: hidden ones, "..", and anything a drive would read as those.
fn off_limits(name: &OsStr) -> bool {
    let seen = as_read(name);
    seen.is_empty() || seen.starts_with('.')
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
    /// A fingerprint of each file's text as this process last read or wrote it. If the file on disk
    /// differs when we are about to overwrite it, something else changed it in between.
    known: Mutex<HashMap<String, u64>>,
    watcher: Mutex<Option<Debouncer<RecommendedWatcher>>>,
    /// Opened for Claude: every read and write then takes the strict check (see `page`).
    for_claude: bool,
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
        Vault::open_as(root, false)
    }

    /// The vault as the Claude server sees it: links that lead out of it, and hidden files, are closed.
    /// It keeps an index of its own in memory, made by a scan that never follows links, so what the app
    /// saves through a link (and puts in the shared index) can't reach a search, a list or a count.
    pub fn open_for_claude(root: &Path) -> Result<Vault> {
        Vault::open_as(root, true)
    }

    fn open_as(root: &Path, for_claude: bool) -> Result<Vault> {
        crate::migrate::vault(root);
        fs::create_dir_all(root.join(META).join("layouts"))
            .with_context(|| format!("cannot create vault at {}", root.display()))?;
        for dir in ["Journal", "Notes", "Calendar", "Habits/_log", "Templates", "Attachments"] {
            fs::create_dir_all(root.join(dir))?;
        }
        let db_path = if for_claude { PathBuf::from(":memory:") } else { root.join(META).join("index.db") };
        let registry = crate::modules::load_registry(root);
        // The index only caches what the files say, so a damaged one is thrown away and rebuilt
        // instead of stopping the vault from opening.
        let conn = match index::open(&db_path).and_then(|c| index::full_scan(&c, root, &registry).map(|_| c)) {
            Ok(c) => c,
            Err(first) => {
                eprintln!("The search index was damaged ({first}); rebuilding it from the files");
                index::reset_files(&db_path)?;
                let c = index::open(&db_path)?;
                index::full_scan(&c, root, &registry)?;
                c
            }
        };
        Ok(Vault { root: root.to_path_buf(), db: Mutex::new(conn), registry: std::sync::RwLock::new(registry), touched: Mutex::new(Default::default()), known: Mutex::new(HashMap::new()), watcher: Mutex::new(None), for_claude })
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

    /// Claude's index is its own, so it has to look for what the app has changed before answering.
    pub fn refresh_for_claude(&self) -> Result<()> {
        if self.for_claude {
            self.reload_modules()?;
        }
        Ok(())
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
        // (the lock is released before the fallback takes it again)
        let first = {
            let db = self.db();
            index::rebuild(&db, &self.root, &self.registry())
        };
        match first {
            Ok(s) => Ok(s),
            Err(first) => {
                // the index itself is damaged: start it again from nothing
                eprintln!("The search index was damaged ({first}); starting it again");
                let db_path = self.root.join(META).join("index.db");
                index::reset_files(&db_path)?;
                let fresh = index::open(&db_path)?;
                let stats = index::full_scan(&fresh, &self.root, &self.registry())?;
                *self.db() = fresh;
                Ok(stats)
            }
        }
    }

    pub fn abs(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    /// `abs` for the app's own work on a page: refuses absolute paths, `..`, `.`, empty parts and
    /// `.commonplace`. Hidden files and links that the user made themselves keep working, such as a
    /// `Journal` that lives in another folder. In a vault opened for Claude this is `page` instead.
    pub(crate) fn inside(&self, rel: &str) -> Result<PathBuf> {
        if self.for_claude {
            return self.page(rel);
        }
        // split by hand: `Path::components` skips "." and empty parts, and "Books/./Dune.md" would then
        // be a second name for a page the index knows as "Books/Dune.md"
        let parts: Vec<String> = rel.split('/').map(|part| as_read(OsStr::new(part))).collect();
        if parts.iter().any(|p| matches!(p.as_str(), "" | "." | "..")) || parts[0].eq_ignore_ascii_case(META) {
            anyhow::bail!("That path is outside the vault's pages");
        }
        Ok(self.abs(rel))
    }

    /// The strict check, for paths that Claude names and for the folder of a new collection: it has to
    /// name a page inside this vault. Refused: absolute paths, `..`, `.`, empty parts (`a//b`), hidden files and folders (which covers
    /// `.commonplace`), and anything a symlink leads out of the vault.
    pub fn page(&self, rel: &str) -> Result<PathBuf> {
        // split by hand: `Path::components` skips "." and empty parts, and "Books/./Dune.md" would then
        // be a second name for a page the index knows as "Books/Dune.md"
        if rel.split('/').any(|part| off_limits(OsStr::new(part))) {
            anyhow::bail!("That path is outside the vault's pages");
        }
        let abs = self.abs(rel);
        // the nearest part already on disk says where the whole path really leads (a link to nowhere counts)
        if let Some(near) = abs.ancestors().find(|p| p.symlink_metadata().is_ok()) {
            let (Ok(real), Ok(root)) = (near.canonicalize(), self.root.canonicalize()) else {
                anyhow::bail!("That path is outside the vault's pages");
            };
            if !real.strip_prefix(&root).is_ok_and(|rest| rest.components().all(|c| !off_limits(c.as_os_str()))) {
                anyhow::bail!("{rel} goes through a link that leads out of the vault's pages, so Commonplace leaves it alone");
            }
        }
        Ok(abs)
    }

    /// Read a file to look at it (checks, listings). This does not count as the app having loaded it.
    pub fn read(&self, rel: &str) -> Option<String> {
        fs::read_to_string(self.inside(rel).ok()?).ok()
    }

    /// Read a file the app is going to show for editing, or change and write back. From here on, a write
    /// that finds the file different on disk knows something else changed it in between.
    pub fn load(&self, rel: &str) -> Option<String> {
        let text = fs::read_to_string(self.inside(rel).ok()?).ok()?;
        self.remember(rel, &text);
        Some(text)
    }

    fn remember(&self, rel: &str, text: &str) {
        self.known.lock().unwrap_or_else(|e| e.into_inner()).insert(rel.to_string(), fingerprint(text));
    }

    /// About to overwrite `rel`: if it changed on disk since this process last read or wrote it (an edit
    /// from Obsidian, a sync, or Claude), keep that version under `.commonplace/history/` first, so the
    /// newer text being saved never silently destroys the outside change.
    /// Treat what is on disk as not seen by whoever writes this file next, so that write keeps a
    /// copy of it in history. For text that reached the file behind an open page's back.
    pub fn mark_unseen(&self, rel: &str) {
        self.known.lock().unwrap_or_else(|e| e.into_inner()).insert(rel.to_string(), 0);
    }

    /// Are these two names one file? (The drive ignores capitals: "Dune.md" and "dune.md".)
    pub fn same_file(&self, a: &str, b: &str) -> bool {
        let id = |rel: &str| fs::symlink_metadata(self.abs(rel)).ok().map(|m| (m.dev(), m.ino()));
        id(a).is_some() && id(a) == id(b)
    }

    fn keep_outside_version(&self, rel: &str) {
        if rel.starts_with(META) {
            return;
        }
        let Some(known) = self.known.lock().unwrap_or_else(|e| e.into_inner()).get(rel).copied() else { return };
        let Ok(old) = fs::read_to_string(self.abs(rel)) else { return };
        if fingerprint(&old) == known {
            return;
        }
        let dir = self.root.join(META).join("history").join(rel);
        let ext = Path::new(rel).extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_else(|| "txt".into());
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S-%3f");
        let saved = fs::create_dir_all(&dir).and_then(|_| fs::write(dir.join(format!("{stamp}.{ext}")), &old));
        match saved {
            Ok(()) => {
                // keep the newest 25 versions of any one file
                if let Ok(rd) = fs::read_dir(&dir) {
                    let mut all: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
                    all.sort();
                    let extra = all.len().saturating_sub(25);
                    for p in all.into_iter().take(extra) {
                        let _ = fs::remove_file(p);
                    }
                }
            }
            Err(e) => eprintln!("could not keep the outside version of {rel}: {e}"),
        }
    }

    /// Forget a file's saved versions (a note that just became locked must not leave plain copies behind).
    pub fn drop_history(&self, rel: &str) {
        if rel.is_empty() || rel.contains("..") || rel.starts_with('/') {
            return;
        }
        let dir = self.root.join(META).join("history").join(rel);
        if dir.is_dir() {
            let _ = fs::remove_dir_all(dir);
        }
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
        let mut abs = self.inside(rel)?;
        // a linked file stays a link: the text goes to the file it points at
        if abs.symlink_metadata().is_ok_and(|m| m.is_symlink()) {
            abs = abs.canonicalize().with_context(|| format!("{rel} is a link to a file that isn't there"))?;
        }
        if let Some(dir) = abs.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = abs.with_extension(format!(
            "{}.commonplace-tmp",
            abs.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default()
        ));
        self.keep_outside_version(rel);
        self.touch(rel);
        // whatever sits at the temporary name (a link, say) is removed, never written through
        let _ = fs::remove_file(&tmp);
        fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?.write_all(content.as_bytes())?;
        fs::rename(&tmp, &abs)?;
        self.remember(rel, content);
        index::reindex_file(&self.db(), &self.root, rel, &self.registry())?;
        Ok(())
    }

    pub fn remove_to_trash(&self, rel: &str) -> Result<()> {
        let abs = self.inside(rel)?;
        self.touch(rel);
        self.known.lock().unwrap_or_else(|e| e.into_inner()).remove(rel);
        if abs.exists() {
            let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let name = abs.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let dest = self.root.join(META).join("trash").join(format!("{stamp} {name}"));
            fs::create_dir_all(dest.parent().unwrap())?;
            fs::rename(&abs, dest)?;
        }
        index::remove_file(&self.db(), rel)?;
        Ok(())
    }

    pub fn rename(&self, from: &str, to: &str) -> Result<()> {
        let (a, b) = (self.inside(from)?, self.inside(to)?);
        // `fs::rename` replaces whatever is there, so another file in the way stops the move
        // (the same file under a different capitalisation is fine)
        if let (Ok(old), Ok(new)) = (fs::metadata(&a), fs::metadata(&b)) {
            if (old.dev(), old.ino()) != (new.dev(), new.ino()) {
                anyhow::bail!("There is already a file at {to}");
            }
        }
        if let Some(dir) = b.parent() {
            fs::create_dir_all(dir)?;
        }
        self.touch(from);
        self.touch(to);
        fs::rename(a, b)?;
        {
            let mut k = self.known.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(f) = k.remove(from) {
                k.insert(to.to_string(), f);
            }
        }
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
            let Some(src) = self.load(&rel) else { continue };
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
        serde_json::from_str(&fs::read_to_string(self.root.join(META).join(rel)).ok()?).ok()
    }

    pub fn write_json(&self, rel: &str, value: &serde_json::Value) -> Result<()> {
        self.touch(&format!("{META}/{rel}"));
        let p = self.root.join(META).join(rel);
        if let Some(dir) = p.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = p.with_extension("json.tmp");
        {
            // written to disk before the rename, so a power cut cannot leave an empty file
            use std::io::Write;
            let mut f = fs::File::create(&tmp)?;
            f.write_all(serde_json::to_string_pretty(value)?.as_bytes())?;
            f.sync_all()?;
        }
        fs::rename(tmp, p)?;
        Ok(())
    }
}

/// A quick fingerprint of a file's text, for noticing that it changed underneath us.
fn fingerprint(text: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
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
            assert!(off_limits(OsStr::new(bad)), "{bad:?}");
        }
        for fine in ["Wait... what.md", "日本語.md", "x."] {
            assert!(!off_limits(OsStr::new(fine)), "{fine:?}");
        }
        assert_eq!(crate::markdown::safe_filename("\u{feff}.."), "Untitled");
        assert_eq!(crate::markdown::safe_filename(".hack SIGN"), "hack SIGN");
    }

    #[test]
    fn paths_that_leave_the_vault_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret.md");
        fs::write(&secret, "keep me").unwrap();
        let v = Vault::open_for_claude(dir.path()).unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("Notes/away")).unwrap();
        std::os::unix::fs::symlink(&secret, dir.path().join("Notes/link.md")).unwrap();
        std::os::unix::fs::symlink(dir.path().join(META), dir.path().join("Notes/meta")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("nowhere"), dir.path().join("Notes/broken")).unwrap();
        let n = crate::notes::create(&v, "Mine", "permanent", "body", "").unwrap();

        let absolute = secret.to_string_lossy().to_string();
        let bad = [
            "", absolute.as_str(), "../secret.md", "Notes/../../secret.md", "./.commonplace/keys.json",
            ".commonplace/keys.json", ".Commonplace/keys.json", "Notes/.hidden.md", "Notes/away/secret.md",
            "Notes/away/new.md", "Notes/link.md", "Notes/broken", "Notes/broken/new.md", "\u{feff}.commonplace/keys.json", "Notes/\u{feff}../x.md",
            "\u{feff}../secret.md", "\u{200c}.hidden.md", "Notes/meta/keys.json",
            "./Notes/Mine.md", "Notes/./Mine.md", "Notes//Mine.md", "Notes/Mine.md/",
        ];
        for rel in bad {
            assert!(v.page(rel).is_err(), "{rel:?} was allowed");
            assert!(v.read(rel).is_none() && v.load(rel).is_none(), "{rel:?} was read");
            assert!(v.write(rel, "overwritten").is_err(), "{rel:?} was written");
            assert!(v.remove_to_trash(rel).is_err(), "{rel:?} was deleted");
            assert!(v.rename(&n.path, rel).is_err(), "moved onto {rel:?}");
            assert!(v.rename(rel, "Notes/Taken.md").is_err(), "moved {rel:?}");
        }
        assert_eq!(fs::read_to_string(&secret).unwrap(), "keep me");
        assert!(dir.path().join(META).exists() && v.abs(&n.path).exists());
    }

    #[test]
    fn the_app_stays_inside_the_vault_too() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(&dir.path().join("vault")).unwrap();
        fs::write(dir.path().join("x.md"), "keep me").unwrap();
        fs::write(v.abs(".commonplace/x.md"), "keep me").unwrap();
        v.write("Notes/a.md", "a").unwrap();
        let absolute = dir.path().join("x.md").to_string_lossy().to_string();
        for bad in ["", absolute.as_str(), "../x.md", "Notes/../../x.md", "./Notes/a.md", "Notes//a.md", ".commonplace/x.md", ".Commonplace/x.md", "./.commonplace/x.md", "\u{feff}.commonplace/x.md", "\u{f029}commonplace/x.md"] {
            assert!(v.read(bad).is_none(), "{bad:?} was read");
            assert!(v.write(bad, "changed").is_err(), "{bad:?} was written");
            assert!(v.remove_to_trash(bad).is_err(), "{bad:?} was deleted");
            assert!(v.rename(bad, "Notes/b.md").is_err() && v.rename("Notes/a.md", bad).is_err(), "{bad:?} was moved");
            assert!(v.page(bad).is_err(), "{bad:?} is a page");
        }
        for kept in [dir.path().join("x.md"), v.abs(".commonplace/x.md")] {
            assert_eq!(fs::read_to_string(kept).unwrap(), "keep me");
        }
        assert_eq!(v.read("Notes/a.md").as_deref(), Some("a"));
    }

    #[test]
    fn a_link_left_at_the_temporary_name_is_not_written_through() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("target");
        fs::write(&target, "keep me").unwrap();
        let v = Vault::open(dir.path()).unwrap();
        std::os::unix::fs::symlink(&target, dir.path().join("Notes/a.md.commonplace-tmp")).unwrap();
        v.write("Notes/a.md", "new text").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep me");
        assert_eq!(v.read("Notes/a.md").unwrap(), "new text");
    }

    #[test]
    fn folder_work_stays_inside_the_vault() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir_all(outside.path().join("keep/.git")).unwrap();
        let v = Vault::open_for_claude(dir.path()).unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("Notes/away")).unwrap();
        assert!(crate::folders::delete(&v, "Notes", "away/keep").is_err());
        assert!(crate::folders::create(&v, "Notes", "away/new").is_err());
        assert!(crate::folders::list(&v, "../").is_err());
        assert!(crate::modules::delete(&v, "../../x").is_err());
        assert!(outside.path().join("keep/.git").exists() && !outside.path().join("new").exists());

        // in the app the link is followed, but deleting the linked folder itself would empty it
        let app = Vault::open(dir.path()).unwrap();
        fs::write(outside.path().join("mine.md"), "keep me").unwrap();
        assert!(crate::folders::delete(&app, "Notes", "away").is_err());
        assert!(outside.path().join("mine.md").exists() && !app.abs("Notes/mine.md").exists());
        assert!(crate::folders::list(&app, "Notes").is_ok());
        // nor are hidden files removed from a folder that is only linked in
        assert!(crate::folders::delete(&app, "Notes", "away/keep").is_err());
        assert!(outside.path().join("keep/.git").exists());
    }

    #[test]
    fn a_collection_whose_folder_is_now_a_link_can_still_be_edited() {
        let dir = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let module = |j: serde_json::Value| serde_json::from_value::<crate::modules::Module>(j).unwrap();
        let books = crate::modules::save(&v, &module(serde_json::json!({"name": "Books"}))).unwrap();
        fs::rename(v.abs("Books"), elsewhere.path().join("Books")).unwrap();
        std::os::unix::fs::symlink(elsewhere.path().join("Books"), v.abs("Books")).unwrap();
        crate::modules::save(&v, &crate::modules::Module { icon: "B".into(), ..books }).unwrap();
        assert_eq!(crate::modules::get(&v, "books").unwrap().icon, "B");

        // records go on working behind the link in the app, not for Claude, and a new collection can't start on a link
        let claude = Vault::open_for_claude(dir.path()).unwrap();
        assert!(crate::modules::record_create(&claude, "books", "Emma", &Default::default()).is_err());
        assert!(crate::modules::save(&claude, &module(serde_json::json!({"id": "books", "name": "Books"}))).is_err());
        let dune = crate::modules::record_create(&v, "books", "Dune", &Default::default()).unwrap();
        assert!(elsewhere.path().join("Books/Dune.md").exists() && !elsewhere.path().join("Books/Emma.md").exists());
        crate::modules::record_delete(&v, &dune.path).unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), v.abs("Films")).unwrap();
        assert!(crate::modules::save(&v, &module(serde_json::json!({"name": "Films"}))).is_err());

        // nor does a manifest that names a folder outside the vault get one made
        for folder in ["../planted", ".commonplace/planted", "/"] {
            v.write_json("modules/old.module.json", &serde_json::json!({"id": "old", "name": "Old", "kind": "collection", "folder": folder})).unwrap();
            assert!(crate::modules::save(&v, &module(serde_json::json!({"id": "old", "name": "Old"}))).is_err(), "{folder}");
        }
        assert!(!v.abs("../planted").exists() && !v.abs(".commonplace/planted").exists());
    }

    #[test]
    fn a_linked_journal_works_in_the_app_and_is_closed_to_claude() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        for name in ["Journal", "Templates"] {
            std::os::unix::fs::symlink(outside.path(), dir.path().join(name)).unwrap();
        }
        let v = Vault::open(dir.path()).unwrap();
        crate::seed::ensure_defaults(&v).unwrap();
        assert!(!outside.path().join("Daily.md").exists(), "no default templates are put in a linked folder");
        crate::journal::append(&v, "2026-12-21", "written in the app").unwrap();
        assert!(crate::journal::get(&v, "2026-12-21").unwrap().body.contains("written in the app"));

        let claude = Vault::open_for_claude(dir.path()).unwrap();
        assert!(crate::journal::get(&claude, "2026-12-21").is_err(), "refused, not shown as an empty day");
    }

    /// What people set up by hand keeps working in the app, though not for Claude.
    #[test]
    fn hidden_files_and_links_the_user_made_work_in_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        fs::write(elsewhere.path().join("tasks.md"), "# Tasks\n\n- [ ] water plants\n").unwrap();
        let v = Vault::open(dir.path()).unwrap();
        std::os::unix::fs::symlink(elsewhere.path().join("tasks.md"), v.abs("Tasks.md")).unwrap();
        assert_eq!(crate::tasks::list(&v).len(), 1);
        // saving goes to the file the link points at, and the link stays a link
        let mut tasks = crate::tasks::list(&v);
        tasks[0].done = true;
        crate::tasks::save(&v, &tasks).unwrap();
        assert!(v.abs("Tasks.md").symlink_metadata().unwrap().is_symlink());
        assert!(fs::read_to_string(elsewhere.path().join("tasks.md")).unwrap().contains("- [x] water plants"));
        v.write("Calendar/.hidden.md", "one").unwrap();
        v.rename("Calendar/.hidden.md", "Calendar/.old/hidden.md").unwrap();
        assert_eq!(v.read("Calendar/.old/hidden.md").as_deref(), Some("one"));

        let claude = Vault::open_for_claude(dir.path()).unwrap();
        for p in ["Tasks.md", "Calendar/.old/hidden.md"] {
            assert!(claude.read(p).is_none() && claude.write(p, "changed").is_err(), "{p}");
        }
    }

    #[test]
    fn a_move_never_replaces_another_file() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        v.write("Notes/a.md", "a").unwrap();
        v.write("Notes/b.md", "b").unwrap();
        assert!(v.rename("Notes/a.md", "Notes/b.md").is_err());
        assert_eq!((v.read("Notes/a.md").unwrap().as_str(), v.read("Notes/b.md").unwrap().as_str()), ("a", "b"));
        v.rename("Notes/a.md", "Notes/A.md").unwrap(); // only the capitals change
    }

    fn history_texts(v: &Vault, rel: &str) -> Vec<String> {
        let dir = v.root.join(META).join("history").join(rel);
        fs::read_dir(dir).map(|rd| rd.flatten().filter_map(|e| fs::read_to_string(e.path()).ok()).collect()).unwrap_or_default()
    }

    #[test]
    fn a_change_made_outside_is_kept_when_a_stale_copy_is_saved() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let n = crate::notes::create(&v, "Shared", "permanent", "original", "").unwrap();
        let mut mine = crate::notes::get(&v, &n.path).unwrap(); // the app opens it
        // another program edits the file while the app still holds the older text
        let raw = fs::read_to_string(v.abs(&n.path)).unwrap();
        fs::write(v.abs(&n.path), raw.replace("original", "EDITED ELSEWHERE")).unwrap();
        mine.body = "original plus my typing".into();
        crate::notes::save(&v, &mine).unwrap();
        // the app's text is what the note says now ...
        assert!(crate::notes::get(&v, &n.path).unwrap().body.contains("my typing"));
        // ... and the outside version is still there to recover
        assert!(history_texts(&v, &n.path).iter().any(|t| t.contains("EDITED ELSEWHERE")), "the outside edit was lost");
    }

    #[test]
    fn ordinary_saves_leave_no_history() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let n = crate::notes::create(&v, "Plain", "permanent", "one", "").unwrap();
        let mut a = crate::notes::get(&v, &n.path).unwrap();
        for i in 0..5 {
            a.body = format!("edit {i}");
            crate::notes::save(&v, &a).unwrap();
        }
        assert!(history_texts(&v, &n.path).is_empty(), "our own saves must not look like outside changes");
        // reloading after an outside change, then saving, is also not a conflict
        let raw = fs::read_to_string(v.abs(&n.path)).unwrap();
        fs::write(v.abs(&n.path), raw.replace("edit 4", "edit 4 from outside")).unwrap();
        let mut b = crate::notes::get(&v, &n.path).unwrap();
        assert!(b.body.contains("from outside"));
        b.body.push_str(" and more");
        crate::notes::save(&v, &b).unwrap();
        assert!(history_texts(&v, &n.path).is_empty());
    }

    #[test]
    fn history_keeps_the_newest_25_versions_of_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        v.write("Notes/Many.md", "---\nid: m\n---\nstart").unwrap();
        for i in 0..32 {
            fs::write(v.abs("Notes/Many.md"), format!("---\nid: m\n---\noutside {i}")).unwrap();
            v.write("Notes/Many.md", &format!("---\nid: m\n---\napp {i}")).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
        let kept = history_texts(&v, "Notes/Many.md");
        assert!(kept.len() <= 25 && kept.len() >= 20, "kept {}", kept.len());
        assert!(kept.iter().any(|t| t.contains("outside 31")), "the newest outside version is kept");
    }

    #[test]
    fn a_damaged_index_is_rebuilt_when_the_vault_opens() {
        let dir = tempfile::tempdir().unwrap();
        {
            let v = Vault::open(dir.path()).unwrap();
            crate::notes::create(&v, "Kept", "permanent", "body", "").unwrap();
        }
        fs::write(dir.path().join(".commonplace/index.db"), vec![0xffu8; 4096]).unwrap();
        let _ = fs::remove_file(dir.path().join(".commonplace/index.db-wal"));
        let _ = fs::remove_file(dir.path().join(".commonplace/index.db-shm"));
        let v = Vault::open(dir.path()).expect("a damaged index must not stop the vault opening");
        let notes = crate::notes::list(&v, None, None).unwrap();
        assert!(notes.iter().any(|n| n.title == "Kept"), "the note is back in the rebuilt index");
        // the note files themselves were never touched
        assert!(fs::read_to_string(dir.path().join("Notes/Kept.md")).unwrap().contains("body"));
    }

    #[test]
    fn a_truncated_index_is_rebuilt_too() {
        let dir = tempfile::tempdir().unwrap();
        {
            let v = Vault::open(dir.path()).unwrap();
            for i in 0..30 {
                crate::notes::create(&v, &format!("Note {i}"), "permanent", &"text ".repeat(200), "").unwrap();
            }
        }
        let db = dir.path().join(".commonplace/index.db");
        let bytes = fs::read(&db).unwrap();
        fs::write(&db, &bytes[..bytes.len() / 2]).unwrap();
        let _ = fs::remove_file(dir.path().join(".commonplace/index.db-wal"));
        let _ = fs::remove_file(dir.path().join(".commonplace/index.db-shm"));
        let v = Vault::open(dir.path()).expect("a half-written index must not stop the vault opening");
        assert_eq!(crate::notes::list(&v, None, None).unwrap().len(), 30);
    }
}
