//! Touch ID as a shortcut for locked notes.
//!
//! How it works, and what it is not: when you turn Touch ID on, the key that opens your locked
//! notes is stored in your login Keychain. To use it, macOS asks for your fingerprint first
//! (LocalAuthentication), and only then does the app read the key back. That is convenient, but it
//! is a weaker promise than the password: the key now sits in your Keychain, protected by your Mac
//! login and FileVault, rather than only by something you remember. (Keychain items that the
//! fingerprint itself protects need a paid Apple Developer signature, which this app doesn't have.)
//!
//! Like iOS, Touch ID stops working and asks for the password again after 48 hours without one,
//! after the Mac restarts, and whenever the enrolled fingerprints change.

use anyhow::{anyhow, bail, Result};
use base64::Engine;
use objc2::rc::Retained;
use objc2_foundation::{NSError, NSString};
use objc2_local_authentication::{LAContext, LAPolicy};
use security_framework::passwords::{delete_generic_password, generic_password, set_generic_password, PasswordOptions};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

const SERVICE: &str = "io.github.yhe10u.commonplace.touchid";
/// After this long without typing the password, Touch ID asks for it again.
pub const MAX_AGE_SECS: i64 = 48 * 3600;
const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
struct Meta {
    /// when the password was last typed, seconds since 1970
    at: i64,
    /// when the Mac last started
    boot: i64,
    /// the enrolled-fingerprints fingerprint ("domain state"), so a new finger invalidates it
    domain: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Item {
    key: String,
    #[serde(flatten)]
    meta: Meta,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// When this Mac last started (seconds since 1970); 0 if it can't be read.
fn boot_time() -> i64 {
    std::process::Command::new("sysctl")
        .args(["-n", "kern.boottime"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.split("sec =").nth(1).and_then(|r| r.split(',').next().and_then(|n| n.trim().parse().ok())))
        .unwrap_or(0)
}

// ---------- which accounts have Touch ID on (per Mac, outside the vault) ----------

fn list_path() -> Option<PathBuf> {
    let dir = std::env::var_os("COMMONPLACE_TOUCHID_DIR").map(PathBuf::from).or_else(|| {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/io.github.yhe10u.commonplace"))
    })?;
    Some(dir.join("touchid.json"))
}

fn read_list() -> Vec<String> {
    list_path().and_then(|p| std::fs::read_to_string(p).ok()).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn write_list(l: &[String]) {
    if let Some(p) = list_path() {
        if let Some(d) = p.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let _ = std::fs::write(p, serde_json::to_string(l).unwrap_or_default());
    }
}

pub fn enabled(account: &str) -> bool {
    read_list().iter().any(|a| a == account)
}

// ---------- the fingerprint prompt ----------

/// Is there a fingerprint reader with at least one finger enrolled?
pub fn available() -> bool {
    unsafe { LAContext::new().canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthenticationWithBiometrics).is_ok() }
}

/// The enrolled-fingerprints stamp; changes when a finger is added or removed.
fn domain_state() -> String {
    unsafe {
        let ctx = LAContext::new();
        if ctx.canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthenticationWithBiometrics).is_err() {
            return String::new();
        }
        ctx.domainState().biometry().stateHash().map(|d| B64.encode(d.to_vec())).unwrap_or_default()
    }
}

/// Ask macOS for a fingerprint. Blocks until the user answers.
pub fn authenticate(reason: &str) -> Result<()> {
    let (tx, rx) = mpsc::channel::<std::result::Result<(), String>>();
    let ctx: Retained<LAContext> = unsafe { LAContext::new() };
    let why = NSString::from_str(reason);
    let reply = block2::RcBlock::new(move |ok: objc2::runtime::Bool, err: *mut NSError| {
        let r = if ok.as_bool() {
            Ok(())
        } else {
            let msg = unsafe { err.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_else(|| "Touch ID didn't match".into());
            Err(msg)
        };
        let _ = tx.send(r);
    });
    unsafe { ctx.evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthenticationWithBiometrics, &why, &reply) };
    match rx.recv_timeout(Duration::from_secs(120)) {
        Ok(Ok(())) => Ok(()),
        Ok(Err(m)) => Err(anyhow!(m)),
        Err(_) => Err(anyhow!("Touch ID timed out")),
    }
}

// ---------- the stored key ----------

/// May Touch ID be used right now, or does the password have to be typed? (Pure, so it can be tested.)
fn check_policy(meta: &Meta, now: i64, boot_now: i64, domain_now: &str) -> Result<()> {
    if now - meta.at > MAX_AGE_SECS {
        bail!("For your security, type your password this time. Touch ID works again after that.");
    }
    if meta.boot != 0 && boot_now != 0 && meta.boot != boot_now {
        bail!("Your Mac restarted. Type your password this time; Touch ID works again after that.");
    }
    if !meta.domain.is_empty() && meta.domain != domain_now {
        bail!("Your enrolled fingerprints changed. Type your password this time to turn Touch ID back on.");
    }
    Ok(())
}

fn save_item(account: &str, key: &[u8; 32]) -> Result<()> {
    let item = Item { key: B64.encode(key), meta: Meta { at: now(), boot: boot_time(), domain: domain_state() } };
    set_generic_password(SERVICE, account, serde_json::to_string(&item)?.as_bytes()).map_err(|e| anyhow!("Couldn't save to the Keychain: {e}"))
}

fn read_item(account: &str) -> Result<Item> {
    let raw = generic_password(PasswordOptions::new_generic_password(SERVICE, account)).map_err(|_| anyhow!("Touch ID isn't set up for this"))?;
    serde_json::from_slice(&raw).map_err(|_| anyhow!("Touch ID data is damaged. Turn it off and on again."))
}

/// Turn Touch ID on for an account, storing its key. Call with the key you just unlocked.
pub fn enable(account: &str, key: &[u8; 32]) -> Result<()> {
    if !available() {
        bail!("Touch ID isn't available on this Mac");
    }
    save_item(account, key)?;
    let mut l = read_list();
    if !l.iter().any(|a| a == account) {
        l.push(account.to_string());
        write_list(&l);
    }
    Ok(())
}

/// Remember that the password was just typed: Touch ID is good for another 48 hours.
pub fn refresh(account: &str, key: &[u8; 32]) {
    if enabled(account) {
        let _ = save_item(account, key);
    }
}

pub fn disable(account: &str) {
    let _ = delete_generic_password(SERVICE, account);
    let l: Vec<String> = read_list().into_iter().filter(|a| a != account).collect();
    write_list(&l);
}

/// Fingerprint, then the key. Fails with a plain message when the password is needed instead.
pub fn unlock(account: &str, reason: &str) -> Result<[u8; 32]> {
    if !enabled(account) {
        bail!("Touch ID isn't turned on for this");
    }
    let item = read_item(account)?;
    if let Err(e) = check_policy(&item.meta, now(), boot_time(), &domain_state()) {
        disable(account);
        return Err(e);
    }
    authenticate(reason)?;
    let bytes = B64.decode(&item.key).map_err(|_| anyhow!("Touch ID data is damaged"))?;
    bytes.try_into().map_err(|_| anyhow!("Touch ID data is damaged"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn touch_id_policy_asks_for_the_password_when_it_should() {
        let m = Meta { at: 1_000_000, boot: 500, domain: "abc".into() };
        assert!(check_policy(&m, 1_000_000 + 3600, 500, "abc").is_ok());
        assert!(check_policy(&m, 1_000_000 + MAX_AGE_SECS + 1, 500, "abc").is_err(), "after 48 hours");
        assert!(check_policy(&m, 1_000_000 + 10, 999, "abc").is_err(), "after a restart");
        assert!(check_policy(&m, 1_000_000 + 10, 500, "other").is_err(), "fingerprints changed");
        assert!(check_policy(&m, 1_000_000 + 10, 0, "abc").is_ok(), "unknown boot time doesn't lock you out");
    }

    #[test]
    fn the_boot_time_can_be_read() {
        assert!(boot_time() > 1_600_000_000);
    }

    #[test]
    fn keychain_round_trip() {
        let acct = format!("test-{}", std::process::id());
        let key = [7u8; 32];
        save_item(&acct, &key).unwrap();
        let item = read_item(&acct).unwrap();
        assert_eq!(B64.decode(&item.key).unwrap(), key);
        let _ = delete_generic_password(SERVICE, &acct);
        assert!(read_item(&acct).is_err());
    }
}
