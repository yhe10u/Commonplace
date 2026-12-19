//! The global lock: one password for every locked note, kept for the session in memory only.
//! `seal.rs` does the cryptography; this module holds the unlocked master key, stores the keystore
//! in the vault, and locks and unlocks individual notes.
//!
//! What is protected: a locked note's body. Its title (the file name), tags and type stay readable
//! on purpose, so the note can be found, filtered and linked to without the password.

use crate::markdown;
use crate::seal::{Kdf, Key, Keystore, Sealed};
use crate::vault::Vault;
use anyhow::{anyhow, bail, Result};
use serde::Serialize;
use serde_yaml::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

static MASTER: Mutex<Option<Key>> = Mutex::new(None);
static FAILS: Mutex<(u32, Option<Instant>)> = Mutex::new((0, None));

const KEYS_FILE: &str = "keys.json";
pub const MIN_PASSWORD: usize = 8;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub configured: bool,
    pub unlocked: bool,
}

fn master() -> Option<Key> {
    MASTER.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn set_master(k: Option<Key>) {
    *MASTER.lock().unwrap_or_else(|e| e.into_inner()) = k;
}

pub fn keystore(v: &Vault) -> Option<Keystore> {
    v.read_json(KEYS_FILE).and_then(|j| serde_json::from_value(j).ok())
}

fn save_keystore(v: &Vault, ks: &Keystore) -> Result<()> {
    v.write_json(KEYS_FILE, &serde_json::to_value(ks)?)
}

pub fn status(v: &Vault) -> Status {
    Status { configured: keystore(v).is_some(), unlocked: master().is_some() }
}

pub fn is_unlocked() -> bool {
    master().is_some()
}

/// Forget the master key (zeroed as it is dropped). Open notes stay on screen until the app reloads them.
pub fn lock() {
    set_master(None);
}

/// Slow down guessing after repeated wrong passwords (the stretching already costs a moment per try).
fn throttle() {
    let mut f = FAILS.lock().unwrap_or_else(|e| e.into_inner());
    if let (n, Some(at)) = (f.0, f.1) {
        if n >= 4 {
            let wait = Duration::from_secs((1u64 << (n - 4).min(5)).min(30));
            if let Some(left) = wait.checked_sub(at.elapsed()) {
                drop(f);
                std::thread::sleep(left);
            }
        }
    }
}

fn failed() {
    let mut f = FAILS.lock().unwrap_or_else(|e| e.into_inner());
    f.0 += 1;
    f.1 = Some(Instant::now());
}

fn succeeded() {
    *FAILS.lock().unwrap_or_else(|e| e.into_inner()) = (0, None);
}

fn check_password(p: &str) -> Result<()> {
    if p.chars().count() < MIN_PASSWORD {
        bail!("Use at least {MIN_PASSWORD} characters. A few random words make a strong password.");
    }
    Ok(())
}

/// Set up the global lock. Returns the 24-word recovery key, to be shown once. Leaves the vault unlocked.
pub fn setup(v: &Vault, password: &str, kdf: Kdf) -> Result<String> {
    if keystore(v).is_some() {
        bail!("Locked notes are already set up");
    }
    check_password(password)?;
    let (ks, phrase, key) = Keystore::create(password, kdf)?;
    save_keystore(v, &ks)?;
    set_master(Some(key));
    Ok(phrase)
}

pub fn unlock(v: &Vault, password: &str) -> Result<()> {
    let ks = keystore(v).ok_or_else(|| anyhow!("Locked notes aren't set up yet"))?;
    throttle();
    match ks.unlock(password) {
        Ok(k) => {
            succeeded();
            set_master(Some(k));
            Ok(())
        }
        Err(_) => {
            failed();
            bail!("That password isn't right")
        }
    }
}

pub fn unlock_with_recovery(v: &Vault, phrase: &str) -> Result<()> {
    let ks = keystore(v).ok_or_else(|| anyhow!("Locked notes aren't set up yet"))?;
    throttle();
    match ks.unlock_with_recovery(phrase) {
        Ok(k) => {
            succeeded();
            set_master(Some(k));
            Ok(())
        }
        Err(e) => {
            failed();
            Err(e)
        }
    }
}

/// New password. With `old`, it is checked first; when the vault was just opened with the recovery key
/// (already unlocked), pass None.
pub fn change_password(v: &Vault, old: Option<&str>, new: &str, kdf: Kdf) -> Result<()> {
    let mut ks = keystore(v).ok_or_else(|| anyhow!("Locked notes aren't set up yet"))?;
    check_password(new)?;
    let key = match old {
        Some(o) => {
            throttle();
            ks.unlock(o).map_err(|_| { failed(); anyhow!("The current password isn't right") })?
        }
        None => master().ok_or_else(|| anyhow!("Unlock locked notes first"))?,
    };
    succeeded();
    ks.change_password(&key, new, kdf)?;
    save_keystore(v, &ks)?;
    set_master(Some(key));
    Ok(())
}

// ---------- individual notes ----------

fn note_id(doc: &mut markdown::Doc) -> String {
    match markdown::get_str(&doc.fm, "id") {
        Some(id) if !id.is_empty() => id,
        _ => {
            let id = crate::notes::now_id();
            markdown::set(&mut doc.fm, "id", Value::String(id.clone()));
            id
        }
    }
}

pub fn is_sealed_file(v: &Vault, rel: &str) -> bool {
    v.read(rel).is_some_and(|s| Sealed::looks_sealed(&markdown::parse(&s).body))
}

/// Encrypt a note's body under the global lock.
pub fn lock_note(v: &Vault, rel: &str) -> Result<()> {
    let key = master().ok_or_else(|| anyhow!("Unlock locked notes first"))?;
    let src = v.read(rel).ok_or_else(|| anyhow!("Note not found"))?;
    let mut doc = markdown::parse(&src);
    if Sealed::looks_sealed(&doc.body) {
        bail!("This note is already locked");
    }
    let id = note_id(&mut doc);
    let sealed = Sealed::global(&key, &id, doc.body.as_bytes())?;
    doc.body = sealed.to_armor()?;
    markdown::set(&mut doc.fm, "locked", Value::String("global".into()));
    v.write_unchecked(rel, &markdown::render(&doc))?;
    scrub_index(v);
    Ok(())
}

/// Decrypt a note for good: it becomes an ordinary note again.
pub fn unlock_note_for_good(v: &Vault, rel: &str) -> Result<()> {
    let key = master().ok_or_else(|| anyhow!("Unlock locked notes first"))?;
    let src = v.read(rel).ok_or_else(|| anyhow!("Note not found"))?;
    let mut doc = markdown::parse(&src);
    let sealed = Sealed::from_armor(&doc.body)?;
    let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
    doc.body = String::from_utf8(sealed.open_global(&key, &id)?).map_err(|_| anyhow!("damaged locked data"))?;
    markdown::set(&mut doc.fm, "locked", Value::Null);
    v.write_unchecked(rel, &markdown::render(&doc))
}

/// A note's text for reading: decrypted when the vault is unlocked. The bool says whether it could be read.
pub fn read_body(doc: &markdown::Doc) -> (String, bool) {
    if !Sealed::looks_sealed(&doc.body) {
        return (doc.body.clone(), true);
    }
    let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
    let opened = master().and_then(|k| Sealed::from_armor(&doc.body).ok().and_then(|s| s.open_global(&k, &id).ok()));
    match opened.and_then(|b| String::from_utf8(b).ok()) {
        Some(text) => (text, true),
        None => (String::new(), false),
    }
}

/// The file text to store when a locked note is saved: new content under the same lock.
pub fn seal_for_save(existing: &markdown::Doc, new_body: &str) -> Result<String> {
    let key = master().ok_or_else(|| anyhow!("This note is locked. Unlock it first."))?;
    let id = markdown::get_str(&existing.fm, "id").unwrap_or_default();
    let old = Sealed::from_armor(&existing.body)?;
    let note_key = old.note_key_global(&key, &id)?;
    old.reseal(&note_key, &id, new_body.as_bytes())?.to_armor()
}

/// Overwrite freed index pages and drop the write-ahead log, so a note's old plaintext does not linger in index.db.
fn scrub_index(v: &Vault) {
    let db = v.db();
    let _ = db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault() -> (tempfile::TempDir, Vault) {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        (dir, v)
    }

    #[test]
    fn locking_a_note_hides_it_from_files_search_and_the_index() {
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Wifi codes", "permanent", "The router password is swordfish-42.", "").unwrap();
        assert!(setup(&v, "short", Kdf::FAST).is_err(), "too short");
        let phrase = setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        assert_eq!(phrase.split_whitespace().count(), 24);
        lock_note(&v, &n.path).unwrap();

        // on disk: no plaintext, but title and type are still readable
        let raw = v.read(&n.path).unwrap();
        assert!(!raw.contains("swordfish"), "plaintext on disk");
        assert!(raw.contains("locked: global"));
        // in the index: not searchable, no excerpt
        let hits: i64 = v.db().query_row("SELECT count(*) FROM fts WHERE fts MATCH 'swordfish'", [], |r| r.get(0)).unwrap();
        assert_eq!(hits, 0);
        let listed = crate::notes::list(&v, None, None).unwrap();
        assert_eq!(listed[0].excerpt, "");
        assert!(listed[0].locked);

        // unlocked: readable, editable, still encrypted on disk
        let got = crate::notes::get(&v, &n.path).unwrap();
        assert!(got.readable && got.body.contains("swordfish-42"));
        let mut edit = got.clone();
        edit.body = "New router password: swordfish-43".into();
        crate::notes::save(&v, &edit).unwrap();
        assert!(!v.read(&n.path).unwrap().contains("swordfish"));
        assert!(crate::notes::get(&v, &n.path).unwrap().body.contains("swordfish-43"));

        // locked session: unreadable, and saving is refused (the lock is never overwritten)
        lock();
        let shut = crate::notes::get(&v, &n.path).unwrap();
        assert!(!shut.readable && shut.body.is_empty() && shut.lock == "global");
        assert!(crate::notes::save(&v, &edit).is_err());
        assert!(v.write(&n.path, "---\nid: x\n---\nplain overwrite").is_err(), "plain overwrite of a locked file refused");
        assert!(unlock(&v, "wrong password").is_err());
        unlock(&v, "a long enough passphrase").unwrap();
        assert!(crate::notes::get(&v, &n.path).unwrap().readable);

        // recovery key opens it too; new password works; old one stops
        lock();
        unlock_with_recovery(&v, &phrase).unwrap();
        change_password(&v, None, "another passphrase!", Kdf::FAST).unwrap();
        lock();
        assert!(unlock(&v, "a long enough passphrase").is_err());
        unlock(&v, "another passphrase!").unwrap();

        // remove the lock for good
        unlock_note_for_good(&v, &n.path).unwrap();
        assert!(v.read(&n.path).unwrap().contains("swordfish-43"));
        assert!(!crate::notes::get(&v, &n.path).unwrap().lock.is_empty() == false);
        lock();
    }
}
