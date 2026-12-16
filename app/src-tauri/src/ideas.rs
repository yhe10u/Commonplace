//! "Thought this before": finds journal entries that share an idea with the one
//! you are reading, even when the words differ.
//!
//! A small sentence model (all-MiniLM-L6-v2, quantized, about 23 MB) runs on
//! this Mac. It turns each passage of an entry into a list of 384 numbers that
//! stands for its meaning; passages about the same thing get similar numbers.
//! The model is downloaded once into the app's data folder; after that no text
//! leaves the Mac. The numbers live in `.ltms/index.db` (rebuildable) and are
//! recomputed only for entries whose text changed.

use crate::vault::Vault;
use anyhow::{Context, Result};
use fastembed::{EmbeddingModel, TextEmbedding, TextInitOptions};
use rusqlite::params;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

static MODEL: Mutex<Option<TextEmbedding>> = Mutex::new(None);
static STATUS: Mutex<Status> = Mutex::new(Status { state: State::Off, done: 0, total: 0, error: String::new() });
static INDEXING: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum State {
    /// Never turned on in this vault.
    Off,
    /// Downloading or loading the model.
    Loading,
    /// Reading entries for the first time (or after many changed).
    Indexing,
    Ready,
    Error,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: State,
    pub done: usize,
    pub total: usize,
    pub error: String,
}

pub fn status() -> Status {
    STATUS.lock().unwrap().clone()
}

fn set_state(s: State) {
    STATUS.lock().unwrap().state = s;
}

fn ensure_table(v: &Vault) -> Result<()> {
    v.db().execute_batch(
        "CREATE TABLE IF NOT EXISTS ideas(path TEXT NOT NULL, date TEXT NOT NULL, n INTEGER NOT NULL,
            text TEXT NOT NULL, hash TEXT NOT NULL, vec BLOB NOT NULL);
         CREATE INDEX IF NOT EXISTS ideas_path ON ideas(path);",
    )?;
    Ok(())
}

pub fn enabled(v: &Vault) -> bool {
    v.read_json("ideas.json").and_then(|j| j.get("enabled").and_then(|x| x.as_bool())).unwrap_or(false)
}

/// Turn the engine on for this vault and start it (download the model if it
/// is not on this Mac yet, then read every entry). Returns at once.
pub fn start(v: Arc<Vault>, models: PathBuf) {
    let _ = v.write_json("ideas.json", &serde_json::json!({ "enabled": true }));
    if MODEL.lock().unwrap().is_some() {
        refresh_in_background(v);
        return;
    }
    if status().state == State::Loading {
        return;
    }
    set_state(State::Loading);
    std::thread::spawn(move || {
        let opts = TextInitOptions::new(EmbeddingModel::AllMiniLML6V2Q).with_cache_dir(models).with_show_download_progress(false);
        match TextEmbedding::try_new(opts) {
            Ok(m) => {
                *MODEL.lock().unwrap() = Some(m);
                set_state(State::Ready);
                refresh_in_background(v);
            }
            Err(e) => {
                let mut s = STATUS.lock().unwrap();
                s.state = State::Error;
                s.error = format!("Could not load the model: {e}");
            }
        }
    });
}

/// Catch up on changed entries without blocking (one pass at a time).
pub fn refresh_in_background(v: Arc<Vault>) {
    if INDEXING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        if let Err(e) = refresh(&v) {
            let mut s = STATUS.lock().unwrap();
            s.state = State::Error;
            s.error = e.to_string();
        }
        INDEXING.store(false, Ordering::SeqCst);
    });
}

// ---------- passages ----------

/// Split an entry into passages worth comparing: paragraphs and runs of list
/// items, without headings (template prompts like "## What happened" would
/// make every entry look alike), empty bullets or Markdown marks.
pub fn passages(body: &str) -> Vec<String> {
    let mut paras: Vec<String> = vec![];
    let mut cur = String::new();
    let flush = |cur: &mut String, paras: &mut Vec<String>| {
        let t = cur.trim().to_string();
        if !t.is_empty() {
            paras.push(t);
        }
        cur.clear();
    };
    for raw in body.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("```") || line == "---" {
            flush(&mut cur, &mut paras);
            continue;
        }
        let mut l = line;
        for p in ["- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "- ", "* ", "+ ", "> "] {
            if let Some(rest) = l.strip_prefix(p) {
                l = rest;
                break;
            }
        }
        // quick-capture lines: "- 09:12 · text"
        if l.get(2..3) == Some(":") && l.get(5..).is_some_and(|r| r.starts_with(" · ")) {
            l = &l[5 + " · ".len()..];
        }
        let clean: String = l.replace("[[", "").replace("]]", "").replace("**", "").replace('`', "");
        let clean = clean.trim();
        if clean.is_empty() || clean == "[ ]" || clean == "-" {
            continue;
        }
        if !cur.is_empty() {
            cur.push(' ');
        }
        cur.push_str(clean);
    }
    flush(&mut cur, &mut paras);

    // merge very short paragraphs forward; split very long ones by sentence
    let words = |s: &str| s.split_whitespace().count();
    let mut out: Vec<String> = vec![];
    let mut acc = String::new();
    for p in paras {
        let pieces: Vec<String> = if words(&p) > 160 { split_sentences(&p, 110) } else { vec![p] };
        for piece in pieces {
            if !acc.is_empty() {
                acc.push(' ');
            }
            acc.push_str(&piece);
            if words(&acc) >= 12 {
                out.push(std::mem::take(&mut acc));
            }
        }
    }
    if words(&acc) >= 4 {
        match out.last_mut() {
            Some(last) if words(&acc) < 8 => {
                last.push(' ');
                last.push_str(&acc);
            }
            _ => out.push(acc),
        }
    }
    out
}

fn split_sentences(p: &str, max_words: usize) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    for s in p.split_inclusive(['.', '!', '?']) {
        cur.push_str(s);
        if cur.split_whitespace().count() >= max_words {
            out.push(std::mem::take(&mut cur).trim().to_string());
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

fn hash(parts: &[String]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0]);
    }
    h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn embed(texts: &[String]) -> Result<Vec<Vec<f32>>> {
    let mut g = MODEL.lock().unwrap();
    let m = g.as_mut().context("The idea engine is not running")?;
    let mut out = m.embed(texts, Some(16))?;
    for v in &mut out {
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
        v.iter_mut().for_each(|x| *x /= n);
    }
    Ok(out)
}

fn to_blob(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn from_blob(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Bring the stored numbers up to date: entries that are new or changed get
/// read again; deleted ones are dropped.
pub fn refresh(v: &Vault) -> Result<()> {
    ensure_table(v)?;
    let (entries, known) = {
        let db = v.db();
        let mut st = db.prepare("SELECT j.date, j.path, COALESCE(f.body,'') FROM journal j LEFT JOIN files f ON f.path=j.path")?;
        let entries: Vec<(String, String, String)> =
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.flatten().collect();
        let mut st = db.prepare("SELECT path, hash FROM ideas GROUP BY path")?;
        let known: HashMap<String, String> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.flatten().collect();
        (entries, known)
    };
    let live: std::collections::HashSet<&str> = entries.iter().map(|e| e.1.as_str()).collect();
    {
        let db = v.db();
        for p in known.keys().filter(|p| !live.contains(p.as_str())) {
            db.execute("DELETE FROM ideas WHERE path=?1", params![p])?;
        }
    }
    let todo: Vec<(String, String, Vec<String>, String)> = entries
        .into_iter()
        .filter_map(|(date, path, body)| {
            let ps = passages(&body);
            let h = hash(&ps);
            (known.get(&path) != Some(&h)).then_some((date, path, ps, h))
        })
        .collect();
    {
        let mut s = STATUS.lock().unwrap();
        s.done = 0;
        s.total = todo.len();
        // a few changed entries are caught up quietly; only a big first read shows progress
        if todo.len() > 20 && s.state != State::Error {
            s.state = State::Indexing;
        }
    }
    for (i, (date, path, ps, h)) in todo.iter().enumerate() {
        let vecs = if ps.is_empty() { vec![] } else { embed(ps)? };
        let db = v.db();
        db.execute("DELETE FROM ideas WHERE path=?1", params![path])?;
        if ps.is_empty() {
            // remember the (empty) hash so the entry is not read again
            db.execute("INSERT INTO ideas(path, date, n, text, hash, vec) VALUES (?1, ?2, -1, '', ?3, x'')", params![path, date, h])?;
        }
        for (n, (t, vec)) in ps.iter().zip(&vecs).enumerate() {
            db.execute(
                "INSERT INTO ideas(path, date, n, text, hash, vec) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![path, date, n as i64, t, h, to_blob(vec)],
            )?;
        }
        drop(db);
        STATUS.lock().unwrap().done = i + 1;
    }
    let mut s = STATUS.lock().unwrap();
    if s.state != State::Error {
        s.state = State::Ready;
    }
    Ok(())
}

// ---------- finding ----------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Related {
    pub date: String,
    pub title: String,
    /// 0..1, how close the closest pair of passages is.
    pub score: f32,
    /// What you wrote then.
    pub then: String,
    /// The passage of this entry it lines up with.
    pub now: String,
}

struct Stored {
    date: String,
    text: String,
    vec: Vec<f32>,
}

fn stored(v: &Vault) -> Result<Vec<Stored>> {
    ensure_table(v)?;
    let db = v.db();
    let mut st = db.prepare("SELECT date, text, vec FROM ideas WHERE n >= 0")?;
    let rows = st.query_map([], |r| {
        Ok(Stored { date: r.get(0)?, text: r.get(1)?, vec: from_blob(&r.get::<_, Vec<u8>>(2)?) })
    })?;
    Ok(rows.flatten().collect())
}

fn titles(v: &Vault) -> HashMap<String, String> {
    let db = v.db();
    let Ok(mut st) = db.prepare("SELECT date, title FROM journal") else { return HashMap::new() };
    st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map(|r| r.flatten().collect()).unwrap_or_default()
}

/// Rank other entries by their closest passage to any of `mine`.
fn rank(v: &Vault, mine: &[(String, Vec<f32>)], skip_date: Option<&str>, min: f32, limit: usize) -> Result<Vec<Related>> {
    let mut best: HashMap<String, (f32, String, String)> = HashMap::new();
    for s in stored(v)? {
        if Some(s.date.as_str()) == skip_date {
            continue;
        }
        for (t, q) in mine {
            let score = dot(q, &s.vec);
            let e = best.entry(s.date.clone()).or_insert((f32::MIN, String::new(), String::new()));
            if score > e.0 {
                *e = (score, s.text.clone(), t.clone());
            }
        }
    }
    let names = titles(v);
    let mut out: Vec<Related> = best
        .into_iter()
        .filter(|(_, (s, _, _))| *s >= min)
        .map(|(date, (score, then, now))| Related { title: names.get(&date).cloned().unwrap_or_default(), date, score, then, now })
        .collect();
    out.sort_by(|a, b| b.score.total_cmp(&a.score));
    out.truncate(limit);
    Ok(out)
}

/// Entries that share an idea with the given day's entry. `body` is the text
/// as it stands in the editor, so unsaved writing counts too.
pub fn related(v: &Vault, date: &str, body: &str, limit: usize) -> Result<Vec<Related>> {
    if MODEL.lock().unwrap().is_none() {
        return Ok(vec![]);
    }
    let ps = passages(body);
    if ps.is_empty() {
        return Ok(vec![]);
    }
    let vecs = embed(&ps)?;
    let mine: Vec<(String, Vec<f32>)> = ps.into_iter().zip(vecs).collect();
    rank(v, &mine, Some(date), 0.3, limit)
}

/// Entries whose meaning is close to a free-text question.
pub fn search(v: &Vault, query: &str, limit: usize) -> Result<Vec<Related>> {
    let q = query.trim();
    if q.is_empty() || MODEL.lock().unwrap().is_none() {
        return Ok(vec![]);
    }
    let vecs = embed(&[q.to_string()])?;
    rank(v, &[(q.to_string(), vecs.into_iter().next().unwrap_or_default())], None, 0.2, limit)
}

/// Start the engine on launch if this vault turned it on before (the model is
/// already on disk then, so nothing is downloaded).
pub fn resume(v: Arc<Vault>, models: PathBuf) {
    if enabled(&v) {
        start(v, models);
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passages_skip_headings_and_empty_bullets() {
        let body = "## What happened\nI kept saying yes to every request at work and ran out of time for my own project again.\n\n## Grateful for\n- \n\n## Tomorrow\n- [ ] \n- 09:12 · Missed the bus and walked home along the river at dusk\n";
        let ps = passages(body);
        assert_eq!(ps.len(), 2, "{ps:?}");
        assert!(ps[0].starts_with("I kept saying yes"));
        assert_eq!(ps[1], "Missed the bus and walked home along the river at dusk");
        assert!(passages("## Grateful for\n- \n\n## Tomorrow\n- [ ] \n").is_empty());
    }

    /// Downloads the model (about 23 MB), so it only runs on request:
    /// `cargo test --release ideas -- --ignored`
    #[test]
    #[ignore]
    fn similar_ideas_rank_above_unrelated() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let save = |d: &str, body: &str| {
            crate::journal::save(&v, &crate::journal::Entry { date: d.into(), body: body.into(), ..Default::default() }).unwrap();
        };
        save("2024-02-01", "I said yes to too many things this week and now I have no time left for what actually matters to me.");
        save("2024-05-01", "Tried a new pasta recipe with lemon and garlic, it turned out great and the kitchen smelled amazing.");
        save("2024-09-01", "The bus was late again so I walked home along the river and watched the sunset over the water.");
        let models = dirs_models();
        let m = TextEmbedding::try_new(TextInitOptions::new(EmbeddingModel::AllMiniLML6V2Q).with_cache_dir(models)).unwrap();
        *MODEL.lock().unwrap() = Some(m);
        refresh(&v).unwrap();
        let r = related(&v, "2026-12-16", "I keep overcommitting to other people's requests and never protect time for my own goals.", 5).unwrap();
        assert_eq!(r.first().map(|x| x.date.as_str()), Some("2024-02-01"), "{r:?}");
        let s = search(&v, "cooking dinner", 5).unwrap();
        assert_eq!(s.first().map(|x| x.date.as_str()), Some("2024-05-01"), "{s:?}");
    }

    fn dirs_models() -> PathBuf {
        std::env::temp_dir().join("ltms-test-models")
    }
}
