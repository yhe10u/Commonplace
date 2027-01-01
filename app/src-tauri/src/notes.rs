//! Notes / Zettelkasten. Each note is `Notes/<Title>.md`; the file name is the
//! title, so links look like `[[Title]]` (Obsidian-compatible). Frontmatter:
//! `id` (timestamp, permanent), `type` (fleeting | literature | permanent | moc),
//! `tags`, `source` (literature notes), `seq` (Luhmann-style sequence, e.g. 1a2).

use crate::{journal, markdown, vault::Vault};
use anyhow::{anyhow, bail, Result};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_yaml::Value;
use std::collections::{HashMap, HashSet, VecDeque};

pub const KINDS: [&str; 5] = ["fleeting", "literature", "permanent", "moc", "login"];

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub path: String,
    pub title: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub source: String,
    /// Optional cover picture: a web address or a file in the vault.
    #[serde(default)]
    pub cover: String,
    #[serde(default)]
    pub seq: String,
    #[serde(default)]
    pub created: String,
    #[serde(default)]
    pub updated: i64,
    #[serde(default)]
    pub body: String,
    /// "" for an ordinary note, "global" when the body is encrypted.
    #[serde(default)]
    pub lock: String,
    /// False when the note is locked and the vault is not unlocked: `body` is empty then.
    #[serde(default)]
    pub readable: bool,
    /// A locked note with its own recovery key.
    #[serde(default)]
    pub recovery: bool,
    /// A note with its own password that Touch ID can open.
    #[serde(default)]
    pub bio: bool,
}

fn default_kind() -> String {
    "permanent".into()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub path: String,
    pub title: String,
    pub kind: String,
    pub tags: Vec<String>,
    pub seq: String,
    pub updated: i64,
    /// The day the note was written (YYYY-MM-DD).
    pub created: String,
    pub excerpt: String,
    pub links_in: i64,
    /// The body is encrypted: no excerpt, not searchable.
    pub locked: bool,
}

fn kind_of(fm: &serde_json::Value) -> String {
    fm.get("type").and_then(|v| v.as_str()).filter(|k| KINDS.contains(k)).unwrap_or("permanent").to_string()
}

fn tags_of(fm: &serde_json::Value) -> Vec<String> {
    match fm.get("tags") {
        Some(serde_json::Value::Array(a)) => a.iter().filter_map(|v| v.as_str().map(|s| s.trim_start_matches('#').to_string())).collect(),
        Some(serde_json::Value::String(s)) => s.split([',', ' ']).map(|t| t.trim().trim_start_matches('#').to_string()).filter(|t| !t.is_empty()).collect(),
        _ => vec![],
    }
}

fn str_of(fm: &serde_json::Value, k: &str) -> String {
    match fm.get(k) {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

/// All notes with counts of incoming links. Filtered in Rust; vaults of a few
/// thousand notes stay well under a few milliseconds.
pub fn list(v: &Vault, kind: Option<&str>, tag: Option<&str>) -> Result<Vec<NoteSummary>> {
    let db = v.db();
    let mut st = db.prepare(
        "SELECT f.path, f.title, f.fm, f.body, f.mtime,
           (SELECT count(DISTINCT l.src) FROM links l WHERE l.src != f.path AND
              (l.target_key = lower(f.title) OR (f.id IS NOT NULL AND l.target_key = lower(f.id)))) AS inbound
         FROM files f WHERE f.module = 'note' ORDER BY f.mtime DESC",
    )?;
    let rows = st.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, i64>(4)?, r.get::<_, i64>(5)?))
    })?;
    let mut out = vec![];
    for (path, title, fm, body, mtime, inbound) in rows.flatten() {
        let fm: serde_json::Value = serde_json::from_str(&fm).unwrap_or_default();
        let k = kind_of(&fm);
        let tags = tags_of(&fm);
        // a hidden title shows once its key is open
        let title = if fm.get("hide_title").and_then(|b| b.as_bool()) == Some(true) { crate::lock::readable_title(v, &path).unwrap_or(title) } else { title };
        if kind.is_some_and(|want| want != k) || tag.is_some_and(|t| !tags.iter().any(|x| x.eq_ignore_ascii_case(t))) {
            continue;
        }
        let created = Some(str_of(&fm, "created")).filter(|c| !c.is_empty()).unwrap_or_else(|| {
            chrono::DateTime::from_timestamp(mtime, 0).map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_default()
        });
        out.push(NoteSummary { path, title, kind: k, seq: str_of(&fm, "seq"), tags, updated: mtime, created, excerpt: markdown::excerpt(&body, 140), links_in: inbound, locked: !str_of(&fm, "locked").is_empty() });
    }
    Ok(out)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    #[serde(default)]
    pub query: String,
    /// Written on or after this day (YYYY-MM-DD).
    pub from: Option<String>,
    pub to: Option<String>,
    /// Notes must carry every one of these tags.
    #[serde(default)]
    pub tags: Vec<String>,
    pub kind: Option<String>,
}

/// Notes matching words, the days they were written, tags and type. Newest
/// first, or best match first when searching words; then `excerpt` is a
/// «marked» snippet.
pub fn find(v: &Vault, f: &Filter) -> Result<Vec<NoteSummary>> {
    let mut all = list(v, f.kind.as_deref(), None)?;
    all.retain(|n| {
        f.from.as_deref().is_none_or(|d| n.created.as_str() >= d)
            && f.to.as_deref().is_none_or(|d| n.created.as_str() <= d)
            && f.tags.iter().all(|t| n.tags.iter().any(|x| x.eq_ignore_ascii_case(t)))
    });
    if f.query.trim().is_empty() {
        return Ok(all);
    }
    let hits = journal::search(v, &f.query, Some("note"), 1000)?;
    let mut by_path: HashMap<String, NoteSummary> = all.into_iter().map(|n| (n.path.clone(), n)).collect();
    Ok(hits
        .into_iter()
        .filter_map(|h| by_path.remove(&h.path).map(|n| NoteSummary { excerpt: h.snippet, ..n }))
        .collect())
}

/// Every tag used in notes with how many notes carry it, most used first.
pub fn tags(v: &Vault) -> Result<Vec<(String, i64)>> {
    let mut count: HashMap<String, (String, i64)> = HashMap::new();
    for n in list(v, None, None)? {
        for t in n.tags {
            count.entry(t.to_lowercase()).or_insert((t, 0)).1 += 1;
        }
    }
    let mut out: Vec<(String, i64)> = count.into_values().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase())));
    Ok(out)
}

pub fn get(v: &Vault, path: &str) -> Result<Note> {
    let src = v.load(path).ok_or_else(|| anyhow!("Note not found: {path}"))?;
    let doc = markdown::parse(&src);
    let fm = markdown::fm_to_json(&doc.fm);
    let updated = v.db().query_row("SELECT mtime FROM files WHERE path=?1", [path], |r| r.get(0)).unwrap_or(0);
    let (body, readable) = crate::lock::read_body(&doc);
    let (lock, recovery, bio) = crate::lock::describe(&doc);
    Ok(Note {
        id: str_of(&fm, "id"),
        path: path.into(),
        title: crate::lock::title_of(&doc).unwrap_or_else(|| markdown::get_str(&doc.fm, "title").unwrap_or_else(|| journal::stem(path))),
        kind: kind_of(&fm),
        tags: tags_of(&fm),
        source: str_of(&fm, "source"),
        cover: str_of(&fm, "cover"),
        seq: str_of(&fm, "seq"),
        created: str_of(&fm, "created"),
        updated,
        body,
        lock,
        readable,
        recovery,
        bio,
    })
}

/// A note id: the time to the second, with "-2", "-3"… when several are made within it.
pub fn now_id() -> String {
    static LAST: std::sync::Mutex<(String, u32)> = std::sync::Mutex::new((String::new(), 0));
    let now = chrono::Local::now().format("%Y%m%d%H%M%S").to_string();
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    // (a clock set back must not hand out an earlier second's ids again)
    if now > last.0 {
        *last = (now.clone(), 1);
        now
    } else {
        last.1 += 1;
        format!("{}-{}", last.0, last.1)
    }
}

/// A free `Notes/<folder>/<title>.md` path, adding " 2", " 3"… if the name is
/// taken. Names stay unique across every folder, so `[[Title]]` links never
/// become ambiguous.
pub(crate) fn free_path(v: &Vault, title: &str, except: Option<&str>, folder: &str) -> String {
    let base = markdown::safe_filename(title);
    let taken: HashSet<String> = {
        let db = v.db();
        let st = db.prepare("SELECT path FROM files WHERE module = 'note'");
        match st {
            Ok(mut st) => st
                .query_map([], |r| r.get::<_, String>(0))
                .map(|rows| rows.flatten().filter(|p| except != Some(p.as_str())).map(|p| journal::stem(&p).to_lowercase()).collect())
                .unwrap_or_default(),
            Err(_) => HashSet::new(),
        }
    };
    let dir = if folder.is_empty() { "Notes".to_string() } else { format!("Notes/{folder}") };
    let mut n = 1;
    loop {
        let name = if n == 1 { base.clone() } else { format!("{base} {n}") };
        let rel = format!("{dir}/{name}.md");
        // a change of capitals only is still this note's own file
        if except.is_some_and(|e| e == rel || v.same_file(e, &rel)) || (!v.abs(&rel).exists() && !taken.contains(&name.to_lowercase())) {
            return rel;
        }
        n += 1;
    }
}

// ---------- folders (shared with collections: see folders.rs) ----------

pub fn clean_folder(folder: &str) -> Result<String> {
    crate::folders::clean(folder)
}

/// The folder a note lives in, relative to `Notes/` ("" for the top level).
pub fn folder_of(path: &str) -> String {
    crate::folders::of("Notes", path)
}

/// Every folder under `Notes/`, empty ones included, sorted.
pub fn folders(v: &Vault) -> Result<Vec<String>> {
    crate::folders::list(v, "Notes")
}

pub fn folder_create(v: &Vault, folder: &str) -> Result<String> {
    crate::folders::create(v, "Notes", folder)
}

pub fn folder_rename(v: &Vault, folder: &str, name: &str) -> Result<String> {
    crate::folders::rename(v, "Notes", folder, name)
}

pub fn folder_delete(v: &Vault, folder: &str) -> Result<()> {
    crate::folders::delete(v, "Notes", folder)
}

/// Move a note into a folder ("" for the top level). The title stays the same.
pub fn move_note(v: &Vault, path: &str, folder: &str) -> Result<String> {
    crate::folders::move_file(v, "Notes", path, folder).map_err(|e| {
        let m = e.to_string();
        if m.contains("no longer exists") { anyhow::anyhow!("This note no longer exists on disk") }
        else if m.contains("already in that folder") { anyhow::anyhow!("A note with that name is already in that folder") }
        else { e }
    })
}

fn write_note(v: &Vault, rel: &str, n: &Note) -> Result<()> {
    let mut doc = v.read(rel).map(|s| markdown::parse(&s)).unwrap_or_default();
    let fm = &mut doc.fm;
    if markdown::get(fm, "id").is_none() {
        markdown::set(fm, "id", Value::String(if n.id.is_empty() { now_id() } else { n.id.clone() }));
    }
    markdown::set(fm, "title", Value::Null); // the file name is the title
    markdown::set(fm, "type", Value::String(if KINDS.contains(&n.kind.as_str()) { n.kind.clone() } else { default_kind() }));
    markdown::set(fm, "tags", markdown::list_val(&n.tags));
    markdown::set(fm, "source", markdown::str_val(n.source.trim()));
    markdown::set(fm, "cover", markdown::str_val(n.cover.trim()));
    markdown::set(fm, "seq", markdown::str_val(n.seq.trim()));
    if markdown::get(fm, "created").is_none() {
        let created = if n.created.is_empty() { markdown::today() } else { n.created.clone() };
        markdown::set(fm, "created", Value::String(created));
    }
    if crate::seal::Sealed::looks_sealed(&doc.body) {
        // a locked note stays locked: the new text is sealed under the same key
        doc.body = crate::lock::seal_for_save(&doc, &n.body)?;
        return v.write_unchecked(rel, &markdown::render(&doc));
    }
    doc.body = n.body.clone();
    v.write(rel, &markdown::render(&doc))
}

pub fn create(v: &Vault, title: &str, kind: &str, body: &str, seq: &str) -> Result<Note> {
    create_in(v, "", title, kind, body, seq)
}

/// Create a note inside a folder under `Notes/` ("" for the top level).
pub fn create_in(v: &Vault, folder: &str, title: &str, kind: &str, body: &str, seq: &str) -> Result<Note> {
    let folder = clean_folder(folder)?;
    let title = title.trim();
    let title = if title.is_empty() { format!("Note {}", chrono::Local::now().format("%Y-%m-%d %H%M")) } else { title.to_string() };
    let rel = free_path(v, &title, None, &folder);
    write_note(v, &rel, &Note { title, kind: kind.into(), body: body.into(), seq: seq.into(), ..Default::default() })?;
    get(v, &rel)
}

/// Save edits. A new title renames the file and rewrites every `[[old title]]`.
pub fn save(v: &Vault, n: &Note) -> Result<Note> {
    if !v.abs(&n.path).exists() {
        bail!("This note no longer exists on disk");
    }
    if !crate::lock::can_write(v, &n.path) {
        bail!("This note is locked. Unlock it first.");
    }
    if crate::lock::is_hidden_file(v, &n.path) {
        // the file name is just an id: a new title is sealed inside the note instead of renaming it
        write_note(v, &n.path, n)?;
        crate::lock::set_hidden_title(v, &n.path, n.title.trim())?;
        return get(v, &n.path);
    }
    let old_title = journal::stem(&n.path);
    let new_title = n.title.trim();
    let mut rel = n.path.clone();
    if !new_title.is_empty() && markdown::safe_filename(new_title) != old_title {
        rel = free_path(v, new_title, Some(&n.path), &folder_of(&n.path));
        v.rename(&n.path, &rel)?;
    }
    write_note(v, &rel, n)?;
    let final_title = journal::stem(&rel);
    if final_title != old_title {
        v.rewrite_links(&old_title, &final_title, &rel)?;
        // links inside locked notes can only be updated while those notes are open
        crate::lock::rewrite_open_links(v, &old_title, &final_title, &rel)?;
    }
    get(v, &rel)
}

pub fn delete(v: &Vault, path: &str) -> Result<()> {
    v.remove_to_trash(path)
}

// ---------- links ----------

/// Every key a page can be linked by: file name, title and id (lowercase).
fn keys_for(v: &Vault, path: &str) -> Vec<String> {
    let mut keys = vec![journal::stem(path).to_lowercase()];
    if let Ok((title, id)) = v.db().query_row(
        "SELECT title, COALESCE(id,'') FROM files WHERE path=?1",
        [path],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    ) {
        for k in [title, id] {
            let k = k.to_lowercase();
            if !k.is_empty() && !keys.contains(&k) {
                keys.push(k);
            }
        }
    }
    keys
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mention {
    pub path: String,
    pub module: String,
    pub title: String,
    pub snippet: String,
}

/// Pages that mention this note's title in plain text without linking to it.
pub fn unlinked_mentions(v: &Vault, path: &str) -> Result<Vec<Mention>> {
    let title = journal::stem(path);
    let words: Vec<String> = title
        .split_whitespace()
        .map(|w| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>())
        .filter(|w| !w.is_empty())
        .collect();
    if words.is_empty() || title.chars().count() < 3 {
        return Ok(vec![]);
    }
    let phrase = format!("body : \"{}\"", words.join(" "));
    let keys = keys_for(v, path);
    let linked: HashSet<String> = {
        let db = v.db();
        let mut st = db.prepare("SELECT DISTINCT src FROM links WHERE target_key = ?1")?;
        let mut set = HashSet::new();
        for k in &keys {
            set.extend(st.query_map([k], |r| r.get::<_, String>(0))?.flatten());
        }
        set
    };
    let db = v.db();
    let mut st = db.prepare(
        "SELECT fts.path, f.module, f.title, snippet(fts, 2, '«', '»', '…', 12)
         FROM fts JOIN files f ON f.path = fts.path
         WHERE fts MATCH ?1 AND fts.path != ?2 AND (f.module IN ('journal','note','habit') OR f.module LIKE 'record:%') LIMIT 50",
    )?;
    let rows = st.query_map(params![phrase, path], |r| {
        Ok(Mention { path: r.get(0)?, module: r.get(1)?, title: r.get(2)?, snippet: r.get(3)? })
    })?;
    Ok(rows.flatten().filter(|m| !linked.contains(&m.path)).collect())
}

/// Turn the first plain-text mention of `title` in `src` into `[[title]]`.
pub fn link_mention(v: &Vault, src: &str, title: &str) -> Result<bool> {
    let text = v.read(src).ok_or_else(|| anyhow!("File not found: {src}"))?;
    let mut doc = markdown::parse(&text);
    match link_first_mention(&doc.body, title) {
        Some(body) => {
            doc.body = body;
            v.write(src, &markdown::render(&doc))?;
            Ok(true)
        }
        None => Ok(false),
    }
}

/// Pure helper: wrap the first case-insensitive whole-word match outside `[[...]]`.
pub fn link_first_mention(body: &str, title: &str) -> Option<String> {
    let lower = body.to_lowercase();
    let needle = title.to_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find(&needle).map(|i| i + from) {
        let end = i + needle.len();
        let before = lower[..i].chars().last();
        let after = lower[end..].chars().next();
        let word_edge = !before.is_some_and(|c| c.is_alphanumeric()) && !after.is_some_and(|c| c.is_alphanumeric());
        let inside_link = lower[..i].rfind("[[").is_some_and(|o| lower[..i].rfind("]]").is_none_or(|c| c < o));
        // never write into a private toggle's ciphertext
        let sealed = body.is_char_boundary(i) && markdown::is_sealed_line(&body[body[..i].rfind('\n').map_or(0, |n| n + 1)..].lines().next().unwrap_or(""));
        if word_edge && !inside_link && !sealed && body.is_char_boundary(i) && body.is_char_boundary(end) {
            let found = &body[i..end];
            let link = if found == title { format!("[[{title}]]") } else { format!("[[{title}|{found}]]") };
            return Some(format!("{}{}{}", &body[..i], link, &body[end..]));
        }
        from = end;
    }
    None
}

// ---------- graph ----------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub path: String,
    pub title: String,
    pub module: String,
    pub kind: String,
    pub depth: u32,
    /// When the page began: a journal day, a note's `created`, else when the file was last saved (YYYY-MM-DD).
    pub date: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Graph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<(String, String)>,
}

/// Notes, journal days and habits within `depth` links of `center` (either direction).
pub fn graph(v: &Vault, center: &str, depth: u32, max_nodes: usize) -> Result<Graph> {
    let db = v.db();
    let mut files: HashMap<String, (String, String, String)> = HashMap::new(); // path → (title, module, kind)
    let mut by_key: HashMap<String, String> = HashMap::new();
    {
        let mut st = db.prepare("SELECT path, title, module, COALESCE(id,''), fm FROM files WHERE module IN ('note','journal','habit') OR module LIKE 'record:%'")?;
        for (path, title, module, id, fm) in st
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?)))?
            .flatten()
        {
            let fm: serde_json::Value = serde_json::from_str(&fm).unwrap_or_default();
            for k in [journal::stem(&path), title.clone(), id] {
                if !k.is_empty() {
                    by_key.entry(k.to_lowercase()).or_insert_with(|| path.clone());
                }
            }
            // journal days are labelled by date: titles repeat, dates do not
            let label = if module == "journal" { journal::stem(&path) } else { title };
            let kind = if module == "note" { kind_of(&fm) } else if module.starts_with("record:") { "record".into() } else { module.clone() };
            files.insert(path, (label, module, kind));
        }
    }
    let mut adj: HashMap<String, HashSet<String>> = HashMap::new();
    {
        let mut st = db.prepare("SELECT src, target_key FROM links")?;
        for (src, key) in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.flatten() {
            if let Some(dst) = by_key.get(&key) {
                if *dst != src && files.contains_key(&src) {
                    adj.entry(src.clone()).or_default().insert(dst.clone());
                    adj.entry(dst.clone()).or_default().insert(src);
                }
            }
        }
    }
    let mut seen: HashMap<String, u32> = HashMap::from([(center.to_string(), 0)]);
    let mut queue = VecDeque::from([center.to_string()]);
    while let Some(p) = queue.pop_front() {
        let d = seen[&p];
        if d >= depth {
            continue;
        }
        let mut next: Vec<&String> = adj.get(&p).map(|s| s.iter().collect()).unwrap_or_default();
        next.sort();
        for n in next {
            if seen.len() >= max_nodes {
                break;
            }
            if !seen.contains_key(n) {
                seen.insert(n.clone(), d + 1);
                queue.push_back(n.clone());
            }
        }
    }
    let nodes: Vec<GraphNode> = seen
        .iter()
        .filter_map(|(p, d)| {
            let (title, module, kind) = files.get(p)?.clone();
            Some(GraphNode { path: p.clone(), title, module, kind, depth: *d, date: String::new() })
        })
        .collect();
    let present: HashSet<&String> = nodes.iter().map(|n| &n.path).collect();
    let mut edges = vec![];
    for n in &nodes {
        for m in adj.get(&n.path).into_iter().flatten() {
            if present.contains(m) && n.path < *m {
                edges.push((n.path.clone(), m.clone()));
            }
        }
    }
    Ok(Graph { nodes, edges })
}

/// The whole vault's link graph. `include` picks node types: notes, journal,
/// habits, records. Capped at `max_nodes`, keeping the best-connected pages.
pub fn graph_all(v: &Vault, include: &[String], max_nodes: usize) -> Result<Graph> {
    let want = |module: &str| {
        let kind = if module == "note" { "notes" } else if module == "journal" { "journal" } else if module == "habit" { "habits" } else if module.starts_with("record:") { "records" } else { "" };
        include.iter().any(|i| i == kind)
    };
    let db = v.db();
    let mut files: HashMap<String, (String, String, String, String)> = HashMap::new();
    let mut by_key: HashMap<String, String> = HashMap::new();
    {
        let mut st = db.prepare("SELECT path, title, module, COALESCE(id,''), fm, mtime FROM files WHERE module IN ('note','journal','habit') OR module LIKE 'record:%'")?;
        for (path, title, module, id, fm, mtime) in st
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, i64>(5)?)))?
            .flatten()
        {
            for k in [journal::stem(&path), title.clone(), id] {
                if !k.is_empty() {
                    by_key.entry(k.to_lowercase()).or_insert_with(|| path.clone());
                }
            }
            if !want(&module) {
                continue;
            }
            let fm: serde_json::Value = serde_json::from_str(&fm).unwrap_or_default();
            let label = if module == "journal" { journal::stem(&path) } else { title };
            let kind = if module == "note" { kind_of(&fm) } else if module.starts_with("record:") { "record".into() } else { module.clone() };
            let created = str_of(&fm, "created");
            let date = if module == "journal" {
                journal::stem(&path)
            } else if created.len() >= 10 {
                created[..10].to_string()
            } else {
                chrono::DateTime::from_timestamp(mtime, 0).map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_default()
            };
            files.insert(path, (label, module, kind, date));
        }
    }
    let mut edges: HashSet<(String, String)> = HashSet::new();
    {
        let mut st = db.prepare("SELECT src, target_key FROM links")?;
        for (src, key) in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.flatten() {
            if let Some(dst) = by_key.get(&key) {
                if *dst != src && files.contains_key(&src) && files.contains_key(dst) {
                    let (a, b) = if src < *dst { (src.clone(), dst.clone()) } else { (dst.clone(), src.clone()) };
                    edges.insert((a, b));
                }
            }
        }
    }
    let mut degree: HashMap<&String, usize> = HashMap::new();
    for (a, b) in &edges {
        *degree.entry(a).or_default() += 1;
        *degree.entry(b).or_default() += 1;
    }
    let mut keep: Vec<&String> = files.keys().collect();
    keep.sort_by(|a, b| degree.get(b).unwrap_or(&0).cmp(degree.get(a).unwrap_or(&0)).then(a.cmp(b)));
    keep.truncate(max_nodes);
    let kept: HashSet<&String> = keep.iter().copied().collect();
    let nodes = keep
        .iter()
        .map(|p| {
            let (title, module, kind, date) = files[*p].clone();
            GraphNode { path: (*p).clone(), title, module, kind, depth: *degree.get(p).unwrap_or(&0) as u32, date }
        })
        .collect();
    let edges = edges.into_iter().filter(|(a, b)| kept.contains(a) && kept.contains(b)).collect();
    Ok(Graph { nodes, edges })
}

// ---------- embeds & block links ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PagePart {
    pub path: String,
    pub title: String,
    pub module: String,
    /// The whole body, one section (`#Heading`) or one paragraph (`#^block-id`).
    pub text: String,
    pub found: bool,
}

/// Split `Note#^id` / `Note#Heading` into the page name and the part.
pub fn split_target(target: &str) -> (String, Option<String>) {
    match target.split_once('#') {
        Some((p, a)) => (p.trim().to_string(), Some(a.trim().to_string()).filter(|a| !a.is_empty())),
        None => (target.trim().to_string(), None),
    }
}

/// The text of one paragraph ending in `^id`, or one heading's section.
pub fn extract_part(body: &str, anchor: &str) -> Option<String> {
    let lines: Vec<&str> = body.lines().collect();
    if let Some(id) = anchor.strip_prefix('^') {
        let marker = format!("^{id}");
        let i = lines.iter().position(|l| l.trim_end().ends_with(&marker))?;
        // the paragraph: back up to the previous blank line or heading
        let mut start = i;
        while start > 0 && !lines[start - 1].trim().is_empty() && !lines[start - 1].starts_with('#') && !lines[i].trim_start().starts_with('-') {
            start -= 1;
        }
        let text = lines[start..=i].join("\n");
        return Some(text.trim_end().trim_end_matches(&marker).trim_end().to_string());
    }
    let want = anchor.to_lowercase();
    let i = lines.iter().position(|l| l.starts_with('#') && l.trim_start_matches('#').trim().to_lowercase() == want)?;
    let level = lines[i].chars().take_while(|c| *c == '#').count();
    let end = lines[i + 1..]
        .iter()
        .position(|l| l.starts_with('#') && l.chars().take_while(|c| *c == '#').count() <= level)
        .map_or(lines.len(), |p| i + 1 + p);
    Some(lines[i..end].join("\n").trim().to_string())
}

/// Resolve `[[target]]` (with an optional #part) to text, for embeds.
pub fn page_part(v: &Vault, target: &str) -> Result<PagePart> {
    let (name, anchor) = split_target(target);
    let path = if journal::parse_date(&name).is_ok() {
        journal::path_for(journal::parse_date(&name)?)
    } else {
        v.db()
            .query_row(
                "SELECT path FROM files WHERE module NOT IN ('habit-log') AND (lower(title)=lower(?1) OR lower(id)=lower(?1) OR lower(path) LIKE '%/' || lower(?1) || '.md')
                 ORDER BY CASE module WHEN 'note' THEN 0 ELSE 1 END LIMIT 1",
                [&name],
                |r| r.get::<_, String>(0),
            )
            .map_err(|_| anyhow!("No page called “{name}”"))?
    };
    let src = v.read(&path).ok_or_else(|| anyhow!("No page called “{name}”"))?;
    let body = markdown::redact_private(&markdown::parse(&src).body).into_owned();
    let module = v.db().query_row("SELECT module FROM files WHERE path=?1", [&path], |r| r.get::<_, String>(0)).unwrap_or_default();
    let (text, found) = match &anchor {
        Some(a) => match extract_part(&body, a) {
            Some(t) => (t, true),
            None => (String::new(), false),
        },
        None => (body.trim_end().chars().take(4000).collect(), true),
    };
    Ok(PagePart { title: name, path, module, text, found })
}

/// Pages that share distinctive words with this one but aren't linked to it.
pub fn related(v: &Vault, path: &str) -> Result<Vec<NoteSummary>> {
    const STOP: &[&str] = &["about", "after", "again", "because", "being", "could", "doesn", "every", "first", "their", "there", "these", "thing", "things", "think", "those", "through", "today", "where", "which", "while", "would", "really", "should", "something", "still", "other", "without", "before", "never", "always", "making", "notes", "being"];
    let src = v.read(path).ok_or_else(|| anyhow!("Not found"))?;
    let body = markdown::redact_private(&markdown::parse(&src).body).to_lowercase();
    let mut freq: HashMap<String, usize> = HashMap::new();
    for w in body.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 5 && !STOP.contains(w) && !w.chars().all(|c| c.is_ascii_digit())) {
        *freq.entry(w.to_string()).or_default() += 1;
    }
    let mut words: Vec<(String, usize)> = freq.into_iter().collect();
    words.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let terms: Vec<String> = words.into_iter().take(8).map(|(w, _)| format!("\"{w}\"")).collect();
    if terms.is_empty() {
        return Ok(vec![]);
    }
    // already connected either way
    let mut connected: HashSet<String> = HashSet::from([path.to_string()]);
    let keys = keys_for(v, path); // takes the database lock itself; get it before locking below
    {
        let db = v.db();
        let mut st = db.prepare("SELECT DISTINCT src FROM links WHERE target_key = ?1")?;
        for k in &keys {
            connected.extend(st.query_map([k], |r| r.get::<_, String>(0))?.flatten());
        }
        let mut out = db.prepare("SELECT target_key FROM links WHERE src = ?1")?;
        let targets: Vec<String> = out.query_map([path], |r| r.get::<_, String>(0))?.flatten().collect();
        let mut f = db.prepare("SELECT path FROM files WHERE lower(title)=?1 OR lower(path) LIKE '%/' || ?1 || '.md'")?;
        for t in targets {
            connected.extend(f.query_map([&t], |r| r.get::<_, String>(0))?.flatten());
        }
    }
    let db = v.db();
    let mut st = db.prepare(
        "SELECT f.path, f.title, f.module, f.fm, f.body, f.mtime FROM fts JOIN files f ON f.path = fts.path
         WHERE fts MATCH ?1 AND (f.module IN ('note','journal') OR f.module LIKE 'record:%') ORDER BY rank LIMIT 30",
    )?;
    let rows = st.query_map([terms.join(" OR ")], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, i64>(5)?))
    })?;
    Ok(rows
        .flatten()
        .filter(|(p, ..)| !connected.contains(p))
        .take(6)
        .map(|(p, title, module, fm, body, mtime)| {
            let fm: serde_json::Value = serde_json::from_str(&fm).unwrap_or_default();
            NoteSummary {
                title: if module == "journal" { format!("{} {}", journal::stem(&p), title).trim().to_string() } else { title },
                kind: if module == "note" { kind_of(&fm) } else if module == "journal" { "journal".into() } else { "record".into() },
                tags: tags_of(&fm),
                seq: String::new(),
                updated: mtime,
                created: str_of(&fm, "created"),
                excerpt: markdown::excerpt(&body, 100),
                links_in: 0,
                locked: !str_of(&fm, "locked").is_empty(),
                path: p,
            }
        })
        .collect())
}

// ---------- sequences (Luhmann-style folgezettel) ----------

/// Next child id under `parent`: "1" → "1a", "1a" → "1a1", given existing ids.
pub fn next_child_seq(parent: &str, existing: &[String]) -> String {
    let ends_with_digit = parent.chars().last().is_some_and(|c| c.is_ascii_digit());
    let children: Vec<&str> = existing
        .iter()
        .filter_map(|s| s.strip_prefix(parent))
        .filter(|rest| {
            !rest.is_empty()
                && if ends_with_digit { rest.chars().all(|c| c.is_ascii_lowercase()) } else { rest.chars().all(|c| c.is_ascii_digit()) }
        })
        .collect();
    if ends_with_digit {
        // letters: a..z, then aa, ab…
        let n = children.len();
        let suffix = if n < 26 { ((b'a' + n as u8) as char).to_string() } else { format!("z{}", n - 25) };
        format!("{parent}{suffix}")
    } else {
        let max = children.iter().filter_map(|c| c.parse::<u32>().ok()).max().unwrap_or(0);
        format!("{parent}{}", max + 1)
    }
}

fn all_seqs(v: &Vault) -> Result<Vec<String>> {
    Ok(list(v, None, None)?.into_iter().map(|n| n.seq).filter(|s| !s.is_empty()).collect())
}

/// Create a note that continues `parent`'s train of thought. Gives the parent a
/// top-level sequence number first if it has none.
pub fn continue_from(v: &Vault, parent_path: &str, title: &str) -> Result<Note> {
    let mut parent = get(v, parent_path)?;
    let seqs = all_seqs(v)?;
    if parent.seq.is_empty() {
        let top = seqs.iter().filter_map(|s| s.parse::<u32>().ok()).max().unwrap_or(0);
        parent.seq = (top + 1).to_string();
        parent = save(v, &parent)?;
    }
    let seq = next_child_seq(&parent.seq, &all_seqs(v)?);
    create_in(v, &folder_of(&parent.path), title, "permanent", &format!("Continues [[{}]].\n\n", parent.title), &seq)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sequence {
    pub parent: Option<NoteSummary>,
    pub children: Vec<NoteSummary>,
}

pub fn sequence(v: &Vault, path: &str) -> Result<Sequence> {
    let me = get(v, path)?;
    if me.seq.is_empty() {
        return Ok(Sequence { parent: None, children: vec![] });
    }
    let all = list(v, None, None)?;
    let parent_seq = parent_of(&me.seq);
    let parent = parent_seq.and_then(|ps| all.iter().find(|n| n.seq == ps).cloned());
    let mut children: Vec<NoteSummary> = all.into_iter().filter(|n| parent_of(&n.seq).as_deref() == Some(me.seq.as_str())).collect();
    children.sort_by(|a, b| a.seq.cmp(&b.seq));
    Ok(Sequence { parent, children })
}

/// "1a2" → "1a", "1a" → "1", "1" → None.
pub fn parent_of(seq: &str) -> Option<String> {
    let last_is_digit = seq.chars().last()?.is_ascii_digit();
    let cut = seq.trim_end_matches(|c: char| c.is_ascii_digit() == last_is_digit && c.is_ascii_alphanumeric());
    (!cut.is_empty()).then(|| cut.to_string())
}

// ---------- misc ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub total: usize,
    pub by_kind: HashMap<String, usize>,
    pub tags: Vec<(String, usize)>,
}

pub fn counts(v: &Vault) -> Result<Counts> {
    let all = list(v, None, None)?;
    let mut by_kind = HashMap::new();
    let mut tags: HashMap<String, usize> = HashMap::new();
    for n in &all {
        *by_kind.entry(n.kind.clone()).or_insert(0) += 1;
        for t in &n.tags {
            *tags.entry(t.to_lowercase()).or_insert(0) += 1;
        }
    }
    let mut tags: Vec<_> = tags.into_iter().collect();
    tags.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    Ok(Counts { total: all.len(), by_kind, tags })
}

/// A random non-fleeting note, for resurfacing old ideas.
pub fn random(v: &Vault) -> Result<Option<NoteSummary>> {
    let all: Vec<NoteSummary> = list(v, None, None)?.into_iter().filter(|n| n.kind != "fleeting" && n.kind != "login").collect();
    if all.is_empty() {
        return Ok(None);
    }
    let i = (chrono::Local::now().timestamp_nanos_opt().unwrap_or(0).unsigned_abs() as usize) % all.len();
    Ok(Some(all[i].clone()))
}

#[allow(dead_code)]
pub fn reindex(v: &Vault) -> Result<()> {
    v.reload_modules().map(|_| ())
}

#[cfg(test)]
mod tests {
    #[test]
    fn find_filters_notes_by_words_days_tags_and_type() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let mk = |title: &str, kind: &str, created: &str, tags: &[&str], body: &str| {
            write_note(&v, &format!("Notes/{title}.md"), &Note {
                title: title.into(), kind: kind.into(), created: created.into(), body: body.into(),
                tags: tags.iter().map(|s| s.to_string()).collect(), ..Default::default()
            }).unwrap();
        };
        mk("Habits compound", "permanent", "2025-02-01", &["habits"], "Small daily actions add up.");
        mk("Atomic Habits", "literature", "2026-03-04", &["habits", "Books"], "Notes on the book about small actions.");
        mk("Rain", "fleeting", "2026-03-20", &[], "It rained.");
        let f = |q: &str, from: Option<&str>, tags: &[&str], kind: Option<&str>| {
            let mut r: Vec<String> = find(&v, &Filter {
                query: q.into(), from: from.map(String::from), to: None,
                tags: tags.iter().map(|s| s.to_string()).collect(), kind: kind.map(String::from),
            }).unwrap().into_iter().map(|n| n.title).collect();
            r.sort();
            r
        };
        assert_eq!(f("", None, &["habits"], None), ["Atomic Habits", "Habits compound"]);
        assert_eq!(f("", Some("2026-01-01"), &[], None), ["Atomic Habits", "Rain"]);
        assert_eq!(f("", None, &["books", "HABITS"], None), ["Atomic Habits"]);
        assert_eq!(f("small", None, &[], Some("permanent")), ["Habits compound"]);
        assert_eq!(tags(&v).unwrap()[0], ("habits".to_string(), 2));
    }

    use super::*;

    #[test]
    fn any_note_can_have_a_cover() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let mut n = create(&v, "Rain", "fleeting", "It rained.", "").unwrap();
        assert_eq!(n.cover, "");
        n.cover = " https://example.com/rain.jpg ".into();
        let n = save(&v, &n).unwrap();
        assert_eq!(get(&v, &n.path).unwrap().cover, "https://example.com/rain.jpg");
        let mut n = get(&v, &n.path).unwrap();
        n.cover = String::new();
        save(&v, &n).unwrap();
        assert_eq!(get(&v, &n.path).unwrap().cover, "");
    }

    #[test]
    fn luhmann_sequences() {
        let ex: Vec<String> = ["1", "1a", "1b", "1a1", "2"].iter().map(|s| s.to_string()).collect();
        assert_eq!(next_child_seq("1", &ex), "1c");
        assert_eq!(next_child_seq("1a", &ex), "1a2");
        assert_eq!(next_child_seq("2", &ex), "2a");
        assert_eq!(next_child_seq("1a1", &ex), "1a1a");
        assert_eq!(parent_of("1a2").as_deref(), Some("1a"));
        assert_eq!(parent_of("1a").as_deref(), Some("1"));
        assert_eq!(parent_of("12b").as_deref(), Some("12"));
        assert_eq!(parent_of("1"), None);
    }

    #[test]
    fn block_and_heading_parts() {
        let body = "Intro line.\n\n## Method\nStep one.\nStep two. ^abc123\n\n### Detail\nInner.\n\n## Results\nGood.";
        assert_eq!(extract_part(body, "^abc123").unwrap(), "Step one.\nStep two.");
        assert_eq!(extract_part(body, "Method").unwrap(), "## Method\nStep one.\nStep two. ^abc123\n\n### Detail\nInner.");
        assert!(extract_part(body, "^nope").is_none());
        assert_eq!(split_target("Atomic notes#^x1"), ("Atomic notes".to_string(), Some("^x1".to_string())));
    }

    #[test]
    fn link_first_plain_mention() {
        let body = "See [[Spaced repetition]] and spaced repetition works. Spaced repetitions too.";
        let out = link_first_mention(body, "Spaced repetition").unwrap();
        assert_eq!(out, "See [[Spaced repetition]] and [[Spaced repetition|spaced repetition]] works. Spaced repetitions too.");
        assert!(link_first_mention("nothing here", "Zettel").is_none());
        assert!(link_first_mention("Zettelkasten", "Zettel").is_none(), "whole words only");
    }

    #[test]
    fn folders_nest_rename_move_and_delete() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        assert_eq!(folder_create(&v, "Work").unwrap(), "Work");
        assert_eq!(folder_create(&v, "Work/Clients").unwrap(), "Work/Clients");
        assert!(folder_create(&v, "../escape").is_err());
        assert_eq!(folders(&v).unwrap(), vec!["Work", "Work/Clients"]);

        let a = create_in(&v, "Work/Clients", "Acme brief", "permanent", "See [[Plan]].", "").unwrap();
        assert_eq!(a.path, "Notes/Work/Clients/Acme brief.md");
        let p = create(&v, "Plan", "permanent", "", "").unwrap();
        // titles stay unique across folders, so links never become ambiguous
        assert_eq!(create_in(&v, "Work", "Plan", "permanent", "", "").unwrap().path, "Notes/Work/Plan 2.md");
        // notes in folders are still notes, and still linkable
        assert!(list(&v, None, None).unwrap().iter().any(|n| n.path == a.path));
        let bl = crate::index::backlinks(&v.db(), &["plan".into()], &p.path).unwrap();
        assert_eq!(bl.len(), 1);

        // renaming the folder moves the notes and keeps the index right
        assert_eq!(folder_rename(&v, "Work", "Job").unwrap(), "Job");
        assert!(v.abs("Notes/Job/Clients/Acme brief.md").exists());
        assert!(list(&v, None, None).unwrap().iter().any(|n| n.path == "Notes/Job/Clients/Acme brief.md"));
        assert!(!list(&v, None, None).unwrap().iter().any(|n| n.path.starts_with("Notes/Work/")));
        assert_eq!(folder_rename(&v, "Job", "job").unwrap(), "job", "a change of case works on macOS");

        // moving a note keeps its title, so links still work
        let moved = move_note(&v, &p.path, "job").unwrap();
        assert_eq!(moved, "Notes/job/Plan.md");
        assert_eq!(get(&v, &moved).unwrap().title, "Plan");

        // renaming a note keeps it in its folder
        let mut n = get(&v, "Notes/job/Clients/Acme brief.md").unwrap();
        n.title = "Acme proposal".into();
        assert_eq!(save(&v, &n).unwrap().path, "Notes/job/Clients/Acme proposal.md");

        // deleting a folder moves what is inside up one level; nothing is lost
        folder_delete(&v, "job/Clients").unwrap();
        assert!(v.abs("Notes/job/Acme proposal.md").exists());
        folder_delete(&v, "job").unwrap();
        assert!(v.abs("Notes/Acme proposal.md").exists() && v.abs("Notes/Plan.md").exists() && v.abs("Notes/Plan 2.md").exists());
        assert!(folders(&v).unwrap().is_empty());
        assert_eq!(list(&v, None, None).unwrap().len(), 3);
    }

    #[test]
    fn notes_end_to_end() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let a = create(&v, "Atomic notes", "permanent", "One idea per note.", "").unwrap();
        assert_eq!(a.path, "Notes/Atomic notes.md");
        assert!(a.id.split('-').next().unwrap().len() == 14, "the time to the second");
        let b = create(&v, "Linking", "permanent", "Builds on [[Atomic notes]]. Also about the zettelkasten method.", "").unwrap();
        let c = create(&v, "Zettelkasten method", "moc", "Index.", "").unwrap();
        create(&v, "quick thought", "fleeting", "", "").unwrap();

        // backlinks via the index
        let bl = crate::index::backlinks(&v.db(), &["atomic notes".into()], &a.path).unwrap();
        assert_eq!(bl.len(), 1);
        assert_eq!(list(&v, Some("fleeting"), None).unwrap().len(), 1);
        assert_eq!(list(&v, None, None).unwrap().iter().find(|n| n.path == a.path).unwrap().links_in, 1);

        // unlinked mention → link it
        let m = unlinked_mentions(&v, &c.path).unwrap();
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].path, b.path);
        assert!(link_mention(&v, &b.path, "Zettelkasten method").unwrap());
        assert!(get(&v, &b.path).unwrap().body.contains("[[Zettelkasten method|zettelkasten method]]"));
        assert!(unlinked_mentions(&v, &c.path).unwrap().is_empty());

        // graph: a — b — c
        let g = graph(&v, &a.path, 2, 50).unwrap();
        assert_eq!(g.nodes.len(), 3);
        assert_eq!(g.edges.len(), 2);
        // whole-vault graph: 4 notes, 2 links; degree is stored in `depth`
        let all = graph_all(&v, &["notes".into()], 500).unwrap();
        assert_eq!((all.nodes.len(), all.edges.len()), (4, 2));
        assert_eq!(all.nodes[0].path, b.path, "best-connected first");

        // rename rewrites links and keeps the id
        let mut a2 = get(&v, &a.path).unwrap();
        a2.title = "Atomicity".into();
        let a2 = save(&v, &a2).unwrap();
        assert_eq!(a2.path, "Notes/Atomicity.md");
        assert_eq!(a2.id, a.id);
        assert!(get(&v, &b.path).unwrap().body.contains("[[Atomicity]]"));

        // sequences
        let child = continue_from(&v, &a2.path, "Atomicity in practice").unwrap();
        assert_eq!(get(&v, &a2.path).unwrap().seq, "1");
        assert_eq!(child.seq, "1a");
        let seq = sequence(&v, &a2.path).unwrap();
        assert_eq!(seq.children.len(), 1);
        assert_eq!(sequence(&v, &child.path).unwrap().parent.unwrap().path, a2.path);

        // embeds and related pages
        assert_eq!(page_part(&v, "Atomicity").unwrap().text, "One idea per note.");
        let rel = related(&v, &b.path).unwrap();
        assert!(rel.iter().all(|r| r.path != a2.path), "already-linked pages are not suggested");

        // duplicate titles get a suffix
        assert_eq!(create(&v, "Linking", "permanent", "", "").unwrap().path, "Notes/Linking 2.md");
    }
}
