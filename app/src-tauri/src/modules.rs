//! Collections: user-defined modules built without code (Books, Projects…).
//!
//! A collection is a manifest at `.commonplace/modules/<id>.module.json` with
//! `"kind": "collection"`: its fields, views and a body template. Each record is
//! a Markdown file `<folder>/<Title>.md`; field values live in its frontmatter,
//! the body is free Markdown. Relation fields store `[[Title]]` links, so they
//! show up as backlinks and in the graph like any other link.
//!
//! The format is plain JSON, so it can be written by hand or by Claude.

use crate::{index::Registry, index::RESERVED_FOLDERS, journal, markdown, vault::Vault};
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as Json};
use std::{fs, path::Path};

pub const FIELD_TYPES: [&str; 10] = ["text", "number", "checkbox", "select", "multi_select", "status", "date", "rating", "url", "relation"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SelectOption {
    pub value: String,
    #[serde(default)]
    pub color: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    /// Frontmatter key. Fixed once records exist.
    #[serde(default)]
    pub key: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    /// Choices for select / multi_select / status.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<SelectOption>,
    /// Relation target: a collection id, or "notes" | "journal" | "habits" | "any".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    /// Max for ratings (default 5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    pub field: String,
    /// is | is_not | contains | empty | not_empty | gt | lt | this_week | this_month | this_year | before_today | from_today
    pub op: String,
    #[serde(default)]
    pub value: Json,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// table | board | gallery | list | calendar | timeline | chart
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_by: Option<String>,
    #[serde(default)]
    pub sort_desc: bool,
    /// Field keys to show (in order). Empty = all.
    #[serde(default)]
    pub fields: Vec<String>,
    /// Gallery cover: a url field holding an image address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default)]
    pub filters: Vec<Filter>,
    /// Gallery: card sizes set by the user, record path → [columns, rows].
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub sizes: std::collections::BTreeMap<String, [u8; 2]>,
    /// Calendar and timeline: the date field a record sits on (timeline: its start).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_field: Option<String>,
    /// Timeline: the date field a record ends on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_field: Option<String>,
    /// Chart: bars | donut.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<String>,
    /// Chart: a number field to add up (absent = count records).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub measure: Option<String>,
    /// Column totals: field key → sum | avg | min | max | count.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub totals: std::collections::BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    /// books | anime | movies | shows
    pub provider: String,
    /// provider field (author, cover, pages, genres, episodes, studio, season, year, link, kind, director, summary) → field key
    #[serde(default)]
    pub map: std::collections::BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Module {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    #[serde(default)]
    pub color: String,
    /// Vault folder for records. Set on creation.
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "collection")]
    pub kind: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default)]
    pub views: Vec<View>,
    /// Markdown body for new records.
    #[serde(default)]
    pub template: String,
    /// Where "Look up" gets details from, and which fields they go into.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lookup: Option<Lookup>,
    /// Number of records (filled when listing; not stored).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<i64>,
    /// Templates only: where the template sits in the picker (Money, Work…).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    /// Templates only: example records ({"title", "values"}) for the preview.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub examples: Vec<Json>,
}

fn default_icon() -> String {
    "▤".into()
}
fn collection() -> String {
    "collection".into()
}

fn manifest_dir(root: &Path) -> std::path::PathBuf {
    root.join(crate::vault::META).join("modules")
}

fn read_all(root: &Path) -> Vec<Module> {
    let mut out: Vec<Module> = fs::read_dir(manifest_dir(root))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| {
            let raw: Json = serde_json::from_str(&fs::read_to_string(e.path()).ok()?).ok()?;
            (raw.get("kind").and_then(|k| k.as_str()) == Some("collection")).then_some(())?;
            serde_json::from_value::<Module>(raw).ok()
        })
        .filter(|m| !m.id.is_empty() && !m.folder.is_empty())
        .collect();
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

pub fn load_registry(root: &Path) -> Registry {
    Registry { folders: read_all(root).into_iter().map(|m| (m.folder, m.id)).collect() }
}

pub fn list(v: &Vault) -> Result<Vec<Module>> {
    let db = v.db();
    let mut st = db.prepare("SELECT count(*) FROM files WHERE module = ?1")?;
    Ok(read_all(&v.root)
        .into_iter()
        .map(|mut m| {
            m.count = st.query_row([format!("record:{}", m.id)], |r| r.get(0)).ok();
            m
        })
        .collect())
}

pub fn get(v: &Vault, id: &str) -> Result<Module> {
    list(v)?.into_iter().find(|m| m.id == id).ok_or_else(|| anyhow!("Collection not found: {id}"))
}

/// One-time upgrade: collections with a lookup source that provides a synopsis get a
/// Synopsis text field, mapped from the lookup and shown on board and list cards.
/// Runs once per vault (marker in upgrades.json), so deleting the field later sticks.
pub fn add_synopsis_field(v: &Vault) -> Result<()> {
    let mut done = v.read_json("upgrades.json").unwrap_or_else(|| serde_json::json!({}));
    if done.get("synopsis").is_some() {
        return Ok(());
    }
    for mut m in read_all(&v.root) {
        let Some(lk) = m.lookup.as_mut() else { continue };
        if !["anime", "manga", "movies", "shows", "games"].contains(&lk.provider.as_str()) {
            continue;
        }
        if m.fields.iter().any(|f| f.key == "synopsis" || f.name.eq_ignore_ascii_case("synopsis")) || lk.map.contains_key("summary") {
            continue;
        }
        lk.map.insert("summary".into(), "synopsis".into());
        m.fields.push(Field { key: "synopsis".into(), name: "Synopsis".into(), kind: "text".into(), options: vec![], to: None, max: None });
        for view in m.views.iter_mut().filter(|x| (x.kind == "board" || x.kind == "list") && !x.fields.is_empty()) {
            view.fields.push("synopsis".into());
        }
        // an optional upgrade: a collection that can't be written (a linked folder) must not stop the vault opening
        if let Err(e) = save(v, &m) {
            eprintln!("could not add the Synopsis field to {}: {e}", m.id);
        }
    }
    done["synopsis"] = serde_json::json!(true);
    v.write_json("upgrades.json", &done)
}

fn field_key(name: &str, taken: &[String]) -> String {
    let base = markdown::slug(name).replace('-', "_");
    // "title" is the file name; keep these keys free for the app itself
    let base = if ["title", "id", "tags", "created", "type"].contains(&base.as_str()) { format!("{base}_field") } else { base };
    let mut k = base.clone();
    let mut n = 2;
    while taken.contains(&k) {
        k = format!("{base}_{n}");
        n += 1;
    }
    k
}

/// Create or update a collection. New collections get an id, a folder and a
/// default table view; new fields get a key from their name.
pub fn save(v: &Vault, input: &Module) -> Result<Module> {
    let mut m = input.clone();
    m.name = m.name.trim().to_string();
    if m.name.is_empty() {
        bail!("Give the collection a name");
    }
    m.kind = "collection".into();
    m.count = None;
    let all = read_all(&v.root);
    let existing = all.iter().find(|x| !m.id.is_empty() && x.id == m.id).cloned();
    match &existing {
        Some(old) => {
            m.folder = old.folder.clone(); // the folder never moves under the records
        }
        None => {
            let base = markdown::slug(&m.name);
            let base = if ["journal", "habits", "notes", "templates"].contains(&base.as_str()) { format!("{base}-collection") } else { base };
            let mut id = base.clone();
            let mut n = 2;
            while all.iter().any(|x| x.id == id) {
                id = format!("{base}-{n}");
                n += 1;
            }
            m.id = id;
            let folder = markdown::safe_filename(if m.folder.trim().is_empty() { &m.name } else { m.folder.trim() });
            if RESERVED_FOLDERS.iter().any(|r| r.eq_ignore_ascii_case(&folder)) {
                bail!("“{folder}” is used by a built-in module. Pick another name or folder.");
            }
            if all.iter().any(|x| x.folder.eq_ignore_ascii_case(&folder)) {
                bail!("Another collection already uses the folder “{folder}”.");
            }
            m.folder = folder;
        }
    }
    // fields: keys, valid types
    let mut taken: Vec<String> = vec![];
    for f in m.fields.iter_mut() {
        f.name = f.name.trim().to_string();
        if f.name.is_empty() {
            f.name = "Untitled".into();
        }
        if !FIELD_TYPES.contains(&f.kind.as_str()) {
            f.kind = "text".into();
        }
        if f.key.is_empty() || taken.contains(&f.key) {
            f.key = field_key(&f.name, &taken);
        }
        taken.push(f.key.clone());
    }
    // views: ids, at least one, references only to existing fields
    if m.views.is_empty() {
        m.views.push(View { id: String::new(), name: "Table".into(), kind: "table".into(), group_by: None, sort_by: None, sort_desc: false, fields: vec![], cover: None, filters: vec![], sizes: Default::default(), totals: Default::default(), date_field: None, end_field: None, chart: None, measure: None });
    }
    let keys: Vec<String> = m.fields.iter().map(|f| f.key.clone()).collect();
    let mut used_ids: Vec<String> = vec![];
    for (i, view) in m.views.iter_mut().enumerate() {
        if view.id.is_empty() || used_ids.contains(&view.id) {
            view.id = format!("v{}", i + 1 + used_ids.len());
            while used_ids.contains(&view.id) {
                view.id.push('x');
            }
        }
        used_ids.push(view.id.clone());
        if !["table", "board", "gallery", "list", "calendar", "timeline", "chart"].contains(&view.kind.as_str()) {
            view.kind = "table".into();
        }
        // "@folder" is a built-in field (where a record sits inside the collection's folder)
        view.fields.retain(|k| keys.contains(k) || k == "@folder");
        view.filters.retain(|f| keys.contains(&f.field) || f.field == "@folder");
        let valid = |k: &Option<String>| k.as_ref().filter(|k| keys.contains(k) || ["title", "updated", "@folder"].contains(&k.as_str())).cloned();
        view.group_by = valid(&view.group_by);
        view.sort_by = valid(&view.sort_by);
        view.cover = valid(&view.cover);
        view.date_field = valid(&view.date_field);
        view.end_field = valid(&view.end_field);
        view.measure = valid(&view.measure);
        view.chart = view.chart.take().filter(|c| c == "bars" || c == "donut");
        view.totals.retain(|k, how| keys.contains(k) && ["sum", "avg", "min", "max", "count"].contains(&how.as_str()));
    }
    // template-only parts are not stored with a collection
    m.category = None;
    m.examples.clear();
    if let Some(l) = m.lookup.as_mut() {
        l.map.retain(|_, k| keys.contains(k));
    }
    if m.lookup.as_ref().is_some_and(|l| l.provider.is_empty()) {
        m.lookup = None;
    }
    fs::create_dir_all(manifest_dir(&v.root))?;
    // (an existing collection keeps its folder, which the user may have replaced with a link of their own)
    fs::create_dir_all(if existing.is_some() { v.inside(&m.folder)? } else { v.page(&m.folder)? })?;
    v.write_json(&format!("modules/{}.module.json", m.id), &serde_json::to_value(&m)?)?;
    v.reload_modules()?;
    get(v, &m.id)
}

/// Remove a collection's manifest (to .commonplace/trash). Its record files stay in
/// their folder and become ordinary notes.
pub fn delete(v: &Vault, id: &str) -> Result<()> {
    if id.is_empty() || id.contains('/') || id.starts_with('.') {
        bail!("No such collection");
    }
    let src = manifest_dir(&v.root).join(format!("{id}.module.json"));
    if src.exists() {
        let dest = v.root.join(crate::vault::META).join("trash").join(format!("{} {id}.module.json", chrono::Local::now().format("%Y%m%d-%H%M%S")));
        fs::create_dir_all(dest.parent().unwrap())?;
        fs::rename(src, dest)?;
    }
    v.reload_modules()?;
    Ok(())
}

/// Rename a select/status/multi-select option in the manifest and every record.
pub fn rename_option(v: &Vault, id: &str, field: &str, old: &str, new: &str) -> Result<usize> {
    let mut m = get(v, id)?;
    let f = m.fields.iter_mut().find(|f| f.key == field).ok_or_else(|| anyhow!("No field {field}"))?;
    for o in f.options.iter_mut() {
        if o.value == old {
            o.value = new.to_string();
        }
    }
    save(v, &m)?;
    let mut n = 0;
    for r in records(v, id)? {
        let Some(src) = v.read(&r.path) else { continue };
        let mut doc = markdown::parse(&src);
        let key = serde_yaml::Value::String(field.into());
        let changed = match doc.fm.get_mut(&key) {
            Some(serde_yaml::Value::String(s)) if s == old => {
                *s = new.into();
                true
            }
            Some(serde_yaml::Value::Sequence(seq)) => {
                let mut c = false;
                for item in seq.iter_mut() {
                    if item.as_str() == Some(old) {
                        *item = serde_yaml::Value::String(new.into());
                        c = true;
                    }
                }
                c
            }
            _ => false,
        };
        if changed {
            v.write(&r.path, &markdown::render(&doc))?;
            n += 1;
        }
    }
    Ok(n)
}

// ---------- records ----------

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    #[serde(default)]
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub module: String,
    #[serde(default)]
    pub values: Map<String, Json>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub updated: i64,
    #[serde(default)]
    pub excerpt: String,
}

pub fn records(v: &Vault, id: &str) -> Result<Vec<Record>> {
    let db = v.db();
    let mut st = db.prepare("SELECT path, title, fm, body, mtime FROM files WHERE module = ?1 ORDER BY title COLLATE NOCASE")?;
    let rows = st.query_map([format!("record:{id}")], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, i64>(4)?))
    })?;
    Ok(rows
        .flatten()
        .map(|(path, title, fm, body, mtime)| Record {
            path,
            title,
            module: id.to_string(),
            values: serde_json::from_str::<Json>(&fm).ok().and_then(|j| j.as_object().cloned()).unwrap_or_default(),
            body: None,
            updated: mtime,
            excerpt: markdown::excerpt(&body, 120),
        })
        .collect())
}

fn title_in(doc: &markdown::Doc, path: &str) -> String {
    markdown::get_str(&doc.fm, "title").unwrap_or_else(|| journal::stem(path))
}

pub fn record_get(v: &Vault, path: &str) -> Result<Record> {
    let src = v.load(path).ok_or_else(|| anyhow!("Record not found: {path}"))?;
    let doc = markdown::parse(&src);
    let module = v
        .registry()
        .folders
        .iter()
        .find(|(f, _)| path.starts_with(&format!("{f}/")))
        .map(|(_, id)| id.clone())
        .unwrap_or_default();
    let updated = v.db().query_row("SELECT mtime FROM files WHERE path=?1", [path], |r| r.get(0)).unwrap_or(0);
    Ok(Record {
        path: path.into(),
        title: title_in(&doc, path),
        module,
        values: markdown::fm_to_json(&doc.fm).as_object().cloned().unwrap_or_default(),
        excerpt: markdown::excerpt(&markdown::redact_private(&doc.body), 120),
        body: Some(doc.body),
        updated,
    })
}

fn free_path(v: &Vault, folder: &str, title: &str, except: Option<&str>) -> String {
    let base = markdown::safe_filename(title);
    let mut n = 1;
    loop {
        let name = if n == 1 { base.clone() } else { format!("{base} {n}") };
        let rel = format!("{folder}/{name}.md");
        if !v.abs(&rel).exists() || except.is_some_and(|e| e == rel || v.same_file(e, &rel)) {
            return rel;
        }
        n += 1;
    }
}

fn write_values(v: &Vault, rel: &str, values: &Map<String, Json>, body: Option<&str>) -> Result<()> {
    let mut doc = v.read(rel).map(|s| markdown::parse(&s)).unwrap_or_default();
    if markdown::get(&doc.fm, "created").is_none() {
        markdown::set(&mut doc.fm, "created", serde_yaml::Value::String(markdown::today()));
    }
    for (k, val) in values {
        if k == "created" {
            continue;
        }
        let empty = val.is_null() || val.as_str() == Some("") || val.as_array().is_some_and(|a| a.is_empty());
        let y = if empty { serde_yaml::Value::Null } else { serde_yaml::to_value(val)? };
        markdown::set(&mut doc.fm, k, y);
    }
    if let Some(b) = body {
        doc.body = b.to_string();
    }
    v.write(rel, &markdown::render(&doc))
}

pub fn record_create(v: &Vault, id: &str, title: &str, values: &Map<String, Json>) -> Result<Record> {
    record_create_in(v, id, title, values, "")
}

/// Create a record inside a sub-folder of the collection ("" for the top level).
pub fn record_create_in(v: &Vault, id: &str, title: &str, values: &Map<String, Json>, folder: &str) -> Result<Record> {
    let m = get(v, id)?;
    let title = title.trim();
    let title = if title.is_empty() { format!("New {}", m.name.trim_end_matches('s')) } else { title.to_string() };
    let sub = crate::folders::clean(folder)?;
    let dir = if sub.is_empty() { m.folder.clone() } else { format!("{}/{sub}", m.folder) };
    let rel = free_path(v, &dir, &title, None);
    let body = journal::render_template(&m.template, chrono::Local::now().date_naive());
    let mut values = values.clone();
    // the file name can't hold characters like ":" — keep the real title in frontmatter
    if markdown::safe_filename(&title) != title {
        values.insert("title".into(), Json::String(title.clone()));
    }
    write_values(v, &rel, &values, Some(&body))?;
    record_get(v, &rel)
}

/// Save values (and body if given). A new title renames the file and rewrites links.
pub fn record_save(v: &Vault, r: &Record) -> Result<Record> {
    if !v.abs(&r.path).exists() {
        bail!("This record no longer exists on disk");
    }
    // read without "loading": a change made outside must still look new when it is overwritten
    let before = v.read(&r.path).map(|s| title_in(&markdown::parse(&s), &r.path)).ok_or_else(|| anyhow!("Record not found: {}", r.path))?;
    let old_stem = journal::stem(&r.path);
    let folder = r.path.rsplit_once('/').map(|(f, _)| f.to_string()).unwrap_or_default();
    let mut rel = r.path.clone();
    let new_title = r.title.trim().to_string();
    if !new_title.is_empty() && markdown::safe_filename(&new_title) != old_stem {
        rel = free_path(v, &folder, &new_title, Some(&r.path));
        v.rename(&r.path, &rel)?;
        follow_sizes(v, &r.module, &r.path, Some(&rel));
    }
    let mut values = r.values.clone();
    if !new_title.is_empty() {
        let fits = markdown::safe_filename(&new_title) == new_title;
        values.insert("title".into(), if fits { Json::Null } else { Json::String(new_title.clone()) });
    }
    write_values(v, &rel, &values, r.body.as_deref())?;
    let after = record_get(v, &rel)?.title;
    if after != before {
        v.rewrite_links(&before, &after, &rel)?;
    }
    record_get(v, &rel)
}

/// Gallery card sizes are stored by file path, so a record that moves or is
/// deleted must carry its size along (or drop it), or the card resets.
fn follow_sizes(v: &Vault, id: &str, old: &str, new: Option<&str>) {
    let Ok(mut m) = get(v, id) else { return };
    let mut changed = false;
    for view in m.views.iter_mut() {
        if let Some(size) = view.sizes.remove(old) {
            changed = true;
            if let Some(n) = new {
                view.sizes.insert(n.to_string(), size);
            }
        }
    }
    if changed {
        let _ = save(v, &m);
    }
}

/// Like `follow_sizes`, for everything inside a folder that was moved, renamed or removed.
fn follow_sizes_prefix(v: &Vault, id: &str, old: &str, new: Option<&str>) {
    let Ok(mut m) = get(v, id) else { return };
    let prefix = format!("{old}/");
    let mut changed = false;
    for view in m.views.iter_mut() {
        let hit: Vec<String> = view.sizes.keys().filter(|k| k.starts_with(&prefix)).cloned().collect();
        for k in hit {
            changed = true;
            let size = view.sizes.remove(&k).unwrap();
            if let Some(n) = new {
                view.sizes.insert(format!("{n}/{}", &k[prefix.len()..]), size);
            }
        }
    }
    if changed {
        let _ = save(v, &m);
    }
}

/// Every folder inside a collection's folder, empty ones included.
pub fn record_folders(v: &Vault, id: &str) -> Result<Vec<String>> {
    crate::folders::list(v, &get(v, id)?.folder)
}

pub fn record_folder_create(v: &Vault, id: &str, folder: &str) -> Result<String> {
    crate::folders::create(v, &get(v, id)?.folder, folder)
}

pub fn record_folder_rename(v: &Vault, id: &str, folder: &str, name: &str) -> Result<String> {
    let base = get(v, id)?.folder;
    let to = crate::folders::rename(v, &base, folder, name)?;
    follow_sizes_prefix(v, id, &format!("{base}/{}", crate::folders::clean(folder)?), Some(&format!("{base}/{to}")));
    Ok(to)
}

/// Move a folder under another one ("" for the top level).
pub fn record_folder_move(v: &Vault, id: &str, folder: &str, into: &str) -> Result<String> {
    let base = get(v, id)?.folder;
    let to = crate::folders::move_folder(v, &base, folder, into)?;
    follow_sizes_prefix(v, id, &format!("{base}/{}", crate::folders::clean(folder)?), Some(&format!("{base}/{to}")));
    Ok(to)
}

/// Delete a folder; its records move up a level first.
pub fn record_folder_delete(v: &Vault, id: &str, folder: &str) -> Result<()> {
    let base = get(v, id)?.folder;
    let f = crate::folders::clean(folder)?;
    crate::folders::delete(v, &base, &f)?;
    let parent = f.rsplit_once('/').map(|(p, _)| p.to_string()).unwrap_or_default();
    let (from, to) = (format!("{base}/{f}"), if parent.is_empty() { base.clone() } else { format!("{base}/{parent}") });
    // sizes of the records that moved up one level
    let Ok(mut m) = get(v, id) else { return Ok(()) };
    let prefix = format!("{from}/");
    let mut changed = false;
    for view in m.views.iter_mut() {
        let hit: Vec<String> = view.sizes.keys().filter(|k| k.starts_with(&prefix)).cloned().collect();
        for k in hit {
            changed = true;
            let size = view.sizes.remove(&k).unwrap();
            // a record directly in the folder lands in the parent; one in a sub-folder keeps its sub-folder
            view.sizes.insert(format!("{to}/{}", &k[prefix.len()..]), size);
        }
    }
    if changed {
        let _ = save(v, &m);
    }
    Ok(())
}

/// Move a record into a folder ("" for the collection's top level).
pub fn record_move(v: &Vault, path: &str, folder: &str) -> Result<Record> {
    let rec = record_get(v, path)?;
    let base = get(v, &rec.module)?.folder;
    let to = crate::folders::move_file(v, &base, path, folder)
        .map_err(|e| if e.to_string().contains("already in that folder") { anyhow!("A record with that name is already in that folder") } else { e })?;
    if to != path {
        follow_sizes(v, &rec.module, path, Some(&to));
    }
    record_get(v, &to)
}

pub fn record_delete(v: &Vault, path: &str) -> Result<()> {
    let id = record_get(v, path).map(|r| r.module).unwrap_or_default();
    v.remove_to_trash(path)?;
    if !id.is_empty() {
        follow_sizes(v, &id, path, None);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changing_only_the_capitals_keeps_the_name() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let n = crate::notes::create(&v, "lower", "permanent", "body", "").unwrap();
        let mut renamed = n.clone();
        renamed.title = "Lower".into();
        let renamed = crate::notes::save(&v, &renamed).unwrap();
        assert_eq!(renamed.path, "Notes/Lower.md");
        assert!(v.read("Notes/Lower.md").unwrap().contains("body"));
    }

    #[test]
    fn a_line_added_behind_an_open_journal_page_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        for first in ["", "an earlier line"] {
            let date = if first.is_empty() { "2026-01-01" } else { "2026-01-02" };
            if !first.is_empty() {
                crate::journal::append(&v, date, first).unwrap();
            }
            let mut page = crate::journal::get(&v, date).unwrap(); // what the open page holds
            crate::journal::append(&v, date, "CAPTURED").unwrap();
            page.body.push('x');
            crate::journal::save(&v, &page).unwrap();
            let history = fs::read_dir(v.abs(&format!(".commonplace/history/{}", page.path))).expect("a copy was kept");
            assert!(history.flatten().any(|e| fs::read_to_string(e.path()).unwrap().contains("CAPTURED")));
        }
    }

    #[test]
    fn saving_a_record_over_an_outside_edit_keeps_that_edit_in_history() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        v.write("Notes/seed.md", "x").unwrap();
        fs::create_dir_all(v.abs("Books")).unwrap();
        fs::write(v.abs("Books/Dune.md"), "---\nyear: 1965\n---\noriginal").unwrap();
        let mut open = record_get(&v, "Books/Dune.md").unwrap();
        fs::write(v.abs("Books/Dune.md"), "---\nyear: 1965\n---\nEDITED ELSEWHERE").unwrap();
        open.body = Some("typed in the app".into());
        record_save(&v, &open).unwrap();
        let history = fs::read_dir(v.abs(".commonplace/history/Books/Dune.md")).expect("a copy was kept");
        assert!(history.flatten().any(|e| fs::read_to_string(e.path()).unwrap().contains("EDITED ELSEWHERE")));
    }
    use serde_json::json;

    #[test]
    fn synopsis_upgrade_runs_once() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let m: Module = serde_json::from_value(json!({"name": "Anime", "icon": "🌸", "fields": [{"name": "Rating", "type": "rating"}], "views": [{"id": "b", "name": "Board", "type": "board", "groupBy": "rating", "fields": ["rating"]}], "lookup": {"provider": "anime", "map": {}}})).unwrap();
        let m = save(&v, &m).unwrap();
        add_synopsis_field(&v).unwrap();
        let m = get(&v, &m.id).unwrap();
        assert!(m.fields.iter().any(|f| f.key == "synopsis"));
        assert_eq!(m.lookup.as_ref().unwrap().map.get("summary").map(String::as_str), Some("synopsis"));
        assert!(m.views[0].fields.contains(&"synopsis".to_string()));
        let mut m2 = m.clone();
        m2.fields.retain(|f| f.key != "synopsis");
        m2.views[0].fields.retain(|f| f != "synopsis");
        m2.lookup.as_mut().unwrap().map.clear();
        save(&v, &m2).unwrap();
        add_synopsis_field(&v).unwrap();
        assert!(!get(&v, &m.id).unwrap().fields.iter().any(|f| f.key == "synopsis"), "does not come back");
    }

    #[test]
    fn records_live_in_folders() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let mut m: Module = serde_json::from_value(json!({"name": "Books", "icon": "📚", "fields": [], "views": [{"id": "g", "name": "Shelf", "type": "gallery", "fields": [], "groupBy": "@folder", "sortBy": "@folder", "filters": [{"field": "@folder", "op": "contains", "value": "Fic"}]}]})).unwrap();
        m = save(&v, &m).unwrap();
        assert_eq!(m.views[0].group_by.as_deref(), Some("@folder"), "folder is a valid group/sort/filter key");
        assert_eq!(m.views[0].filters.len(), 1);
        assert_eq!(record_folder_create(&v, &m.id, "Fiction").unwrap(), "Fiction");
        assert_eq!(record_folder_create(&v, &m.id, "Fiction/Fantasy").unwrap(), "Fiction/Fantasy");
        assert!(record_folder_create(&v, &m.id, "build").is_err(), "names the indexer skips are refused");
        assert!(record_folder_create(&v, &m.id, "../x").is_err());
        assert_eq!(record_folders(&v, &m.id).unwrap(), vec!["Fiction", "Fiction/Fantasy"]);
        // create inside a folder, move, and keep the gallery size
        let hobbit = record_create_in(&v, &m.id, "The Hobbit", &Map::new(), "Fiction").unwrap();
        assert_eq!(hobbit.path, "Books/Fiction/The Hobbit.md");
        let dune = record_create(&v, &m.id, "Dune", &Map::new()).unwrap();
        m.views[0].sizes.insert(dune.path.clone(), [2, 4]);
        save(&v, &m).unwrap();
        let moved = record_move(&v, &dune.path, "Fiction/Fantasy").unwrap();
        assert_eq!(moved.path, "Books/Fiction/Fantasy/Dune.md");
        assert_eq!(get(&v, &m.id).unwrap().views[0].sizes.get(&moved.path), Some(&[2, 4]), "size moves with the record");
        assert_eq!(records(&v, &m.id).unwrap().len(), 2);
        // a same-named record in the target folder is refused, not overwritten
        let dune2 = record_create(&v, &m.id, "Dune", &Map::new()).unwrap();
        assert!(record_move(&v, &dune2.path, "Fiction/Fantasy").is_err());
        // renaming and moving a folder keeps records and sizes
        assert_eq!(record_folder_rename(&v, &m.id, "Fiction", "Novels").unwrap(), "Novels");
        let sizes = &get(&v, &m.id).unwrap().views[0].sizes;
        assert_eq!(sizes.get("Books/Novels/Fantasy/Dune.md"), Some(&[2, 4]));
        assert!(record_folder_move(&v, &m.id, "Novels", "Novels/Fantasy").is_err(), "not into itself");
        assert_eq!(record_folder_move(&v, &m.id, "Novels/Fantasy", "").unwrap(), "Fantasy");
        assert_eq!(get(&v, &m.id).unwrap().views[0].sizes.get("Books/Fantasy/Dune.md"), Some(&[2, 4]));
        // deleting a folder whose record would clash with one above is refused, and nothing moves
        assert!(record_folder_delete(&v, &m.id, "Fantasy").is_err());
        assert!(v.abs("Books/Fantasy/Dune.md").exists() && v.abs("Books/Dune.md").exists());
        // once the clash is gone, deleting moves the records up
        record_save(&v, &Record { title: "Dune (second copy)".into(), ..record_get(&v, "Books/Dune.md").unwrap() }).unwrap();
        record_folder_delete(&v, &m.id, "Fantasy").unwrap();
        assert!(!v.abs("Books/Fantasy").exists());
        assert_eq!(records(&v, &m.id).unwrap().len(), 3, "no record lost");
        assert!(v.abs("Books/Dune.md").exists());
    }

    #[test]
    fn gallery_card_sizes_follow_renames_and_deletes() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let mut m: Module = serde_json::from_value(json!({"name": "Books", "icon": "📚", "fields": [], "views": [{"id": "g", "name": "Shelf", "type": "gallery", "fields": []}]})).unwrap();
        m = save(&v, &m).unwrap();
        let dune = record_create(&v, &m.id, "Dune", &Map::new()).unwrap();
        let other = record_create(&v, &m.id, "Emma", &Map::new()).unwrap();
        m.views[0].sizes.insert(dune.path.clone(), [2, 4]);
        m.views[0].sizes.insert(other.path.clone(), [1, 5]);
        save(&v, &m).unwrap();
        let renamed = record_save(&v, &Record { title: "Dune Messiah".into(), ..dune.clone() }).unwrap();
        let sizes = &get(&v, &m.id).unwrap().views[0].sizes;
        assert_eq!(sizes.get(&renamed.path), Some(&[2, 4]), "size follows the rename");
        assert!(!sizes.contains_key(&dune.path));
        record_delete(&v, &other.path).unwrap();
        assert!(!get(&v, &m.id).unwrap().views[0].sizes.contains_key(&other.path), "deleted record's size is dropped");
    }

    #[test]
    fn renaming_a_record_updates_relations_but_not_ambiguous_links() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let m = save(&v, &serde_json::from_value(json!({"name": "Books", "icon": "📚", "fields": [
            {"name": "Related", "type": "relation", "to": "any"}], "views": []})).unwrap()).unwrap();
        // a relation field pointing at Dune follows the rename
        let dune = record_create(&v, &m.id, "Dune", &Map::new()).unwrap();
        let mut vals = Map::new();
        vals.insert("related".into(), json!(["[[Dune]]"]));
        let hyp = record_create(&v, &m.id, "Hyperion", &vals).unwrap();
        record_save(&v, &Record { title: "Dune (1965)".into(), ..dune }).unwrap();
        assert!(v.read(&hyp.path).unwrap().contains("[[Dune (1965)]]"), "relation updated");
        // two books called Foundation in different folders: renaming one must not
        // repoint links that may mean the other
        for f in ["Sci-fi", "Fantasy"] {
            std::fs::create_dir_all(dir.path().join(format!("Books/{f}"))).unwrap();
            v.write(&format!("Books/{f}/Foundation.md"), "---\nrelated: []\n---\n").unwrap();
        }
        v.write("Notes/n.md", "See [[Foundation]].\n").unwrap();
        let f = record_get(&v, "Books/Fantasy/Foundation.md").unwrap();
        record_save(&v, &Record { title: "Foundation (copy)".into(), ..f }).unwrap();
        assert_eq!(v.read("Notes/n.md").unwrap(), "See [[Foundation]].\n", "ambiguous link left alone");
    }

    fn books(v: &Vault) -> Module {
        save(v, &serde_json::from_value(json!({
            "name": "Books", "icon": "📚",
            "fields": [
                {"name": "Author", "type": "text"},
                {"name": "Status", "type": "status", "options": [{"value": "Want"}, {"value": "Reading"}, {"value": "Done"}]},
                {"name": "Rating", "type": "rating"},
                {"name": "Title", "type": "text"},
                {"name": "Related", "type": "relation", "to": "notes"}
            ],
            "views": [{"name": "Board", "type": "board", "groupBy": "status"}, {"name": "Bad", "type": "nope", "sortBy": "missing"}],
            "template": "## Notes\n"
        })).unwrap()).unwrap()
    }

    #[test]
    fn collection_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let m = books(&v);
        assert_eq!((m.id.as_str(), m.folder.as_str()), ("books", "Books"));
        let keys: Vec<&str> = m.fields.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(keys, vec!["author", "status", "rating", "title_field", "related"], "keys from names, 'title' reserved");
        assert_eq!(m.views[1].kind, "table", "unknown view types fall back to table");
        assert_eq!(m.views[1].sort_by, None, "references to missing fields are dropped");
        assert!(v.abs("Books").is_dir());

        // reserved folders and duplicates are refused
        assert!(save(&v, &serde_json::from_value(json!({"name": "Journal"})).unwrap()).is_err(), "built-in folder names are refused");
        assert!(save(&v, &serde_json::from_value(json!({"name": "Notes stuff", "folder": "Notes"})).unwrap()).is_err());
        assert!(save(&v, &serde_json::from_value(json!({"name": "More books", "folder": "books"})).unwrap()).is_err());

        // records: a note to relate to, then a book with values
        crate::notes::create(&v, "Spaced repetition", "permanent", "", "").unwrap();
        let mut vals = Map::new();
        vals.insert("author".into(), json!("Peter Brown"));
        vals.insert("status".into(), json!("Reading"));
        vals.insert("rating".into(), json!(4));
        vals.insert("related".into(), json!(["[[Spaced repetition]]"]));
        let r = record_create(&v, "books", "Make It Stick", &vals).unwrap();
        assert_eq!(r.path, "Books/Make It Stick.md");
        assert_eq!(r.body.as_deref(), Some("## Notes\n"));
        assert_eq!(r.values["status"], json!("Reading"));
        assert_eq!(records(&v, "books").unwrap().len(), 1);
        assert_eq!(get(&v, "books").unwrap().count, Some(1));

        // the relation in frontmatter is a real link → backlink on the note
        let bl = crate::index::backlinks(&v.db(), &["spaced repetition".into()], "Notes/Spaced repetition.md").unwrap();
        assert_eq!(bl.len(), 1);
        assert_eq!(bl[0].1, "record:books");

        // renaming an option updates records
        assert_eq!(rename_option(&v, "books", "status", "Reading", "In progress").unwrap(), 1);
        assert_eq!(record_get(&v, &r.path).unwrap().values["status"], json!("In progress"));

        // rename the record; clearing a value removes the key; unknown keys survive
        let src = v.read(&r.path).unwrap().replace("---\n\n", "my_own_key: kept\n---\n\n");
        v.write(&r.path, &src).unwrap();
        let mut r2 = record_get(&v, &r.path).unwrap();
        r2.title = "Make It Stick (2014)".into();
        r2.values.insert("rating".into(), Json::Null);
        let r2 = record_save(&v, &r2).unwrap();
        assert_eq!(r2.path, "Books/Make It Stick (2014).md");
        let text = v.read(&r2.path).unwrap();
        assert!(!text.contains("rating:") && text.contains("my_own_key: kept"));

        // titles a file name can't hold are kept in frontmatter
        let colon = record_create(&v, "books", "Dune: Messiah", &Map::new()).unwrap();
        assert_eq!(colon.path, "Books/Dune Messiah.md");
        assert_eq!(colon.title, "Dune: Messiah");
        assert_eq!(records(&v, "books").unwrap().iter().filter(|r| r.title == "Dune: Messiah").count(), 1);

        // a hand-written manifest is picked up on reload (how Claude adds collections)
        std::fs::write(
            v.root.join(".commonplace/modules/films.module.json"),
            r#"{"kind":"collection","id":"films","name":"Films","folder":"Films","fields":[]}"#,
        )
        .unwrap();
        std::fs::create_dir_all(v.abs("Films")).unwrap();
        std::fs::write(v.abs("Films/Dune.md"), "---\nyear: 2021\n---\n").unwrap();
        v.reload_modules().unwrap();
        assert_eq!(records(&v, "films").unwrap()[0].values["year"], json!(2021));

        // deleting a collection keeps the files; they become notes
        delete(&v, "films").unwrap();
        assert!(v.abs("Films/Dune.md").exists());
        assert!(crate::notes::list(&v, None, None).unwrap().iter().any(|n| n.path == "Films/Dune.md"));
    }
}
