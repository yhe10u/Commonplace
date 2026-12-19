//! Encryption for locked notes (and, later, logins). Nothing here touches the vault or the UI:
//! it turns bytes into sealed text and back, so it can be tested on its own.
//!
//! Design, in short:
//! * Every locked note has a random 256-bit **note key**. The body is sealed with it
//!   (XChaCha20-Poly1305, fresh random nonce on every save, note id bound as associated data).
//! * The note key is **wrapped** by another key, depending on the lock type:
//!   - global: the vault's **master key**, itself wrapped by the global password (and a recovery key);
//!   - solo: a key stretched from that note's own password (and an optional recovery key).
//! * Passwords are stretched with Argon2id; the parameters travel with the data so they can be raised later.
//! * A wrong password is detected by the authentication tag failing to verify, so no password check is stored.
//! * Changing a password re-wraps keys only; bodies are never re-encrypted.
//!
//! Keys are zeroed from memory when dropped.

#![allow(dead_code)] // wired into notes and the UI in the next steps

use anyhow::{anyhow, bail, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop};

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
pub const ARMOR_BEGIN: &str = "-----BEGIN COMMONPLACE LOCKED NOTE-----";
pub const ARMOR_END: &str = "-----END COMMONPLACE LOCKED NOTE-----";

/// A 256-bit secret. Wiped when dropped; never printed.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct Key([u8; 32]);

impl Key {
    pub fn random() -> Result<Key> {
        let mut k = [0u8; 32];
        getrandom::fill(&mut k).map_err(|e| anyhow!("no secure random source: {e}"))?;
        Ok(Key(k))
    }
    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
    pub fn from_bytes(b: [u8; 32]) -> Key {
        Key(b)
    }
    fn from_slice(b: &[u8]) -> Result<Key> {
        let a: [u8; 32] = b.try_into().map_err(|_| anyhow!("key has the wrong length"))?;
        Ok(Key(a))
    }
}

impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Key(…)")
    }
}

fn rand_bytes<const N: usize>() -> Result<[u8; N]> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| anyhow!("no secure random source: {e}"))?;
    Ok(b)
}

// ---------- password stretching ----------

/// Argon2id cost. Stored next to what it protects, so it can change later.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Kdf {
    /// memory in KiB
    pub m: u32,
    /// passes
    pub t: u32,
    /// lanes
    pub p: u32,
}

impl Kdf {
    /// 256 MiB, 3 passes: a few hundred milliseconds on a current Mac.
    pub const STRONG: Kdf = Kdf { m: 256 * 1024, t: 3, p: 1 };
    /// Cheap settings for tests only.
    #[cfg(test)]
    pub const FAST: Kdf = Kdf { m: 8, t: 1, p: 1 };

    /// Reject costs read from a file that are absurdly low (weak) or high (a way to hang the app).
    fn check(&self) -> Result<()> {
        #[cfg(not(test))]
        if self.m < 16 * 1024 || self.t < 2 {
            bail!("This lock uses weaker password stretching than allowed");
        }
        if self.m > 1024 * 1024 || self.t > 20 || self.p == 0 || self.p > 8 {
            bail!("This lock uses unreasonable password stretching settings");
        }
        Ok(())
    }

    fn derive(&self, password: &str, salt: &[u8]) -> Result<Key> {
        self.check()?;
        let params = Params::new(self.m, self.t, self.p, Some(32)).map_err(|e| anyhow!("bad Argon2 settings: {e}"))?;
        let mut out = [0u8; 32];
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password_into(password.as_bytes(), salt, &mut out)
            .map_err(|e| anyhow!("password stretching failed: {e}"))?;
        let k = Key(out);
        out.zeroize();
        Ok(k)
    }
}

// ---------- wrapping one key with another ----------

/// A key sealed by another key: nonce plus ciphertext, as base64.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Wrapped {
    n: String,
    c: String,
}

fn aead(key: &Key) -> XChaCha20Poly1305 {
    XChaCha20Poly1305::new(key.as_bytes().into())
}

fn encrypt(key: &Key, msg: &[u8], aad: &[u8]) -> Result<([u8; 24], Vec<u8>)> {
    let nonce = rand_bytes::<24>()?;
    let ct = aead(key).encrypt(XNonce::from_slice(&nonce), Payload { msg, aad }).map_err(|_| anyhow!("encryption failed"))?;
    Ok((nonce, ct))
}

fn decrypt(key: &Key, nonce: &[u8], ct: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    if nonce.len() != 24 {
        bail!("damaged locked data");
    }
    aead(key).decrypt(XNonce::from_slice(nonce), Payload { msg: ct, aad }).map_err(|_| anyhow!("Wrong password or damaged data"))
}

/// What a key is wrapped for. Mixed into the authentication, so a wrap made for one purpose
/// cannot be replayed for another (a note key cannot pose as a master key, or move to another note).
fn wrap_aad(purpose: &str, id: &str) -> Vec<u8> {
    format!("commonplace/v1/wrap/{purpose}/{id}").into_bytes()
}

pub fn wrap(kek: &Key, key: &Key, purpose: &str, id: &str) -> Result<Wrapped> {
    let (n, c) = encrypt(kek, key.as_bytes(), &wrap_aad(purpose, id))?;
    Ok(Wrapped { n: B64.encode(n), c: B64.encode(c) })
}

pub fn unwrap(kek: &Key, w: &Wrapped, purpose: &str, id: &str) -> Result<Key> {
    let n = B64.decode(&w.n).map_err(|_| anyhow!("damaged locked data"))?;
    let c = B64.decode(&w.c).map_err(|_| anyhow!("damaged locked data"))?;
    let mut plain = decrypt(kek, &n, &c, &wrap_aad(purpose, id))?;
    let k = Key::from_slice(&plain);
    plain.zeroize();
    k
}

/// A key wrapped by a password: the salt and cost to stretch it, and the wrap.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PasswordWrap {
    kdf: Kdf,
    salt: String,
    wrapped: Wrapped,
}

impl PasswordWrap {
    pub fn new(password: &str, key: &Key, purpose: &str, id: &str, kdf: Kdf) -> Result<PasswordWrap> {
        if password.is_empty() {
            bail!("Choose a password");
        }
        let salt = rand_bytes::<16>()?;
        let kek = kdf.derive(password, &salt)?;
        Ok(PasswordWrap { kdf, salt: B64.encode(salt), wrapped: wrap(&kek, key, purpose, id)? })
    }

    pub fn open(&self, password: &str, purpose: &str, id: &str) -> Result<Key> {
        let salt = B64.decode(&self.salt).map_err(|_| anyhow!("damaged locked data"))?;
        let kek = self.kdf.derive(password, &salt)?;
        unwrap(&kek, &self.wrapped, purpose, id)
    }
}

// ---------- recovery keys ----------

/// Make a recovery key: 24 words, shown to the user once. Returns the words and the key they stand for.
pub fn new_recovery() -> Result<(String, Key)> {
    let entropy = rand_bytes::<32>()?;
    let phrase = bip39::Mnemonic::from_entropy(&entropy).map_err(|e| anyhow!("recovery key failed: {e}"))?.to_string();
    Ok((phrase, recovery_key(&entropy)))
}

/// The key a recovery phrase stands for. Typos are caught by the phrase's built-in checksum.
pub fn recovery_from_phrase(phrase: &str) -> Result<Key> {
    let m = bip39::Mnemonic::parse_normalized(&phrase.trim().to_lowercase().split_whitespace().collect::<Vec<_>>().join(" "))
        .map_err(|_| anyhow!("That recovery key isn't valid. Check the 24 words and their order."))?;
    let mut e = m.to_entropy();
    let k = recovery_key(&e);
    e.zeroize();
    Ok(k)
}

fn recovery_key(entropy: &[u8]) -> Key {
    let mut h = Sha256::new();
    h.update(b"commonplace/v1/recovery");
    h.update(entropy);
    let mut out = [0u8; 32];
    out.copy_from_slice(&h.finalize());
    let k = Key(out);
    out.zeroize();
    k
}

// ---------- the vault's global lock ----------

/// Stored in `.commonplace/keys.json`. Holds the master key twice, sealed by the password and by the
/// recovery key. Never holds anything usable without one of them.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Keystore {
    pub v: u8,
    password: PasswordWrap,
    recovery: Wrapped,
}

const MASTER: &str = "master";

impl Keystore {
    /// Set up the global lock. Returns the keystore, the recovery phrase to show once, and the unlocked master key.
    pub fn create(password: &str, kdf: Kdf) -> Result<(Keystore, String, Key)> {
        let master = Key::random()?;
        let (phrase, rk) = new_recovery()?;
        let ks = Keystore { v: 1, password: PasswordWrap::new(password, &master, MASTER, "vault", kdf)?, recovery: wrap(&rk, &master, MASTER, "vault")? };
        Ok((ks, phrase, master))
    }

    pub fn unlock(&self, password: &str) -> Result<Key> {
        self.password.open(password, MASTER, "vault")
    }

    pub fn unlock_with_recovery(&self, phrase: &str) -> Result<Key> {
        unwrap(&recovery_from_phrase(phrase)?, &self.recovery, MASTER, "vault")
    }

    /// New password, same master key (so every locked note stays readable). Needs the unlocked key.
    pub fn change_password(&mut self, master: &Key, new_password: &str, kdf: Kdf) -> Result<()> {
        self.password = PasswordWrap::new(new_password, master, MASTER, "vault", kdf)?;
        Ok(())
    }
}

// ---------- a locked note ----------

/// How a note's key is wrapped.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "lock", rename_all = "lowercase")]
pub enum Lock {
    /// The note key is wrapped by the vault's master key.
    Global { key: Wrapped },
    /// The note key is wrapped by this note's own password, and optionally a recovery key.
    Solo { password: PasswordWrap, #[serde(default, skip_serializing_if = "Option::is_none")] recovery: Option<Wrapped> },
}

/// A sealed note: how to get its key, then the encrypted body.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Sealed {
    pub v: u8,
    #[serde(flatten)]
    pub lock: Lock,
    n: String,
    c: String,
    /// The note's title, sealed with the note key, when the title is hidden.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    t: Option<Wrapped>,
}

const NOTE_KEY: &str = "note-key";

fn title_aad(id: &str) -> Vec<u8> {
    format!("commonplace/v1/title/{id}").into_bytes()
}

fn body_aad(id: &str) -> Vec<u8> {
    format!("commonplace/v1/body/{id}").into_bytes()
}

fn seal_with(key: &Key, id: &str, plaintext: &[u8]) -> Result<(String, String)> {
    let (n, c) = encrypt(key, plaintext, &body_aad(id))?;
    Ok((B64.encode(n), B64.encode(c)))
}

impl Sealed {
    /// Seal for the global lock.
    pub fn global(master: &Key, id: &str, plaintext: &[u8]) -> Result<Sealed> {
        let note = Key::random()?;
        let (n, c) = seal_with(&note, id, plaintext)?;
        Ok(Sealed { v: 1, lock: Lock::Global { key: wrap(master, &note, NOTE_KEY, id)? }, n, c, t: None })
    }

    /// Seal with the note's own password. With `recovery`, also returns a recovery phrase to show once.
    pub fn solo(password: &str, id: &str, plaintext: &[u8], recovery: bool, kdf: Kdf) -> Result<(Sealed, Option<String>)> {
        let note = Key::random()?;
        let (n, c) = seal_with(&note, id, plaintext)?;
        let (rec, phrase) = if recovery {
            let (phrase, rk) = new_recovery()?;
            (Some(wrap(&rk, &note, NOTE_KEY, id)?), Some(phrase))
        } else {
            (None, None)
        };
        Ok((Sealed { v: 1, lock: Lock::Solo { password: PasswordWrap::new(password, &note, NOTE_KEY, id, kdf)?, recovery: rec }, n, c, t: None }, phrase))
    }

    pub fn has_recovery(&self) -> bool {
        matches!(self.lock, Lock::Solo { recovery: Some(_), .. })
    }

    pub fn is_global(&self) -> bool {
        matches!(self.lock, Lock::Global { .. })
    }

    fn open_body(&self, note: &Key, id: &str) -> Result<Vec<u8>> {
        let n = B64.decode(&self.n).map_err(|_| anyhow!("damaged locked data"))?;
        let c = B64.decode(&self.c).map_err(|_| anyhow!("damaged locked data"))?;
        decrypt(note, &n, &c, &body_aad(id))
    }

    /// Open a globally locked note with the unlocked master key.
    pub fn open_global(&self, master: &Key, id: &str) -> Result<Vec<u8>> {
        match &self.lock {
            Lock::Global { key } => self.open_body(&unwrap(master, key, NOTE_KEY, id)?, id),
            Lock::Solo { .. } => bail!("This note has its own password"),
        }
    }

    /// The note key for a solo note, from its password. Keep it for the session to save without asking again.
    pub fn note_key_solo(&self, password: &str, id: &str) -> Result<Key> {
        match &self.lock {
            Lock::Solo { password: pw, .. } => pw.open(password, NOTE_KEY, id),
            Lock::Global { .. } => bail!("This note uses the global password"),
        }
    }

    pub fn note_key_recovery(&self, phrase: &str, id: &str) -> Result<Key> {
        match &self.lock {
            Lock::Solo { recovery: Some(r), .. } => unwrap(&recovery_from_phrase(phrase)?, r, NOTE_KEY, id),
            Lock::Solo { recovery: None, .. } => bail!("This note has no recovery key"),
            Lock::Global { .. } => bail!("Use the vault's recovery key for this note"),
        }
    }

    pub fn note_key_global(&self, master: &Key, id: &str) -> Result<Key> {
        match &self.lock {
            Lock::Global { key } => unwrap(master, key, NOTE_KEY, id),
            Lock::Solo { .. } => bail!("This note has its own password"),
        }
    }

    pub fn open_with(&self, note: &Key, id: &str) -> Result<Vec<u8>> {
        self.open_body(note, id)
    }

    /// Hide the note's title inside the encrypted data (replaces any earlier one).
    pub fn set_title(&mut self, note: &Key, id: &str, title: &str) -> Result<()> {
        let (n, c) = encrypt(note, title.as_bytes(), &title_aad(id))?;
        self.t = Some(Wrapped { n: B64.encode(n), c: B64.encode(c) });
        Ok(())
    }

    /// The hidden title, if this note has one.
    pub fn open_title(&self, note: &Key, id: &str) -> Result<Option<String>> {
        let Some(w) = &self.t else { return Ok(None) };
        let n = B64.decode(&w.n).map_err(|_| anyhow!("damaged locked data"))?;
        let c = B64.decode(&w.c).map_err(|_| anyhow!("damaged locked data"))?;
        Ok(Some(String::from_utf8(decrypt(note, &n, &c, &title_aad(id))?).map_err(|_| anyhow!("damaged locked data"))?))
    }

    /// Save new content under the same lock: new nonce, same note key, same wrap.
    pub fn reseal(&self, note: &Key, id: &str, plaintext: &[u8]) -> Result<Sealed> {
        let (n, c) = seal_with(note, id, plaintext)?;
        Ok(Sealed { v: self.v, lock: self.lock.clone(), n, c, t: self.t.clone() })
    }

    /// Give a solo note a new password. Needs the note key (already unlocked).
    pub fn change_solo_password(&mut self, note: &Key, id: &str, new_password: &str, kdf: Kdf) -> Result<()> {
        match &mut self.lock {
            Lock::Solo { password, .. } => {
                *password = PasswordWrap::new(new_password, note, NOTE_KEY, id, kdf)?;
                Ok(())
            }
            Lock::Global { .. } => bail!("This note uses the global password"),
        }
    }

    // ----- text form, for a note file's body -----

    pub fn to_armor(&self) -> Result<String> {
        let json = serde_json::to_vec(self)?;
        let b = B64.encode(json);
        let lines: Vec<&str> = b.as_bytes().chunks(76).map(|c| std::str::from_utf8(c).unwrap_or("")).collect();
        Ok(format!("{ARMOR_BEGIN}\n{}\n{ARMOR_END}\n", lines.join("\n")))
    }

    pub fn from_armor(text: &str) -> Result<Sealed> {
        let t = text.trim();
        let inner = t.strip_prefix(ARMOR_BEGIN).and_then(|s| s.trim_end().strip_suffix(ARMOR_END)).ok_or_else(|| anyhow!("Not a locked note"))?;
        let compact: String = inner.split_whitespace().collect();
        let json = B64.decode(compact).map_err(|_| anyhow!("damaged locked data"))?;
        let s: Sealed = serde_json::from_slice(&json).map_err(|_| anyhow!("damaged locked data"))?;
        if s.v != 1 {
            bail!("This note was locked by a newer version of Commonplace");
        }
        Ok(s)
    }

    pub fn looks_sealed(text: &str) -> bool {
        text.trim_start().starts_with(ARMOR_BEGIN)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const K: Kdf = Kdf::FAST;

    #[test]
    fn global_lock_round_trip_and_password_change() {
        let (mut ks, phrase, master) = Keystore::create("correct horse", K).unwrap();
        let sealed = Sealed::global(&master, "note-1", b"bank pin 1234").unwrap();
        assert!(!sealed.to_armor().unwrap().contains("1234"), "plaintext never appears");

        // a fresh session: unlock with the password
        let m = ks.unlock("correct horse").unwrap();
        assert_eq!(sealed.open_global(&m, "note-1").unwrap(), b"bank pin 1234");
        assert!(ks.unlock("wrong").is_err());

        // recovery key opens the same master key
        let m2 = ks.unlock_with_recovery(&phrase).unwrap();
        assert_eq!(sealed.open_global(&m2, "note-1").unwrap(), b"bank pin 1234");
        assert_eq!(phrase.split_whitespace().count(), 24);
        // typo in the phrase is rejected
        let bad = phrase.replacen(phrase.split_whitespace().next().unwrap(), "zoo", 1);
        assert!(ks.unlock_with_recovery(&bad).is_err());

        // new password: old one stops working, notes still open
        ks.change_password(&m, "new passphrase", K).unwrap();
        assert!(ks.unlock("correct horse").is_err());
        let m3 = ks.unlock("new passphrase").unwrap();
        assert_eq!(sealed.open_global(&m3, "note-1").unwrap(), b"bank pin 1234");
    }

    #[test]
    fn solo_lock_is_independent_of_the_global_password() {
        let (ks, _p, master) = Keystore::create("global pw", K).unwrap();
        let (solo, phrase) = Sealed::solo("only for this note", "n2", b"secret recipe", true, K).unwrap();
        assert!(phrase.is_some());
        // neither the global password nor the master key opens it
        assert!(solo.open_global(&master, "n2").is_err());
        assert!(solo.note_key_solo("global pw", "n2").is_err());
        let _ = ks;
        let key = solo.note_key_solo("only for this note", "n2").unwrap();
        assert_eq!(solo.open_with(&key, "n2").unwrap(), b"secret recipe");
        // recovery key works for this note only
        let rk = solo.note_key_recovery(&phrase.unwrap(), "n2").unwrap();
        assert_eq!(solo.open_with(&rk, "n2").unwrap(), b"secret recipe");
        // no recovery requested: none exists
        let (plain, none) = Sealed::solo("pw", "n3", b"x", false, K).unwrap();
        assert!(none.is_none() && plain.note_key_recovery("anything", "n3").is_err());
    }

    #[test]
    fn saving_uses_a_new_nonce_and_keeps_the_lock() {
        let (_ks, _p, master) = Keystore::create("pw", K).unwrap();
        let a = Sealed::global(&master, "n", b"v1").unwrap();
        let key = a.note_key_global(&master, "n").unwrap();
        let b = a.reseal(&key, "n", b"v1").unwrap();
        assert_ne!(a.to_armor().unwrap(), b.to_armor().unwrap(), "same text, different ciphertext");
        assert_eq!(b.open_global(&master, "n").unwrap(), b"v1");
        let c = a.reseal(&key, "n", b"version two").unwrap();
        assert_eq!(c.open_global(&master, "n").unwrap(), b"version two");
    }

    #[test]
    fn tampering_and_swapping_are_detected() {
        let (_ks, _p, master) = Keystore::create("pw", K).unwrap();
        let s = Sealed::global(&master, "a", b"hello").unwrap();
        // moved to another note id (copied file or swapped body)
        assert!(s.open_global(&master, "b").is_err());
        // a flipped byte in the body
        let mut t = s.clone();
        let mut c = B64.decode(&t.c).unwrap();
        c[0] ^= 1;
        t.c = B64.encode(c);
        assert!(t.open_global(&master, "a").is_err());
        // a note key cannot be passed off as a master key
        let nk = s.note_key_global(&master, "a").unwrap();
        assert!(s.open_global(&nk, "a").is_err());
        // another vault's master key does not open it
        let (_ks2, _p2, other) = Keystore::create("pw", K).unwrap();
        assert!(s.open_global(&other, "a").is_err());
    }

    #[test]
    fn armor_round_trip_and_garbage() {
        let (_ks, _p, master) = Keystore::create("pw", K).unwrap();
        let s = Sealed::global(&master, "a", "pässwörd ✓".as_bytes()).unwrap();
        let text = s.to_armor().unwrap();
        assert!(Sealed::looks_sealed(&text));
        assert!(text.lines().all(|l| l.len() <= 80));
        let back = Sealed::from_armor(&text).unwrap();
        assert_eq!(back.open_global(&master, "a").unwrap(), "pässwörd ✓".as_bytes());
        assert!(Sealed::from_armor("just a normal note").is_err());
        assert!(Sealed::from_armor(&format!("{ARMOR_BEGIN}\n!!!\n{ARMOR_END}")).is_err());
    }

    #[test]
    fn solo_password_change_rewraps_without_touching_the_body() {
        let (mut s, _) = Sealed::solo("old", "n", b"data", false, K).unwrap();
        let body_before = (s.n.clone(), s.c.clone());
        let key = s.note_key_solo("old", "n").unwrap();
        s.change_solo_password(&key, "n", "new", K).unwrap();
        assert_eq!((s.n.clone(), s.c.clone()), body_before);
        assert!(s.note_key_solo("old", "n").is_err());
        let k2 = s.note_key_solo("new", "n").unwrap();
        assert_eq!(s.open_with(&k2, "n").unwrap(), b"data");
    }

    #[test]
    fn unreasonable_stretching_settings_are_refused() {
        let hang = Kdf { m: 8 * 1024 * 1024, t: 3, p: 1 };
        assert!(PasswordWrap::new("pw", &Key::random().unwrap(), "x", "y", hang).is_err());
        assert!(PasswordWrap::new("", &Key::random().unwrap(), "x", "y", K).is_err(), "empty password refused");
    }

    #[test]
    fn strong_settings_work_and_take_a_noticeable_moment() {
        let t = std::time::Instant::now();
        let (ks, _p, _m) = Keystore::create("a real passphrase", Kdf::STRONG).unwrap();
        ks.unlock("a real passphrase").unwrap();
        let ms = t.elapsed().as_millis();
        assert!(ms > 200, "stretching should cost something, took {ms} ms");
    }
}
