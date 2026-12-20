//! Settings, sync state and the Keychain secrets.
use super::*;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct LinkedCal {
    /// Google calendar id.
    pub id: String,
    /// Google's name for it.
    pub name: String,
    /// Local calendar (by name) its events go into.
    pub local: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub time_zone: String,
    /// The user can only read it on Google (holidays, other people's calendars).
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub last_sync: i64,
    #[serde(default)]
    pub last_error: String,
    #[serde(default)]
    pub count: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub client_id: String,
    /// Signed-in account's email. Empty = not connected.
    #[serde(default)]
    pub account: String,
    #[serde(default)]
    pub calendars: Vec<LinkedCal>,
    #[serde(default)]
    pub last_sync: i64,
    #[serde(default)]
    pub last_error: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub(super) struct Base {
    pub(super) cal: String,
    pub(super) hash: String,
    pub(super) etag: String,
}

#[derive(Serialize, Deserialize, Default)]
pub(super) struct State {
    #[serde(default)]
    pub(super) tokens: HashMap<String, String>,
    #[serde(default)]
    pub(super) events: HashMap<String, Base>,
}

pub fn settings(v: &Vault) -> Settings {
    v.read_json("google.json").and_then(|j| serde_json::from_value(j).ok()).unwrap_or_default()
}

pub(crate) fn write_settings(v: &Vault, s: &Settings) -> Result<()> {
    v.write_json("google.json", &serde_json::to_value(s)?)
}

pub(super) fn state(v: &Vault) -> State {
    v.read_json("google-state.json").and_then(|j| serde_json::from_value(j).ok()).unwrap_or_default()
}

pub(super) fn write_state(v: &Vault, s: &State) -> Result<()> {
    v.write_json("google-state.json", &serde_json::to_value(s)?)
}

/// Save which calendars are linked. Makes sure each target local calendar exists.
pub fn save_links(v: &Vault, calendars: Vec<LinkedCal>) -> Result<Settings> {
    let mut s = settings(v);
    let mut seen = HashSet::new();
    let mut cals = vec![];
    for mut c in calendars {
        c.local = c.local.trim().to_string();
        if c.local.is_empty() {
            c.local = c.name.clone();
        }
        if !seen.insert(c.local.to_lowercase()) {
            bail!("Two Google calendars can't sync into the same Commonplace calendar (“{}”)", c.local);
        }
        // keep sync status for calendars that stay linked
        if let Some(old) = s.calendars.iter().find(|o| o.id == c.id) {
            c.last_sync = old.last_sync;
            c.last_error = old.last_error.clone();
            c.count = old.count;
        }
        cals.push(c);
    }
    let mut cfg = calendar::config(v);
    for c in &cals {
        if !cfg.calendars.iter().any(|l| l.name.eq_ignore_ascii_case(&c.local)) {
            cfg.calendars.push(calendar::LocalCalendar { name: c.local.clone(), color: if c.color.is_empty() { "#7aa7e8".into() } else { c.color.clone() } });
        }
    }
    calendar::save_config(v, &cfg)?;
    // unlinked calendars: forget their sync tokens (their files stay as local events)
    let mut st = state(v);
    st.tokens.retain(|id, _| cals.iter().any(|c| &c.id == id));
    write_state(v, &st)?;
    s.calendars = cals;
    write_settings(v, &s)?;
    Ok(s)
}


pub(super) fn entry(kind: &str, client_id: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new(KEYCHAIN, &format!("{kind}:{client_id}"))?)
}

pub(super) fn secret(kind: &str, client_id: &str) -> Option<String> {
    if let Some(s) = entry(kind, client_id).ok()?.get_password().ok() {
        return Some(s);
    }
    // a sign-in saved by an earlier version: move it to the new name
    let old = keyring::Entry::new(crate::migrate::OLD_KEYCHAIN, &format!("{kind}:{client_id}")).ok()?;
    let s = old.get_password().ok()?;
    if entry(kind, client_id).ok()?.set_password(&s).is_ok() {
        let _ = old.delete_credential();
    }
    Some(s)
}

pub fn connected(v: &Vault) -> bool {
    let s = settings(v);
    !s.account.is_empty() && secret("refresh", &s.client_id).is_some()
}

pub fn disconnect(v: &Vault) -> Result<Settings> {
    let mut s = settings(v);
    if !s.client_id.is_empty() {
        if let Ok(e) = entry("refresh", &s.client_id) {
            let _ = e.delete_credential();
        }
    }
    s.account.clear();
    *ACCESS.lock().unwrap() = None;
    write_settings(v, &s)?;
    Ok(s)
}
