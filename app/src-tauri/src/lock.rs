//! The global lock: one password for every locked note, kept for the session in memory only.
//! `seal.rs` does the cryptography; this module holds the unlocked master key, stores the keystore
//! in the vault, and locks and unlocks individual notes.
//!
//! What is protected: a locked note's body. Its title (the file name), tags and type stay readable
//! on purpose, so the note can be found, filtered and linked to without the password.

use crate::biometric;
use crate::markdown;
use crate::seal::{Kdf, Key, Keystore, Sealed};
use crate::vault::Vault;
use anyhow::{anyhow, bail, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Serialize;
use serde_yaml::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

static MASTER: Mutex<Option<Key>> = Mutex::new(None);
/// Keys of unlocked solo notes for this session, by note id.
static SOLO: Mutex<Vec<(String, Key)>> = Mutex::new(Vec::new());
static FAILS: Mutex<(u32, Option<Instant>)> = Mutex::new((0, None));

const KEYS_FILE: &str = "keys.json";
/// A copy of the last good lock file, so one damaged file never costs you every locked note.
const KEYS_BACKUP: &str = "keys.json.bak";
pub const MIN_PASSWORD: usize = 8;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub configured: bool,
    pub unlocked: bool,
    /// How many notes with their own password are open right now.
    pub solo_open: usize,
    /// This Mac has Touch ID with a finger enrolled.
    pub bio_available: bool,
    /// Touch ID is turned on for the global lock.
    pub bio_enabled: bool,
    /// The lock file is there but unreadable, and there is no good copy to restore.
    pub damaged: bool,
}

fn master() -> Option<Key> {
    MASTER.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn set_master(k: Option<Key>) {
    *MASTER.lock().unwrap_or_else(|e| e.into_inner()) = k;
}

enum KeyFile {
    Missing,
    Valid(Keystore),
    Damaged,
}

fn read_keyfile(v: &Vault, name: &str) -> KeyFile {
    match std::fs::read_to_string(v.root.join(crate::vault::META).join(name)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => KeyFile::Missing,
        Err(_) => KeyFile::Damaged,
        Ok(text) => match serde_json::from_str::<Keystore>(&text) {
            Ok(k) => KeyFile::Valid(k),
            Err(_) => KeyFile::Damaged,
        },
    }
}

/// The lock file. A damaged one is put back from its copy, when the copy is good.
pub fn keystore(v: &Vault) -> Option<Keystore> {
    match read_keyfile(v, KEYS_FILE) {
        KeyFile::Valid(k) => {
            // a lock file made before copies were kept gets its copy the first time it is seen good
            let meta = v.root.join(crate::vault::META);
            if !meta.join(KEYS_BACKUP).exists() {
                let _ = std::fs::copy(meta.join(KEYS_FILE), meta.join(KEYS_BACKUP));
            }
            Some(k)
        }
        KeyFile::Missing => None,
        KeyFile::Damaged => match read_keyfile(v, KEYS_BACKUP) {
            KeyFile::Valid(k) => {
                eprintln!("The lock file was damaged; restoring it from its copy");
                if let Ok(json) = serde_json::to_value(&k) {
                    let _ = v.write_json(KEYS_FILE, &json);
                }
                Some(k)
            }
            _ => None,
        },
    }
}

/// Write the lock file, read it back to be sure it is good, and keep a copy beside it.
fn save_keystore(v: &Vault, ks: &Keystore) -> Result<()> {
    let meta = v.root.join(crate::vault::META);
    let previous = std::fs::read(meta.join(KEYS_FILE)).ok();
    v.write_json(KEYS_FILE, &serde_json::to_value(ks)?)?;
    if !matches!(read_keyfile(v, KEYS_FILE), KeyFile::Valid(_)) {
        // never leave a lock file that cannot be read again
        if let Some(old) = previous {
            let _ = std::fs::write(meta.join(KEYS_FILE), old);
        }
        bail!("Could not save the lock file, so nothing was changed. Check that the vault folder is writable and has free space.");
    }
    let _ = std::fs::copy(meta.join(KEYS_FILE), meta.join(KEYS_BACKUP));
    Ok(())
}

// ---------- private toggle lists ----------
// A block of an ordinary page, sealed under the global lock. On disk it is one line:
// `cp-sealed:1:` and the base64 of an id and a `Sealed`. The id is what the ciphertext is bound to,
// so a block can be moved or copied to another page of the same vault and still open.

#[derive(serde::Serialize, serde::Deserialize)]
struct Block {
    i: String,
    s: Sealed,
}

fn block_id(i: &str) -> String {
    format!("block:{i}")
}

/// Seal a private toggle's text. The vault must be unlocked.
pub fn seal_block(v: &Vault, text: &str) -> Result<String> {
    let master = master().filter(|_| keystore(v).is_some()).ok_or_else(|| anyhow!("Unlock your notes first"))?;
    let mut raw = [0u8; 12];
    getrandom::fill(&mut raw).map_err(|e| anyhow!("no secure random source: {e}"))?;
    let i: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let s = Sealed::global(&master, &block_id(&i), text.as_bytes())?;
    Ok(format!("{}{}", markdown::SEALED_LINE, URL_SAFE_NO_PAD.encode(serde_json::to_vec(&Block { i, s })?)))
}

/// Open what `seal_block` made. The vault must be unlocked.
pub fn open_block(v: &Vault, sealed: &str) -> Result<String> {
    let master = master().filter(|_| keystore(v).is_some()).ok_or_else(|| anyhow!("Unlock your notes first"))?;
    let damaged = || anyhow!("This private toggle is damaged");
    let b64 = sealed.trim().strip_prefix(markdown::SEALED_LINE).ok_or_else(damaged)?;
    let block: Block = URL_SAFE_NO_PAD.decode(b64).ok().and_then(|j| serde_json::from_slice(&j).ok()).ok_or_else(damaged)?;
    if block.s.v != 1 {
        bail!("This private toggle was made by a newer version of Commonplace");
    }
    let text = block.s.open_global(&master, &block_id(&block.i)).map_err(|_| anyhow!("This private toggle can't be opened with this vault's password. It may have come from another vault, or been changed."))?;
    String::from_utf8(text).map_err(|_| damaged())
}

/// Whether any page holds a private toggle. Like locked notes, their keys live only in the lock file.
fn has_private_blocks(v: &Vault) -> bool {
    walkdir::WalkDir::new(&v.root)
        .follow_links(true)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'))
        .flatten()
        .filter(|e| e.file_type().is_file() && e.path().extension().is_some_and(|x| x == "md"))
        .any(|e| std::fs::read_to_string(e.path()).is_ok_and(|t| t.lines().any(markdown::is_sealed_line)))
}

/// Notes sealed under the global lock. Their keys live only in the lock file.
fn global_locked_notes(v: &Vault) -> i64 {
    v.db()
        .query_row("SELECT COUNT(*) FROM files WHERE path LIKE 'Notes/%' AND fm LIKE '%\"locked\":\"global\"%'", [], |r| r.get(0))
        .unwrap_or(0)
}

pub fn status(v: &Vault) -> Status {
    let configured = keystore(v).is_some();
    Status {
        configured,
        unlocked: master().is_some(),
        solo_open: SOLO.lock().unwrap_or_else(|e| e.into_inner()).len(),
        bio_available: biometric::available(),
        bio_enabled: global_account(v).is_some_and(|a| biometric::enabled(&a)),
        damaged: !configured && matches!(read_keyfile(v, KEYS_FILE), KeyFile::Damaged),
    }
}

/// Forget the master key (zeroed as it is dropped). Open notes stay on screen until the app reloads them.
pub fn lock() {
    set_master(None);
    SOLO.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

fn solo_get(id: &str) -> Option<Key> {
    SOLO.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(i, _)| i == id).map(|(_, k)| k.clone())
}

fn solo_put(id: &str, key: Key) {
    let mut s = SOLO.lock().unwrap_or_else(|e| e.into_inner());
    s.retain(|(i, _)| i != id);
    s.push((id.to_string(), key));
}

fn solo_drop(id: &str) {
    SOLO.lock().unwrap_or_else(|e| e.into_inner()).retain(|(i, _)| i != id);
}

/// Slow down guessing after repeated wrong passwords (the stretching already costs a moment per try).
fn throttle() {
    let f = FAILS.lock().unwrap_or_else(|e| e.into_inner());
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
    // Setting up again would replace the key file, and with it the keys to every note already locked.
    if matches!(read_keyfile(v, KEYS_FILE), KeyFile::Damaged) {
        bail!("The lock file in this vault (.commonplace/keys.json) is damaged, and there is no good copy of it. Nothing was changed. Restore keys.json from a backup of the vault; setting up again would make your locked notes permanently unreadable.");
    }
    let locked = global_locked_notes(v);
    if locked > 0 {
        bail!("{locked} note{} in this vault {} locked, but the lock file (.commonplace/keys.json) is missing. Nothing was changed. Restore it from a backup of the vault; setting up again would make {} permanently unreadable.", if locked == 1 { "" } else { "s" }, if locked == 1 { "is" } else { "are" }, if locked == 1 { "it" } else { "them" });
    }
    if has_private_blocks(v) {
        bail!("This vault has private toggle lists, but the lock file (.commonplace/keys.json) is missing. Nothing was changed. Restore it from a backup of the vault; setting up again would make them permanently unreadable.");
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
            refresh_global_bio(v, &k);
            set_master(Some(k));
            Ok(())
        }
        Err(_) => {
            failed();
            bail!("That password isn't right")
        }
    }
}

// ----- Touch ID for the global lock -----

/// Names this vault's entry in the Keychain, so two vaults never share one.
fn global_account(v: &Vault) -> Option<String> {
    use sha2::{Digest, Sha256};
    let ks = keystore(v)?;
    // the recovery wrap never changes for a vault, so it identifies the keystore across password changes
    let id = Sha256::digest(serde_json::to_string(&serde_json::to_value(&ks).ok()?["recovery"]).ok()?.as_bytes());
    Some(format!("global:{}", id.iter().take(8).map(|b| format!("{b:02x}")).collect::<String>()))
}

fn refresh_global_bio(v: &Vault, key: &Key) {
    if let Some(a) = global_account(v) {
        biometric::refresh(&a, key.as_bytes());
    }
}

pub fn enable_bio(v: &Vault) -> Result<()> {
    let key = master().ok_or_else(|| anyhow!("Unlock locked notes first"))?;
    let acct = global_account(v).ok_or_else(|| anyhow!("Locked notes aren't set up yet"))?;
    biometric::enable(&acct, key.as_bytes())
}

pub fn disable_bio(v: &Vault) {
    if let Some(a) = global_account(v) {
        biometric::disable(&a);
    }
}

/// Unlock with a fingerprint. Fails with a plain message when the password is needed instead.
pub fn unlock_bio(v: &Vault) -> Result<()> {
    let acct = global_account(v).ok_or_else(|| anyhow!("Locked notes aren't set up yet"))?;
    let key = biometric::unlock(&acct, "Unlock your locked notes")?;
    set_master(Some(Key::from_bytes(key)));
    Ok(())
}

pub fn unlock_with_recovery(v: &Vault, phrase: &str) -> Result<()> {
    let ks = keystore(v).ok_or_else(|| anyhow!("Locked notes aren't set up yet"))?;
    throttle();
    match ks.unlock_with_recovery(phrase) {
        Ok(k) => {
            succeeded();
            refresh_global_bio(v, &k);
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

const HIDDEN_TITLE: &str = "Locked note";

pub fn is_hidden(doc: &markdown::Doc) -> bool {
    markdown::get_bool(&doc.fm, "hide_title") == Some(true)
}

pub fn is_hidden_file(v: &Vault, rel: &str) -> bool {
    v.read(rel).is_some_and(|s| is_hidden(&markdown::parse(&s)))
}

/// The file name a note with a hidden title gets: just its id, in the same folder.
fn hidden_rel(rel: &str, id: &str) -> String {
    let dir = rel.rsplit_once('/').map(|x| x.0).unwrap_or("Notes");
    format!("{dir}/lk-{}.md", markdown::safe_filename(id))
}

/// For a locked note with a hidden title: the real title when its key is open, else a placeholder.
pub fn title_of(doc: &markdown::Doc) -> Option<String> {
    if !is_hidden(doc) || !Sealed::looks_sealed(&doc.body) {
        return None;
    }
    let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
    let real = Sealed::from_armor(&doc.body).ok().and_then(|s| session_key(&s, &id).and_then(|k| s.open_title(&k, &id).ok().flatten()));
    Some(real.unwrap_or_else(|| HIDDEN_TITLE.to_string()))
}

/// The real title of a hidden-title note, only when its key is open.
pub fn readable_title(v: &Vault, rel: &str) -> Option<String> {
    let doc = markdown::parse(&v.read(rel)?);
    title_of(&doc).filter(|t| t != HIDDEN_TITLE)
}

/// Seal a new title inside a hidden-title note (the caller has already checked the key is open).
pub fn set_hidden_title(v: &Vault, rel: &str, title: &str) -> Result<()> {
    if title.is_empty() {
        return Ok(());
    }
    let src = v.read(rel).ok_or_else(|| anyhow!("Note not found"))?;
    let doc = markdown::parse(&src);
    let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
    let mut sealed = Sealed::from_armor(&doc.body)?;
    let key = session_key(&sealed, &id).ok_or_else(|| anyhow!("This note is locked. Unlock it first."))?;
    if sealed.open_title(&key, &id)?.as_deref() == Some(title) {
        return Ok(());
    }
    sealed.set_title(&key, &id, title)?;
    let mut doc = doc;
    doc.body = sealed.to_armor()?;
    v.write_unchecked(rel, &markdown::render(&doc))
}

/// Hide the title: seal it inside the note and rename the file to the note's id. Returns the new path.
fn hide_title(v: &Vault, rel: &str, doc: &mut markdown::Doc, sealed: &mut Sealed, key: &Key, id: &str) -> Result<String> {
    sealed.set_title(key, id, &crate::journal::stem(rel))?;
    doc.body = sealed.to_armor()?;
    markdown::set(&mut doc.fm, "hide_title", Value::Bool(true));
    v.write_unchecked(rel, &markdown::render(doc))?;
    let mut new = hidden_rel(rel, id);
    // notes made before ids were unique can share one: give this file its own name
    let mut n = 1;
    while new != rel && v.abs(&new).exists() {
        n += 1;
        new = hidden_rel(rel, &format!("{id} {n}"));
    }
    if new != rel {
        v.rename(rel, &new)?;
    }
    Ok(new)
}

/// Encrypt a note's body under the global lock. Returns the note's path (it changes when the title is hidden).
pub fn lock_note(v: &Vault, rel: &str, hide: bool) -> Result<String> {
    let key = master().ok_or_else(|| anyhow!("Unlock locked notes first"))?;
    let src = v.read(rel).ok_or_else(|| anyhow!("Note not found"))?;
    let mut doc = markdown::parse(&src);
    if Sealed::looks_sealed(&doc.body) {
        bail!("This note is already locked");
    }
    let id = note_id(&mut doc);
    let mut sealed = Sealed::global(&key, &id, doc.body.as_bytes())?;
    doc.body = sealed.to_armor()?;
    markdown::set(&mut doc.fm, "locked", Value::String("global".into()));
    let path = if hide {
        let nk = sealed.note_key_global(&key, &id)?;
        hide_title(v, rel, &mut doc, &mut sealed, &nk, &id)?
    } else {
        v.write_unchecked(rel, &markdown::render(&doc))?;
        rel.to_string()
    };
    scrub_index(v, &[rel, &path]);
    Ok(path)
}

/// The key that opens this sealed note right now, if the session has it.
fn session_key(s: &Sealed, id: &str) -> Option<Key> {
    if s.is_global() { master().and_then(|m| s.note_key_global(&m, id).ok()) } else { solo_key(s, id) }
}

/// The held key of a note with its own password. Two notes can share an id (a copied file), and then
/// the key held under it opens only one of them; using it on the other would destroy that one.
fn solo_key(s: &Sealed, id: &str) -> Option<Key> {
    solo_get(id).filter(|k| s.open_with(k, id).is_ok())
}

/// Decrypt a note for good: it becomes an ordinary note again. Needs the note to be unlocked.
pub fn remove_lock(v: &Vault, rel: &str) -> Result<String> {
    let src = v.read(rel).ok_or_else(|| anyhow!("Note not found"))?;
    let mut doc = markdown::parse(&src);
    let sealed = Sealed::from_armor(&doc.body)?;
    let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
    let key = session_key(&sealed, &id).ok_or_else(|| anyhow!("Unlock this note first"))?;
    doc.body = String::from_utf8(sealed.open_with(&key, &id)?).map_err(|_| anyhow!("damaged locked data"))?;
    let title = if is_hidden(&doc) { sealed.open_title(&key, &id)? } else { None };
    markdown::set(&mut doc.fm, "locked", Value::Null);
    markdown::set(&mut doc.fm, "hide_title", Value::Null);
    v.write_unchecked(rel, &markdown::render(&doc))?;
    solo_drop(&id);
    // a hidden title comes back as the file name
    match title.filter(|t| !t.trim().is_empty()) {
        Some(t) => {
            let new = crate::notes::free_path(v, &t, Some(rel), &crate::notes::folder_of(rel));
            if new != rel {
                v.rename(rel, &new)?;
            }
            Ok(new)
        }
        None => Ok(rel.to_string()),
    }
}

/// After a note is renamed, update `[[old]]` links inside locked notes whose key is open.
/// Closed notes can't be read, so their links keep the old name until they are opened and the note renamed again.
pub fn rewrite_open_links(v: &Vault, old: &str, new: &str, renamed: &str) -> Result<usize> {
    let paths: Vec<String> = {
        let db = v.db();
        let mut st = db.prepare("SELECT path FROM files WHERE module = 'note' AND json_extract(fm, '$.locked') IS NOT NULL AND path != ?1")?;
        let rows = st.query_map([renamed], |r| r.get::<_, String>(0))?.flatten().collect();
        rows
    };
    let mut n = 0;
    for rel in paths {
        let Some(src) = v.read(&rel) else { continue };
        let mut doc = markdown::parse(&src);
        let Ok(sealed) = Sealed::from_armor(&doc.body) else { continue };
        let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
        let Some(key) = session_key(&sealed, &id) else { continue };
        let Some(text) = sealed.open_with(&key, &id).ok().and_then(|b| String::from_utf8(b).ok()) else { continue };
        if let Some(changed) = markdown::rewrite_links(&text, old, new) {
            doc.body = sealed.reseal(&key, &id, changed.as_bytes())?.to_armor()?;
            v.write_unchecked(&rel, &markdown::render(&doc))?;
            n += 1;
        }
    }
    Ok(n)
}

/// A note's text for reading: decrypted when its key is available. The bool says whether it could be read.
pub fn read_body(doc: &markdown::Doc) -> (String, bool) {
    if !Sealed::looks_sealed(&doc.body) {
        return (doc.body.clone(), true);
    }
    let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
    let opened = Sealed::from_armor(&doc.body).ok().and_then(|s| session_key(&s, &id).and_then(|k| s.open_with(&k, &id).ok()));
    match opened.and_then(|b| String::from_utf8(b).ok()) {
        Some(text) => (text, true),
        None => (String::new(), false),
    }
}

/// "global" or "solo" for a sealed note, and whether it has its own recovery key.
pub fn describe(doc: &markdown::Doc) -> (String, bool, bool) {
    match Sealed::from_armor(&doc.body) {
        Ok(s) => {
            let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
            let solo = !s.is_global();
            (if solo { "solo" } else { "global" }.to_string(), s.has_recovery(), solo && biometric::enabled(&format!("note:{id}")))
        }
        Err(_) => (String::new(), false, false),
    }
}

/// Can this note be saved right now? (Plain notes always can.)
pub fn can_write(v: &Vault, rel: &str) -> bool {
    let Some(src) = v.read(rel) else { return true };
    let doc = markdown::parse(&src);
    if !Sealed::looks_sealed(&doc.body) {
        return true;
    }
    let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
    Sealed::from_armor(&doc.body).ok().and_then(|s| session_key(&s, &id)).is_some()
}

/// The file text to store when a locked note is saved: new content under the same lock.
pub fn seal_for_save(existing: &markdown::Doc, new_body: &str) -> Result<String> {
    let id = markdown::get_str(&existing.fm, "id").unwrap_or_default();
    let old = Sealed::from_armor(&existing.body)?;
    let key = session_key(&old, &id).ok_or_else(|| anyhow!("This note is locked. Unlock it first."))?;
    old.reseal(&key, &id, new_body.as_bytes())?.to_armor()
}

// ----- notes with their own password -----

/// Lock a note with a password of its own. Returns a recovery phrase (shown once) if one was asked for.
/// The note stays open for the session, so you can keep writing.
/// Returns the note's new path (it changes when the title is hidden) and the recovery phrase, if asked for.
pub fn lock_note_solo(v: &Vault, rel: &str, password: &str, recovery: bool, hide: bool, kdf: Kdf) -> Result<(String, Option<String>)> {
    check_password(password)?;
    let src = v.read(rel).ok_or_else(|| anyhow!("Note not found"))?;
    let mut doc = markdown::parse(&src);
    if Sealed::looks_sealed(&doc.body) {
        bail!("This note is already locked");
    }
    let id = note_id(&mut doc);
    let (mut sealed, phrase) = Sealed::solo(password, &id, doc.body.as_bytes(), recovery, kdf)?;
    let key = sealed.note_key_solo(password, &id)?;
    doc.body = sealed.to_armor()?;
    markdown::set(&mut doc.fm, "locked", Value::String("solo".into()));
    let path = if hide {
        hide_title(v, rel, &mut doc, &mut sealed, &key, &id)?
    } else {
        v.write_unchecked(rel, &markdown::render(&doc))?;
        rel.to_string()
    };
    solo_put(&id, key);
    scrub_index(v, &[rel, &path]);
    Ok((path, phrase))
}

fn solo_sealed(v: &Vault, rel: &str) -> Result<(markdown::Doc, Sealed, String)> {
    let src = v.read(rel).ok_or_else(|| anyhow!("Note not found"))?;
    let doc = markdown::parse(&src);
    let sealed = Sealed::from_armor(&doc.body)?;
    if sealed.is_global() {
        bail!("This note uses the global password");
    }
    let id = markdown::get_str(&doc.fm, "id").unwrap_or_default();
    Ok((doc, sealed, id))
}

pub fn unlock_solo(v: &Vault, rel: &str, password: &str) -> Result<()> {
    let (_doc, sealed, id) = solo_sealed(v, rel)?;
    throttle();
    match sealed.note_key_solo(password, &id) {
        Ok(k) => {
            succeeded();
            biometric::refresh(&format!("note:{id}"), k.as_bytes());
            solo_put(&id, k);
            Ok(())
        }
        Err(_) => {
            failed();
            bail!("That password isn't right")
        }
    }
}

pub fn unlock_solo_recovery(v: &Vault, rel: &str, phrase: &str) -> Result<()> {
    let (_doc, sealed, id) = solo_sealed(v, rel)?;
    throttle();
    match sealed.note_key_recovery(phrase, &id) {
        Ok(k) => {
            succeeded();
            solo_put(&id, k);
            Ok(())
        }
        Err(e) => {
            failed();
            Err(e)
        }
    }
}

fn solo_id(v: &Vault, rel: &str) -> Result<String> {
    Ok(solo_sealed(v, rel)?.2)
}

pub fn enable_solo_bio(v: &Vault, rel: &str) -> Result<()> {
    let (_, sealed, id) = solo_sealed(v, rel)?;
    let key = solo_key(&sealed, &id).ok_or_else(|| anyhow!("Unlock this note first"))?;
    biometric::enable(&format!("note:{id}"), key.as_bytes())
}

pub fn disable_solo_bio(v: &Vault, rel: &str) -> Result<()> {
    biometric::disable(&format!("note:{}", solo_id(v, rel)?));
    Ok(())
}

pub fn unlock_solo_bio(v: &Vault, rel: &str) -> Result<()> {
    let id = solo_id(v, rel)?;
    let key = biometric::unlock(&format!("note:{id}"), "Unlock this note")?;
    solo_put(&id, Key::from_bytes(key));
    Ok(())
}

/// New password for one note. With `old`, it is checked; right after a recovery unlock pass None.
pub fn change_solo_password(v: &Vault, rel: &str, old: Option<&str>, new: &str, kdf: Kdf) -> Result<()> {
    check_password(new)?;
    let (mut doc, mut sealed, id) = solo_sealed(v, rel)?;
    let key = match old {
        Some(o) => {
            throttle();
            sealed.note_key_solo(o, &id).map_err(|_| { failed(); anyhow!("The current password isn't right") })?
        }
        None => solo_key(&sealed, &id).ok_or_else(|| anyhow!("Unlock this note first"))?,
    };
    succeeded();
    sealed.change_solo_password(&key, &id, new, kdf)?;
    doc.body = sealed.to_armor()?;
    v.write_unchecked(rel, &markdown::render(&doc))?;
    solo_put(&id, key);
    Ok(())
}

/// Remove everything the index knew about a note's old plaintext: the "Thought this before" passages
/// (stored as text) under any of its paths, then the write-ahead log, so nothing lingers in index.db.
fn scrub_index(v: &Vault, paths: &[&str]) {
    {
        let db = v.db();
        for p in paths {
            let _ = db.execute("DELETE FROM ideas WHERE path = ?1", [p]); // the table only exists once that feature is on
        }
        let _ = db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    // earlier plain-text versions kept in the history must not outlive the lock either
    for p in paths {
        v.drop_history(p);
    }
}

/// The unlocked keys are process-wide, so tests that use them take turns (shared with other modules' tests).
#[cfg(test)]
pub fn test_turn() -> std::sync::MutexGuard<'static, ()> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner())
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
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Wifi codes", "permanent", "The router password is swordfish-42.", "").unwrap();
        assert!(setup(&v, "short", Kdf::FAST).is_err(), "too short");
        let phrase = setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        assert_eq!(phrase.split_whitespace().count(), 24);
        lock_note(&v, &n.path, false).unwrap();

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
        remove_lock(&v, &n.path).unwrap();
        assert!(v.read(&n.path).unwrap().contains("swordfish-43"));
        assert!(!crate::notes::get(&v, &n.path).unwrap().lock.is_empty() == false);
        lock();
    }

    #[test]
    fn a_note_with_its_own_password_is_independent_of_the_global_lock() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Safe combo", "permanent", "Left 12, right 7, left 31.", "").unwrap();
        let other = crate::notes::create(&v, "Door code", "permanent", "Door code is 4821.", "").unwrap();
        setup(&v, "the global password", Kdf::FAST).unwrap();
        assert!(lock_note_solo(&v, &n.path, "tiny", false, false, Kdf::FAST).is_err());
        let phrase = lock_note_solo(&v, &n.path, "only this note", true, false, Kdf::FAST).unwrap().1.unwrap();
        lock_note(&v, &other.path, false).unwrap();

        // no plaintext anywhere; flagged as solo, with a recovery key
        assert!(!v.read(&n.path).unwrap().contains("Left 12"));
        let got = crate::notes::get(&v, &n.path).unwrap();
        assert_eq!((got.lock.as_str(), got.readable, got.recovery), ("solo", true, true), "stays open after locking");
        assert!(got.body.contains("Left 12"));
        assert_eq!(status(&v).solo_open, 1);

        // editing keeps it sealed
        let mut e = got.clone();
        e.body = "Left 13, right 7.".into();
        crate::notes::save(&v, &e).unwrap();
        assert!(!v.read(&n.path).unwrap().contains("Left 13"));

        // locking everything closes both kinds; the global password does NOT open the solo note
        lock();
        assert_eq!(status(&v).solo_open, 0);
        unlock(&v, "the global password").unwrap();
        assert!(crate::notes::get(&v, &other.path).unwrap().readable, "global note opens");
        let shut = crate::notes::get(&v, &n.path).unwrap();
        assert!(!shut.readable && shut.lock == "solo", "solo note stays shut");
        assert!(crate::notes::save(&v, &e).is_err());
        assert!(unlock_solo(&v, &n.path, "the global password").is_err());
        assert!(unlock_solo(&v, &other.path, "x").is_err(), "a global note has no solo password");
        unlock_solo(&v, &n.path, "only this note").unwrap();
        assert!(crate::notes::get(&v, &n.path).unwrap().body.contains("Left 13"));

        // forgot the password: the recovery key opens it, then a new password is set
        lock();
        assert!(unlock_solo_recovery(&v, &n.path, "abandon abandon abandon").is_err());
        unlock_solo_recovery(&v, &n.path, &phrase).unwrap();
        change_solo_password(&v, &n.path, None, "a brand new one", Kdf::FAST).unwrap();
        lock();
        assert!(unlock_solo(&v, &n.path, "only this note").is_err());
        unlock_solo(&v, &n.path, "a brand new one").unwrap();
        // changing with the old password
        change_solo_password(&v, &n.path, Some("a brand new one"), "and another", Kdf::FAST).unwrap();
        assert!(change_solo_password(&v, &n.path, Some("wrong"), "whatever long", Kdf::FAST).is_err());
        // the recovery key still works after password changes
        lock();
        unlock_solo_recovery(&v, &n.path, &phrase).unwrap();

        // no recovery requested: there is none
        let m = crate::notes::create(&v, "No recovery", "permanent", "text", "").unwrap();
        lock_note_solo(&v, &m.path, "password one", false, false, Kdf::FAST).unwrap();
        assert!(!crate::notes::get(&v, &m.path).unwrap().recovery);
        lock();
        assert!(unlock_solo_recovery(&v, &m.path, &phrase).is_err());

        // removing a solo lock needs it open, then the note is plain again
        assert!(remove_lock(&v, &n.path).is_err(), "cannot remove a lock while the note is shut");
        unlock_solo(&v, &n.path, "and another").unwrap();
        remove_lock(&v, &n.path).unwrap();
        assert!(v.read(&n.path).unwrap().contains("Left 13"));
        assert_eq!(crate::notes::get(&v, &n.path).unwrap().lock, "");
        lock();
    }

    #[test]
    fn a_copied_note_with_the_same_id_cannot_be_resealed_with_the_others_key() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        v.write("Notes/One.md", "---\nid: same\n---\nfirst body").unwrap();
        v.write("Notes/Two.md", "---\nid: same\n---\nsecond body").unwrap();
        let (one, _) = lock_note_solo(&v, "Notes/One.md", "password number one", false, false, Kdf::FAST).unwrap();
        lock_note_solo(&v, "Notes/Two.md", "password number two", false, false, Kdf::FAST).unwrap();
        // the key now held under the shared id is Two's
        assert!(!can_write(&v, &one));
        let doc = markdown::parse(&v.read(&one).unwrap());
        assert!(seal_for_save(&doc, "").is_err());
        lock();
    }

    #[test]
    fn two_old_notes_sharing_an_id_do_not_overwrite_each_other_when_hidden() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        v.write("Notes/One.md", "---\nid: same\n---\nfirst body").unwrap();
        v.write("Notes/Two.md", "---\nid: same\n---\nsecond body").unwrap();
        setup(&v, "the global password", Kdf::FAST).unwrap();
        let a = lock_note(&v, "Notes/One.md", true).unwrap();
        let b = lock_note(&v, "Notes/Two.md", true).unwrap();
        assert_ne!(a, b);
        assert!(v.read(&a).is_some() && v.read(&b).is_some());
        lock();
    }

    #[test]
    fn a_hidden_title_is_nowhere_on_disk_or_in_the_index() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Therapy session notes", "permanent", "Talked about my mother.", "").unwrap();
        setup(&v, "the global password", Kdf::FAST).unwrap();
        let path = lock_note(&v, &n.path, true).unwrap();

        // the file is named by id; neither its name nor its contents nor the index say what it is
        assert!(path.starts_with("Notes/lk-") && path != n.path);
        assert!(!v.abs(&n.path).exists());
        let raw = v.read(&path).unwrap();
        assert!(!raw.contains("Therapy") && !raw.contains("mother"));
        let idx_title: String = v.db().query_row("SELECT title FROM files WHERE path=?1", [&path], |r| r.get(0)).unwrap();
        let fts_hits: i64 = v.db().query_row("SELECT count(*) FROM fts WHERE fts MATCH 'therapy'", [], |r| r.get(0)).unwrap();
        assert_eq!((idx_title.as_str(), fts_hits), ("Locked note", 0));

        // open: the real title shows, in the note and in lists; rename keeps the file name
        let got = crate::notes::get(&v, &path).unwrap();
        assert_eq!(got.title, "Therapy session notes");
        assert_eq!(crate::notes::list(&v, None, None).unwrap()[0].title, "Therapy session notes");
        let mut edit = got.clone();
        edit.title = "Weekly check-in".into();
        edit.body = "Changed my mind.".into();
        let saved = crate::notes::save(&v, &edit).unwrap();
        assert_eq!((saved.path.as_str(), saved.title.as_str()), (path.as_str(), "Weekly check-in"));
        assert!(!v.read(&path).unwrap().contains("check-in"));

        // closed: only the placeholder, and the note can't be saved
        lock();
        assert_eq!(crate::notes::get(&v, &path).unwrap().title, "Locked note");
        assert_eq!(crate::notes::list(&v, None, None).unwrap()[0].title, "Locked note");
        unlock(&v, "the global password").unwrap();

        // removing the lock brings the title back as the file name
        let back = remove_lock(&v, &path).unwrap();
        assert_eq!(back, "Notes/Weekly check-in.md");
        let plain = crate::notes::get(&v, &back).unwrap();
        assert_eq!((plain.title.as_str(), plain.lock.as_str()), ("Weekly check-in", ""));
        assert!(plain.body.contains("Changed my mind"));
        lock();
    }

    #[test]
    fn renaming_a_note_updates_links_in_open_locked_notes_only() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let target = crate::notes::create(&v, "Old name", "permanent", "t", "").unwrap();
        let open = crate::notes::create(&v, "Open secret", "permanent", "See [[Old name]] for more.", "").unwrap();
        let shut = crate::notes::create(&v, "Shut secret", "permanent", "Also [[Old name]].", "").unwrap();
        setup(&v, "the global password", Kdf::FAST).unwrap();
        lock_note(&v, &open.path, false).unwrap();
        lock_note_solo(&v, &shut.path, "only this note", false, false, Kdf::FAST).unwrap();
        // close the solo note, keep the global one open
        lock();
        unlock(&v, "the global password").unwrap();

        let mut t = crate::notes::get(&v, &target.path).unwrap();
        t.title = "New name".into();
        crate::notes::save(&v, &t).unwrap();

        assert!(crate::notes::get(&v, &open.path).unwrap().body.contains("[[New name]]"), "open locked note updated");
        unlock_solo(&v, &shut.path, "only this note").unwrap();
        assert!(crate::notes::get(&v, &shut.path).unwrap().body.contains("[[Old name]]"), "closed note keeps the old link");
        lock();
    }

    #[test]
    fn locked_notes_contribute_nothing_to_meaning_search() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Diary", "permanent", "I am afraid of the dentist and I never told anyone about it.", "").unwrap();
        // "Thought this before" keeps passages of ordinary notes as plain text in the index
        v.db().execute_batch("CREATE TABLE IF NOT EXISTS ideas(path TEXT, module TEXT, date TEXT, n INTEGER, text TEXT, hash TEXT, vec BLOB)").unwrap();
        v.db().execute("INSERT INTO ideas VALUES (?1, 'note', '', 0, 'I am afraid of the dentist', 'h', x'')", [&n.path]).unwrap();
        setup(&v, "the global password", Kdf::FAST).unwrap();
        let path = lock_note(&v, &n.path, true).unwrap();
        let left: i64 = v.db().query_row("SELECT count(*) FROM ideas WHERE text LIKE '%dentist%'", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0, "stored passages are removed the moment a note is locked");
        // and nothing is left to read for meaning later: the indexed body is empty
        let body: String = v.db().query_row("SELECT body FROM files WHERE path=?1", [&path], |r| r.get(0)).unwrap();
        assert!(crate::ideas::passages(&body).is_empty());
        lock();
    }

    #[test]
    fn a_damaged_lock_file_is_restored_from_its_copy() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Secret", "permanent", "swordfish", "").unwrap();
        setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        lock_note(&v, &n.path, false).unwrap();
        lock();
        // the lock file gets truncated (a sync tool, a crash, a manual edit)
        std::fs::write(v.abs(".commonplace/keys.json"), "{ \"trunc").unwrap();
        assert!(status(&v).configured, "restored from the copy kept beside it");
        unlock(&v, "a long enough passphrase").unwrap();
        assert!(crate::notes::get(&v, &n.path).unwrap().body.contains("swordfish"), "the locked note still opens");
        lock();
    }

    #[test]
    fn setup_never_replaces_a_damaged_lock_file() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Secret", "permanent", "swordfish", "").unwrap();
        setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        lock_note(&v, &n.path, false).unwrap();
        lock();
        // damaged, and the copy is gone too
        std::fs::write(v.abs(".commonplace/keys.json"), "{ \"trunc").unwrap();
        std::fs::remove_file(v.abs(".commonplace/keys.json.bak")).unwrap();
        let st = status(&v);
        assert!(!st.configured && st.damaged, "reported as damaged");
        let err = setup(&v, "another passphrase here", Kdf::FAST).unwrap_err().to_string();
        assert!(err.contains("damaged"), "{err}");
        // the damaged file is exactly as it was, so a restored copy can still be dropped in
        assert_eq!(std::fs::read_to_string(v.abs(".commonplace/keys.json")).unwrap(), "{ \"trunc");
    }

    #[test]
    fn setup_refuses_when_notes_are_locked_but_the_lock_file_is_missing() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Secret", "permanent", "swordfish", "").unwrap();
        setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        lock_note(&v, &n.path, false).unwrap();
        lock();
        std::fs::remove_file(v.abs(".commonplace/keys.json")).unwrap();
        std::fs::remove_file(v.abs(".commonplace/keys.json.bak")).unwrap();
        let err = setup(&v, "another passphrase here", Kdf::FAST).unwrap_err().to_string();
        assert!(err.contains("1 note") && err.contains("missing"), "{err}");
        assert!(!v.abs(".commonplace/keys.json").exists(), "nothing was written");
    }

    #[test]
    fn an_older_lock_file_gets_its_copy_when_first_seen() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        std::fs::remove_file(v.abs(".commonplace/keys.json.bak")).unwrap(); // as a vault from before copies were kept
        assert!(status(&v).configured);
        assert!(v.abs(".commonplace/keys.json.bak").exists());
        lock();
    }

    #[test]
    fn a_first_setup_still_works_in_a_vault_without_locked_notes() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        crate::notes::create(&v, "Plain", "permanent", "nothing secret", "").unwrap();
        assert!(!status(&v).damaged);
        setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        assert!(v.abs(".commonplace/keys.json.bak").exists(), "a copy is kept from the start");
        lock();
    }

    #[test]
    fn locking_a_note_removes_its_saved_plain_versions() {
        let _turn = test_turn();
        let (_d, v) = vault();
        lock();
        let n = crate::notes::create(&v, "Router", "permanent", "password hunter2", "").unwrap();
        let _ = crate::notes::get(&v, &n.path).unwrap();
        // an outside edit then an app save leaves a plain version in the history
        std::fs::write(v.abs(&n.path), std::fs::read_to_string(v.abs(&n.path)).unwrap().replace("hunter2", "hunter3")).unwrap();
        v.write(&n.path, &std::fs::read_to_string(v.abs(&n.path)).unwrap().replace("hunter3", "hunter4")).unwrap();
        assert!(v.abs(&format!(".commonplace/history/{}", n.path)).exists(), "a plain version was kept");
        setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        lock_note(&v, &n.path, false).unwrap();
        assert!(!v.abs(&format!(".commonplace/history/{}", n.path)).exists(), "locking removed the plain copies");
        lock();
    }

    #[test]
    fn a_private_toggle_seals_opens_and_stays_out_of_what_is_read() {
        let _turn = test_turn();
        let (dir, v) = vault();
        lock();
        assert!(seal_block(&v, "x").is_err(), "no lock set up");
        setup(&v, "correct horse battery", Kdf::FAST).unwrap();
        let sealed = seal_block(&v, "the zebra code is 4711\n- more").unwrap();
        assert!(crate::markdown::is_sealed_line(&format!("> {sealed}")), "{sealed}");
        assert!(!sealed.contains("zebra") && !sealed.contains('\n'));
        assert_eq!(open_block(&v, &sealed).unwrap(), "the zebra code is 4711\n- more");
        assert_ne!(sealed, seal_block(&v, "the zebra code is 4711\n- more").unwrap(), "a fresh key every time");

        let page = format!("before\n\n> [!private]- Bank\n> {sealed}\n\nafter the block\n");
        v.write("Notes/Page.md", &page).unwrap();
        assert_eq!(v.read("Notes/Page.md").unwrap(), page, "the file keeps the ciphertext");
        let indexed: String = v.db().query_row("SELECT body FROM files WHERE path='Notes/Page.md'", [], |r| r.get(0)).unwrap();
        assert!(indexed.contains("Bank") && indexed.contains("after the block") && !indexed.contains("cp-sealed"), "{indexed}");
        assert!(!crate::ideas::passages(&page).join(" ").contains("cp-sealed"));
        let linked = crate::notes::link_first_mention(&page, "after").unwrap();
        assert!(linked.contains(&sealed) && linked.contains("[[after]]"));

        lock();
        assert!(open_block(&v, &sealed).is_err() && seal_block(&v, "x").is_err(), "locked");
        unlock(&v, "correct horse battery").unwrap();
        let mut broken = sealed.clone();
        broken.pop();
        assert!(open_block(&v, &broken).is_err());

        // losing the lock file must not let a new one replace it while a toggle needs it
        lock();
        std::fs::remove_file(dir.path().join(".commonplace/keys.json")).unwrap();
        let e = setup(&v, "another password entirely", Kdf::FAST).unwrap_err().to_string();
        assert!(e.contains("private toggle"), "{e}");
    }
}
