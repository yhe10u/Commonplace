//! SQLite index over the vault's files. Files are the source of truth; this
//! database can be deleted at any time and is rebuilt by `full_scan`.

use crate::{habits, markdown};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const SCHEMA_VERSION: i64 = 1;

pub fn open(db_path: &Path) -> Result<Connection> {
    if let Some(dir) = db_path.parent() {
        fs::create_dir_all(dir)?;
    }
    let conn = Connection::open(db_path)?;
    // WAL + busy timeout: a second process reading the index doesn't block a write
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=OFF; PRAGMA busy_timeout=5000;")?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version != SCHEMA_VERSION {
        // The index is disposable: on schema change, drop and rebuild.
        conn.execute_batch(
            "DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS journal; DROP TABLE IF EXISTS habits;
             DROP TABLE IF EXISTS checkins; DROP TABLE IF EXISTS links; DROP TABLE IF EXISTS fts;",
        )?;
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS files(
            path TEXT PRIMARY KEY, id TEXT, module TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
            mtime INTEGER NOT NULL, fm TEXT NOT NULL DEFAULT '{}', body TEXT NOT NULL DEFAULT '');
         CREATE INDEX IF NOT EXISTS files_module ON files(module);
         CREATE INDEX IF NOT EXISTS files_id ON files(id);
         CREATE TABLE IF NOT EXISTS journal(
            date TEXT PRIMARY KEY, path TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
            mood INTEGER, energy INTEGER, tags TEXT NOT NULL DEFAULT '[]', words INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS habits(
            id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, icon TEXT, color TEXT,
            kind TEXT NOT NULL, target REAL NOT NULL, unit TEXT, schedule TEXT NOT NULL,
            area TEXT, archived INTEGER NOT NULL DEFAULT 0, created TEXT, sort INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS checkins(
            date TEXT NOT NULL, habit TEXT NOT NULL, value REAL NOT NULL, note TEXT NOT NULL DEFAULT '',
            src TEXT NOT NULL, PRIMARY KEY(date, habit));
         CREATE INDEX IF NOT EXISTS checkins_src ON checkins(src);
         CREATE TABLE IF NOT EXISTS links(src TEXT NOT NULL, target TEXT NOT NULL, target_key TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS links_src ON links(src);
         CREATE INDEX IF NOT EXISTS links_key ON links(target_key);
         CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(path UNINDEXED, title, body, tokenize='unicode61 remove_diacritics 2');",
    )?;
    conn.execute_batch(&format!("PRAGMA user_version={SCHEMA_VERSION}"))?;
    Ok(conn)
}

/// Folders that are never part of a vault's content even if a vault is created
/// somewhere unusual (e.g. inside a code project): dependencies and build output.
/// Delete the index files (the database and its write-ahead log), so the next `open` starts empty.
pub fn reset_files(db_path: &Path) -> Result<()> {
    for ext in ["", "-wal", "-shm", "-journal"] {
        let p = PathBuf::from(format!("{}{ext}", db_path.display()));
        match fs::remove_file(&p) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

pub const IGNORED_DIRS: [&str; 4] = ["node_modules", "target", "dist", "build"];

/// A directory is a tool cache if it carries the standard CACHEDIR.TAG marker
/// (cargo, many build tools) — skip it whatever it is called.
fn is_cache_dir(path: &Path) -> bool {
    path.join("CACHEDIR.TAG").exists()
}

/// Collection folders → collection ids, from `.commonplace/modules/*.module.json`.
#[derive(Clone, Default, Debug)]
pub struct Registry {
    pub folders: Vec<(String, String)>,
}

/// Folders that belong to built-in modules and can't be used by a collection.
pub const RESERVED_FOLDERS: [&str; 6] = ["Journal", "Habits", "Templates", "Notes", "Attachments", "Calendar"];

/// Which module a vault-relative path belongs to, or None if it is not indexed.
/// Records of a collection are reported as `record:<collection id>`.
pub fn module_for(rel: &str, reg: &Registry) -> Option<String> {
    let first = rel.split('/').next().unwrap_or("");
    if rel.split('/').any(|c| c.starts_with('.') || IGNORED_DIRS.contains(&c)) {
        return None;
    }
    if rel.ends_with(".csv") {
        return (rel.starts_with("Habits/_log/")).then(|| "habit-log".to_string());
    }
    if !rel.ends_with(".md") {
        return None;
    }
    if let Some((_, id)) = reg.folders.iter().find(|(f, _)| f == first && rel.contains('/')) {
        return Some(format!("record:{id}"));
    }
    Some(
        match first {
            "Journal" => "journal",
            "Habits" if !rel.starts_with("Habits/_log/") => "habit",
            "Templates" => "template",
            "Calendar" => "event",
            _ => "note",
        }
        .to_string(),
    )
}

fn mtime_of(path: &Path) -> Option<i64> {
    let m = fs::metadata(path).ok()?.modified().ok()?;
    Some(m.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64)
}

pub fn rel_path(root: &Path, abs: &Path) -> Option<String> {
    let rel = abs.strip_prefix(root).ok()?;
    let s = rel.to_string_lossy().replace('\\', "/");
    (!s.is_empty()).then_some(s)
}

/// Index one file if it changed since it was last indexed.
/// Returns true when the index changed.
pub fn index_file(conn: &Connection, root: &Path, rel: &str, reg: &Registry) -> Result<bool> {
    index_file_if(conn, root, rel, reg, false)
}

/// Index one file the app itself just wrote. Two writes within the same
/// millisecond leave the same mtime, so the "unchanged" check can't be trusted.
pub fn reindex_file(conn: &Connection, root: &Path, rel: &str, reg: &Registry) -> Result<bool> {
    index_file_if(conn, root, rel, reg, true)
}

fn index_file_if(conn: &Connection, root: &Path, rel: &str, reg: &Registry, force: bool) -> Result<bool> {
    let Some(module) = module_for(rel, reg) else { return Ok(false) };
    let abs = root.join(rel);
    let Some(mtime) = mtime_of(&abs) else { return remove_file(conn, rel) };
    // unchanged file in the same module → nothing to do (a folder that just
    // became a collection changes the module, which forces a re-index)
    let known: Option<(i64, String)> = conn
        .query_row("SELECT mtime, module FROM files WHERE path=?1", [rel], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    if !force && known.as_ref().is_some_and(|(m, md)| *m == mtime && *md == module) {
        return Ok(false);
    }
    let content = fs::read_to_string(&abs).unwrap_or_default();
    write_rows(conn, rel, &module, mtime, &content)?;
    Ok(true)
}

fn write_rows(conn: &Connection, rel: &str, module: &str, mtime: i64, content: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    clear_rows(&tx, rel)?;
    let stem = Path::new(rel).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();

    if module == "habit-log" {
        let mut rdr = csv::ReaderBuilder::new().flexible(true).trim(csv::Trim::All).from_reader(content.as_bytes());
        for row in rdr.records().flatten() {
            let (Some(date), Some(habit)) = (row.get(0), row.get(1)) else { continue };
            let value: f64 = row.get(2).and_then(|v| v.parse().ok()).unwrap_or(1.0);
            let note = row.get(3).unwrap_or("");
            if chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err() || habit.is_empty() {
                continue;
            }
            tx.execute(
                "INSERT OR REPLACE INTO checkins(date,habit,value,note,src) VALUES(?1,?2,?3,?4,?5)",
                params![date, habit, value, note, rel],
            )?;
        }
        tx.execute(
            "INSERT INTO files(path,id,module,title,mtime) VALUES(?1,NULL,?2,?3,?4)",
            params![rel, module, stem, mtime],
        )?;
        tx.commit()?;
        return Ok(());
    }

    let mut doc = markdown::parse(content);
    // a locked note's body is ciphertext: keep it out of search, excerpts, links and word counts
    if crate::seal::Sealed::looks_sealed(&doc.body) {
        doc.body = String::new();
    }
    // the same for private toggle lists inside an ordinary page
    if doc.body.contains(markdown::SEALED_LINE) {
        doc.body = markdown::redact_private(&doc.body).into_owned();
    }
    let id = markdown::get_str(&doc.fm, "id");
    let mut title = markdown::get_str(&doc.fm, "title")
        .or_else(|| markdown::get_str(&doc.fm, "name"))
        .or_else(|| markdown::first_heading(&doc.body))
        .unwrap_or_default();

    if module == "note" || module == "event" || module.starts_with("record:") {
        // a note's title is its file name (Obsidian-compatible) unless frontmatter says otherwise
        title = markdown::get_str(&doc.fm, "title").unwrap_or_else(|| stem.clone());
        // a hidden title never reaches the index (the file name is just an id)
        if markdown::get_bool(&doc.fm, "hide_title") == Some(true) {
            title = "Locked note".into();
        }
    }

    match module {
        "journal" => {
            if chrono::NaiveDate::parse_from_str(&stem, "%Y-%m-%d").is_ok() {
                let tags = markdown::get_list(&doc.fm, "tags");
                tx.execute(
                    "INSERT OR REPLACE INTO journal(date,path,title,mood,energy,tags,words) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                    params![
                        stem,
                        rel,
                        title,
                        markdown::get_i64(&doc.fm, "mood"),
                        markdown::get_i64(&doc.fm, "energy"),
                        serde_json::to_string(&tags)?,
                        markdown::word_count(&doc.body)
                    ],
                )?;
            }
        }
        "habit" => {
            let h = habits::from_doc(rel, &stem, &doc);
            title = h.name.clone();
            tx.execute(
                "INSERT OR REPLACE INTO habits(id,path,name,icon,color,kind,target,unit,schedule,area,archived,created,sort)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
                params![
                    h.id, rel, h.name, h.icon, h.color, h.kind, h.target, h.unit,
                    serde_json::to_string(&h.schedule)?, h.area, h.archived as i64, h.created, h.order
                ],
            )?;
        }
        _ => {}
    }

    // links in frontmatter (relation fields) count as links too
    let mut targets = markdown::wikilinks(&doc.body);
    targets.extend(markdown::wikilinks(&serde_yaml::to_string(&doc.fm).unwrap_or_default()));
    targets.sort();
    targets.dedup();
    for target in targets {
        tx.execute(
            "INSERT INTO links(src,target,target_key) VALUES(?1,?2,?3)",
            params![rel, target, target.to_lowercase()],
        )?;
    }
    tx.execute(
        "INSERT INTO files(path,id,module,title,mtime,fm,body) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![rel, id, module, title, mtime, markdown::fm_to_json(&doc.fm).to_string(), doc.body],
    )?;
    tx.execute("INSERT INTO fts(path,title,body) VALUES(?1,?2,?3)", params![rel, title, doc.body])?;
    tx.commit()?;
    Ok(())
}

fn clear_rows(conn: &Connection, rel: &str) -> Result<()> {
    conn.execute("DELETE FROM files WHERE path=?1", [rel])?;
    conn.execute("DELETE FROM journal WHERE path=?1", [rel])?;
    conn.execute("DELETE FROM habits WHERE path=?1", [rel])?;
    conn.execute("DELETE FROM checkins WHERE src=?1", [rel])?;
    conn.execute("DELETE FROM links WHERE src=?1", [rel])?;
    conn.execute("DELETE FROM fts WHERE path=?1", [rel])?;
    Ok(())
}

pub fn remove_file(conn: &Connection, rel: &str) -> Result<bool> {
    let existed: bool = conn
        .query_row("SELECT 1 FROM files WHERE path=?1", [rel], |_| Ok(true))
        .optional()?
        .unwrap_or(false);
    clear_rows(conn, rel)?;
    Ok(existed)
}

#[derive(serde::Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanStats {
    pub files: usize,
    pub updated: usize,
    pub removed: usize,
}

/// Walk the vault and bring the index up to date (only changed files are re-read).
pub fn full_scan(conn: &Connection, root: &Path, reg: &Registry) -> Result<ScanStats> {
    let mut stats = ScanStats::default();
    let mut seen = HashSet::new();
    let walker = walkdir::WalkDir::new(root).into_iter().filter_entry(|e| {
        let name = e.file_name().to_string_lossy();
        e.depth() == 0
            || !(name.starts_with('.')
                || (e.file_type().is_dir() && (IGNORED_DIRS.contains(&name.as_ref()) || is_cache_dir(e.path()))))
    });
    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let Some(rel) = rel_path(root, entry.path()) else { continue };
        if module_for(&rel, reg).is_none() {
            continue;
        }
        stats.files += 1;
        if index_file(conn, root, &rel, reg)? {
            stats.updated += 1;
        }
        seen.insert(rel);
    }
    let known: Vec<String> = {
        let mut st = conn.prepare("SELECT path FROM files")?;
        let rows = st.query_map([], |r| r.get::<_, String>(0))?;
        rows.flatten().collect()
    };
    for p in known {
        if !seen.contains(&p) {
            remove_file(conn, &p)?;
            stats.removed += 1;
        }
    }
    Ok(stats)
}

/// Force a complete rebuild (used by Settings → Rebuild index).
pub fn rebuild(conn: &Connection, root: &Path, reg: &Registry) -> Result<ScanStats> {
    conn.execute_batch("DELETE FROM files; DELETE FROM journal; DELETE FROM habits; DELETE FROM checkins; DELETE FROM links; DELETE FROM fts;")?;
    full_scan(conn, root, reg)
}

/// Files that link to a page known by any of `keys` (stem, title, id).
pub fn backlinks(conn: &Connection, keys: &[String], exclude: &str) -> Result<Vec<(String, String, String, String)>> {
    let keys: Vec<String> = keys.iter().filter(|k| !k.is_empty()).map(|k| k.to_lowercase()).collect();
    if keys.is_empty() {
        return Ok(vec![]);
    }
    let placeholders = (0..keys.len()).map(|i| format!("?{}", i + 2)).collect::<Vec<_>>().join(",");
    let sql = format!(
        "SELECT DISTINCT f.path, f.module, f.title, f.body FROM links l JOIN files f ON f.path=l.src
         WHERE l.target_key IN ({placeholders}) AND l.src != ?1 ORDER BY f.path DESC"
    );
    let mut st = conn.prepare(&sql)?;
    let mut args: Vec<&dyn rusqlite::ToSql> = vec![&exclude];
    for k in &keys {
        args.push(k);
    }
    let rows = st.query_map(args.as_slice(), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
    Ok(rows.flatten().collect())
}

/// All files whose body links to `target` (for rename rewriting).
pub fn files_linking_to(conn: &Connection, target: &str) -> Result<Vec<PathBuf>> {
    let mut st = conn.prepare("SELECT DISTINCT src FROM links WHERE target_key=?1")?;
    let rows = st.query_map([target.to_lowercase()], |r| r.get::<_, String>(0))?;
    Ok(rows.flatten().map(PathBuf::from).collect())
}

/// Turn free text into a safe FTS5 prefix query: `foo bar` → `"foo"* "bar"*`.
pub fn fts_query(q: &str) -> Option<String> {
    let terms: Vec<String> = q
        .split_whitespace()
        .map(|t| t.chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '\'').collect::<String>())
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"*", t.replace('"', "")))
        .collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn module_routing() {
        assert_eq!(module_for("Journal/2026/12/2026-12-14.md", &Registry::default()), Some("journal".into()));
        assert_eq!(module_for("Habits/Gym.md", &Registry::default()), Some("habit".into()));
        assert_eq!(module_for("Habits/_log/2026-12.csv", &Registry::default()), Some("habit-log".into()));
        assert_eq!(module_for("Notes/idea.md", &Registry::default()), Some("note".into()));
        assert_eq!(module_for(".commonplace/settings.json", &Registry::default()), None);
        assert_eq!(module_for("Journal/.obsidian/x.md", &Registry::default()), None);
        assert_eq!(module_for("Attachments/pic.png", &Registry::default()), None);
        assert_eq!(module_for("node_modules/solid-js/README.md", &Registry::default()), None);
        assert_eq!(module_for("src-tauri/target/release/notes.md", &Registry::default()), None);
        assert_eq!(module_for("Projects/Target practice.md", &Registry::default()), Some("note".into()), "only exact folder names are ignored");
        let reg = Registry { folders: vec![("Books".into(), "books".into())] };
        assert_eq!(module_for("Books/Dune.md", &reg), Some("record:books".into()));
        assert_eq!(module_for("Books.md", &reg), Some("note".into()), "a file named like the folder is not a record");
    }

    #[test]
    fn scan_index_and_rebuild_from_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("Journal/2026/12")).unwrap();
        fs::create_dir_all(root.join("Habits/_log")).unwrap();
        fs::write(root.join("Journal/2026/12/2026-12-14.md"), "---\nmood: 4\ntags: [uni]\n---\nWent to [[Gym]] today\n").unwrap();
        fs::write(root.join("Habits/Gym.md"), "---\nid: gym\nname: Gym\nkind: check\n---\n").unwrap();
        fs::write(root.join("Habits/_log/2026-12.csv"), "date,habit,value,note\n2026-12-14,gym,1,\n").unwrap();
        let conn = open(&root.join(".commonplace/index.db")).unwrap();
        let s = full_scan(&conn, root, &Registry::default()).unwrap();
        assert_eq!((s.files, s.updated), (3, 3));
        let mood: i64 = conn.query_row("SELECT mood FROM journal WHERE date='2026-12-14'", [], |r| r.get(0)).unwrap();
        assert_eq!(mood, 4);
        let n: i64 = conn.query_row("SELECT count(*) FROM checkins", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        let bl = backlinks(&conn, &["Gym".into(), "gym".into()], "Habits/Gym.md").unwrap();
        assert_eq!(bl.len(), 1);
        // unchanged files are skipped
        assert_eq!(full_scan(&conn, root, &Registry::default()).unwrap().updated, 0);
        // deleting a file removes its rows
        fs::remove_file(root.join("Habits/_log/2026-12.csv")).unwrap();
        assert_eq!(full_scan(&conn, root, &Registry::default()).unwrap().removed, 1);
        let n: i64 = conn.query_row("SELECT count(*) FROM checkins", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
        // full-text search
        let hits: i64 = conn
            .query_row("SELECT count(*) FROM fts WHERE fts MATCH ?1", [fts_query("went gy").unwrap()], |r| r.get(0))
            .unwrap();
        assert_eq!(hits, 1);
    }
}
