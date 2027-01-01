//! "Thought this before": finds journal entries and notes that share an idea
//! with the one you are reading, even when the words differ.
//!
//! A small sentence model (all-MiniLM-L6-v2, quantized, about 23 MB) runs on
//! this Mac. It turns each passage of an entry into a list of 384 numbers that
//! stands for its meaning; passages about the same thing get similar numbers.
//! The model is downloaded once into the app's data folder; after that no text
//! leaves the Mac. The numbers live in `.commonplace/index.db` (rebuildable) and are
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
    let db = v.db();
    // tables from before notes were read have no `module` column: start them over
    let has_module = db
        .prepare("SELECT 1 FROM pragma_table_info('ideas') WHERE name='module'")
        .and_then(|mut st| st.exists([]))
        .unwrap_or(false);
    let exists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='ideas'")
        .and_then(|mut st| st.exists([]))
        .unwrap_or(false);
    if exists && !has_module {
        db.execute_batch("DROP TABLE ideas;")?;
    }
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS ideas(path TEXT NOT NULL, module TEXT NOT NULL, date TEXT NOT NULL, n INTEGER NOT NULL,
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
    for raw in body.lines().filter(|l| !crate::markdown::is_sealed_line(l)) {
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
        let mut st = db.prepare(
            "SELECT 'journal', j.date, j.path, COALESCE(f.body,'') FROM journal j LEFT JOIN files f ON f.path=j.path
             UNION ALL
             SELECT 'note', COALESCE(json_extract(fm,'$.created'), date(mtime,'unixepoch','localtime'), ''), path, body
               FROM files WHERE module='note'",
        )?;
        let entries: Vec<(String, String, String, String)> =
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.flatten().collect();
        let mut st = db.prepare("SELECT path, hash FROM ideas GROUP BY path")?;
        let known: HashMap<String, String> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.flatten().collect();
        (entries, known)
    };
    let live: std::collections::HashSet<&str> = entries.iter().map(|e| e.2.as_str()).collect();
    {
        let db = v.db();
        for p in known.keys().filter(|p| !live.contains(p.as_str())) {
            db.execute("DELETE FROM ideas WHERE path=?1", params![p])?;
        }
    }
    let todo: Vec<(String, String, String, Vec<String>, String)> = entries
        .into_iter()
        .filter_map(|(module, date, path, body)| {
            let ps = passages(&body);
            // the date is part of the hash so a note's changed date is picked up
            let h = hash(&[ps.clone(), vec![date.clone()]].concat());
            (known.get(&path) != Some(&h)).then_some((module, date, path, ps, h))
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
    for (i, (module, date, path, ps, h)) in todo.iter().enumerate() {
        let vecs = if ps.is_empty() { vec![] } else { embed(ps)? };
        let db = v.db();
        db.execute("DELETE FROM ideas WHERE path=?1", params![path])?;
        if ps.is_empty() {
            // remember the (empty) hash so the entry is not read again
            db.execute("INSERT INTO ideas(path, module, date, n, text, hash, vec) VALUES (?1, ?2, ?3, -1, '', ?4, x'')", params![path, module, date, h])?;
        }
        for (n, (t, vec)) in ps.iter().zip(&vecs).enumerate() {
            db.execute(
                "INSERT INTO ideas(path, module, date, n, text, hash, vec) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![path, module, date, n as i64, t, h, to_blob(vec)],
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
    pub path: String,
    /// "journal" or "note".
    pub module: String,
    /// The day of a journal entry, or the day a note was created.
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
    path: String,
    module: String,
    date: String,
    text: String,
    vec: Vec<f32>,
}

fn stored(v: &Vault) -> Result<Vec<Stored>> {
    ensure_table(v)?;
    let db = v.db();
    let mut st = db.prepare("SELECT path, module, date, text, vec FROM ideas WHERE n >= 0")?;
    let rows = st.query_map([], |r| {
        Ok(Stored { path: r.get(0)?, module: r.get(1)?, date: r.get(2)?, text: r.get(3)?, vec: from_blob(&r.get::<_, Vec<u8>>(4)?) })
    })?;
    Ok(rows.flatten().collect())
}

fn titles(v: &Vault) -> HashMap<String, String> {
    let db = v.db();
    let Ok(mut st) = db.prepare(
        "SELECT path, title FROM journal UNION ALL SELECT path, title FROM files WHERE module='note'",
    ) else { return HashMap::new() };
    st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map(|r| r.flatten().collect()).unwrap_or_default()
}

/// Rank other entries by their closest passage to any of `mine`.
/// Everyday diary sentences on unrelated topics. Their average, mixed with the
/// average of your own passages, is the "sounds like a journal" direction that
/// every entry shares; taking it out before comparing leaves what an entry is
/// actually about. The built-in part keeps this steady while a journal is young.
const GENERIC: [&str; 16] = [
    "Today was a normal day, I woke up, went to class and came home.",
    "I feel tired tonight and I am going to sleep early.",
    "Had lunch with a friend and we talked for a while.",
    "It rained all afternoon so I stayed inside.",
    "Work was busy today, lots of small tasks.",
    "I watched a movie in the evening and relaxed.",
    "Went for a walk and bought some groceries on the way back.",
    "I am grateful for my family and friends.",
    "Tomorrow I need to finish my assignment and clean my room.",
    "I felt a bit anxious today but it got better later.",
    "Spent the morning reading and drinking coffee.",
    "The commute was long and the traffic was bad.",
    "I learned something new today and it felt good.",
    "Called home and caught up with everyone.",
    "Not much happened today, just a quiet day.",
    "I want to be more productive and take better care of myself.",
];
static GENERIC_MEAN: Mutex<Option<Vec<f32>>> = Mutex::new(None);

fn center(all: &[Stored]) -> Result<Vec<f32>> {
    let generic = {
        let cached = GENERIC_MEAN.lock().unwrap().clone();
        match cached {
            Some(g) => g,
            None => {
                let vs = embed(&GENERIC.iter().map(|s| s.to_string()).collect::<Vec<_>>())?;
                let g = mean(vs.iter().map(|v| v.as_slice()));
                *GENERIC_MEAN.lock().unwrap() = Some(g.clone());
                g
            }
        }
    };
    if all.is_empty() {
        return Ok(generic);
    }
    // the journal's own average counts more as it grows
    let own = mean(all.iter().map(|s| s.vec.as_slice()));
    let w = (all.len() as f32 / (all.len() as f32 + 40.0)).min(0.8);
    Ok(generic.iter().zip(&own).map(|(g, o)| g * (1.0 - w) + o * w).collect())
}

fn mean<'a>(vs: impl Iterator<Item = &'a [f32]>) -> Vec<f32> {
    let mut sum: Vec<f32> = vec![];
    let mut n = 0.0f32;
    for v in vs {
        if sum.is_empty() {
            sum = vec![0.0; v.len()];
        }
        sum.iter_mut().zip(v).for_each(|(a, b)| *a += b);
        n += 1.0;
    }
    sum.iter_mut().for_each(|a| *a /= n.max(1.0));
    sum
}

fn centered(v: &[f32], c: &[f32]) -> Vec<f32> {
    let mut out: Vec<f32> = v.iter().zip(c).map(|(a, b)| a - b).collect();
    let n = out.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
    out.iter_mut().for_each(|x| *x /= n);
    out
}

fn rank(v: &Vault, mine: &[(String, Vec<f32>)], skip_path: Option<&str>, only: Option<&str>, min: f32, limit: usize) -> Result<Vec<Related>> {
    let mut best: HashMap<String, (f32, String, String, String, String)> = HashMap::new();
    let all = stored(v)?;
    let c = center(&all)?;
    let prep = |x: &[f32]| centered(x, &c);
    let mine: Vec<(String, Vec<f32>)> = mine.iter().map(|(t, q)| (t.clone(), prep(q))).collect();
    for s in all {
        if Some(s.path.as_str()) == skip_path || only.is_some_and(|m| m != s.module) {
            continue;
        }
        let sv = prep(&s.vec);
        for (t, q) in &mine {
            let score = dot(q, &sv);
            let e = best.entry(s.path.clone()).or_insert((f32::MIN, String::new(), String::new(), s.module.clone(), s.date.clone()));
            if score > e.0 {
                e.0 = score;
                e.1 = s.text.clone();
                e.2 = t.clone();
            }
        }
    }
    let names = titles(v);
    let mut out: Vec<Related> = best
        .into_iter()
        .filter(|(_, (s, ..))| *s >= min)
        .map(|(path, (score, then, now, module, date))| Related {
            title: names.get(&path).cloned().unwrap_or_default(),
            path,
            module,
            date,
            score,
            then,
            now,
        })
        .collect();
    out.sort_by(|a, b| b.score.total_cmp(&a.score));
    out.truncate(limit);
    Ok(out)
}

/// Entries and notes that share an idea with the page at `path`. `body` is the
/// text as it stands in the editor, so unsaved writing counts too. `only`
/// keeps one module ("journal" or "note").
pub fn related(v: &Vault, path: &str, body: &str, only: Option<&str>, limit: usize) -> Result<Vec<Related>> {
    if MODEL.lock().unwrap().is_none() {
        return Ok(vec![]);
    }
    let ps = passages(body);
    if ps.is_empty() {
        return Ok(vec![]);
    }
    let vecs = embed(&ps)?;
    let mine: Vec<(String, Vec<f32>)> = ps.into_iter().zip(vecs).collect();
    rank(v, &mine, Some(path), only, 0.2, limit)
}

/// Entries whose meaning is close to a free-text question.
pub fn search(v: &Vault, query: &str, only: Option<&str>, limit: usize) -> Result<Vec<Related>> {
    let q = query.trim();
    if q.is_empty() || MODEL.lock().unwrap().is_none() {
        return Ok(vec![]);
    }
    let vecs = embed(&[q.to_string()])?;
    rank(v, &[(q.to_string(), vecs.into_iter().next().unwrap_or_default())], None, only, 0.12, limit)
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
        let r = related(&v, &jp("2026-12-16"), "I keep overcommitting to other people's requests and never protect time for my own goals.", None, 5).unwrap();
        assert_eq!(r.first().map(|x| x.date.as_str()), Some("2024-02-01"), "{r:?}");
        let s = search(&v, "cooking dinner", None, 5).unwrap();
        assert_eq!(s.first().map(|x| x.date.as_str()), Some("2024-05-01"), "{s:?}");
    }

    /// Quality report on a labelled set of entries: for each entry, are the
    /// entries sharing its theme ranked above unrelated ones, and where should
    /// the cut-off sit? `IDEAS_EVAL=path cargo test --release ideas_eval -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn ideas_eval() {
        let Ok(file) = std::env::var("IDEAS_EVAL") else { return };
        let rows: Vec<(String, String, String)> = std::fs::read_to_string(file).unwrap().lines().filter(|l| !l.trim().is_empty())
            .map(|l| { let p: Vec<&str> = l.splitn(3, '|').collect(); (p[0].into(), p[1].into(), p[2].into()) }).collect();
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        for (_, d, body) in &rows {
            crate::journal::save(&v, &crate::journal::Entry { date: d.clone(), body: body.clone(), ..Default::default() }).unwrap();
        }
        let name = std::env::var("IDEAS_MODEL").unwrap_or_default();
        let model = match name.as_str() {
            "bge-small" => EmbeddingModel::BGESmallENV15Q,
            "para-ml" => EmbeddingModel::ParaphraseMLMiniLML12V2Q,
            "gte-base" => EmbeddingModel::GTEBaseENV15Q,
            "e5-ml" => EmbeddingModel::MultilingualE5Small,
            "bge-base" => EmbeddingModel::BGEBaseENV15Q,
            _ => EmbeddingModel::AllMiniLML6V2Q,
        };
        let m = TextEmbedding::try_new(TextInitOptions::new(model).with_cache_dir(dirs_models())).unwrap();
        *MODEL.lock().unwrap() = Some(m);
        refresh(&v).unwrap();
        let theme: HashMap<String, String> = rows.iter().map(|(t, d, _)| (d.clone(), t.clone())).collect();
        let (mut same, mut diff) = (vec![], vec![]);
        let mut top1 = (0, 0);
        for (t, d, body) in &rows {
            let r = rank_all(&v, d, body);
            for x in &r {
                if t != "noise" && theme[&x.date] == *t { same.push(x.score) } else { diff.push(x.score) }
            }
            if t != "noise" {
                top1.1 += 1;
                if r.first().is_some_and(|x| theme[&x.date] == *t) { top1.0 += 1 } else {
                    eprintln!("MISS {t} {d}: top is {} ({:.2})", r.first().map(|x| theme[&x.date].as_str()).unwrap_or("-"), r.first().map(|x| x.score).unwrap_or(0.0));
                }
            }
        }
        eprintln!("TOP1 {}/{}", top1.0, top1.1);
        let mut best = (0.0f32, 0.0f32, 0usize, 0usize);
        for i in 0..80 {
            let cut = 0.1 + i as f32 * 0.01;
            let hit = same.iter().filter(|s| **s >= cut).count();
            let fp = diff.iter().filter(|s| **s >= cut).count();
            let p = hit as f32 / (hit + fp).max(1) as f32;
            let r = hit as f32 / same.len().max(1) as f32;
            let f = if p + r > 0.0 { 2.0 * p * r / (p + r) } else { 0.0 };
            if f > best.0 { best = (f, cut, hit, fp) }
        }
        eprintln!("BEST cut {:.2}: finds {}/{} same-idea pairs, {} unrelated shown, F1 {:.2}", best.1, best.2, same.len(), best.3, best.0);
    }

    fn rank_all(v: &Vault, date: &str, body: &str) -> Vec<Related> {
        let ps = passages(body);
        let vecs = embed(&ps).unwrap();
        let mine: Vec<(String, Vec<f32>)> = ps.into_iter().zip(vecs).collect();
        rank(v, &mine, Some(&jp(date)), None, -1.0, 100).unwrap()
    }

    fn jp(date: &str) -> String {
        crate::journal::path_for(crate::journal::parse_date(date).unwrap())
    }

    fn dirs_models() -> PathBuf {
        std::env::temp_dir().join("commonplace-test-models")
    }
}
