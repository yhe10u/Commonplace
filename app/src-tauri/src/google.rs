//! Two-way Google Calendar sync.
//!
//! Each Google calendar the user links maps to a local calendar (by name).
//! Its events are ordinary event files in `Calendar/`, so they work offline,
//! are searchable and linkable, and stay in the vault if Google goes away.
//! Extra frontmatter on those files: `google_id`, `google_cal`, and for some
//! `google_recurring` (a moved/changed occurrence of a repeating event),
//! `overridden` (dates of such occurrences), `occurrences` (explicit dates for
//! repeat rules Commonplace can't expand) and `google_readonly`.
//!
//! - Settings (no secrets): `.commonplace/google.json`.
//! - Sync state (sync tokens and, per event, the last synced content hash and
//!   etag): `.commonplace/google-state.json`. Deleting it is safe: the next sync is a
//!   full one and matches events by `google_id`.
//! - The OAuth client secret and refresh token live in the macOS Keychain.
//!
//! Sync = pull (incremental with a sync token), then push local changes.
//! When both sides changed the same event, the newer edit wins. A deletion on
//! one side removes the event on the other, unless it was edited meanwhile
//! (then the edit wins and the event is kept). Local files go to
//! `.commonplace/trash`, never deleted outright.

use crate::{calendar, journal, markdown, vault::Vault};
use anyhow::{anyhow, bail, Result};
use base64::Engine;
use chrono::{DateTime, Duration, Local, NaiveDate, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as Json};
use serde_yaml::Value;
use sha2::Digest;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    sync::{LazyLock, Mutex},
};

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const API: &str = "https://www.googleapis.com/calendar/v3";
const SCOPES: &str = "openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly";
const KEYCHAIN: &str = "io.github.yhe10u.commonplace.google";
/// One-off events that ended more than this many days ago aren't copied in.
const KEEP_PAST_DAYS: i64 = 365;

// ---------- settings & state ----------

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
struct Base {
    cal: String,
    hash: String,
    etag: String,
}

#[derive(Serialize, Deserialize, Default)]
struct State {
    #[serde(default)]
    tokens: HashMap<String, String>,
    #[serde(default)]
    events: HashMap<String, Base>,
}

pub fn settings(v: &Vault) -> Settings {
    v.read_json("google.json").and_then(|j| serde_json::from_value(j).ok()).unwrap_or_default()
}

pub(crate) fn write_settings(v: &Vault, s: &Settings) -> Result<()> {
    v.write_json("google.json", &serde_json::to_value(s)?)
}

fn state(v: &Vault) -> State {
    v.read_json("google-state.json").and_then(|j| serde_json::from_value(j).ok()).unwrap_or_default()
}

fn write_state(v: &Vault, s: &State) -> Result<()> {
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

// ---------- keychain ----------

fn entry(kind: &str, client_id: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new(KEYCHAIN, &format!("{kind}:{client_id}"))?)
}

fn secret(kind: &str, client_id: &str) -> Option<String> {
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

// ---------- HTTP ----------

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(30)))
        .http_status_as_error(false)
        .user_agent("Commonplace/0.1 (personal calendar sync)")
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).build())
        .build()
        .into()
}

fn read(mut r: ureq::http::Response<ureq::Body>) -> Result<(u16, Json)> {
    let status = r.status().as_u16();
    let text = r.body_mut().with_config().limit(20 * 1024 * 1024).read_to_string()?;
    Ok((status, if text.trim().is_empty() { Json::Null } else { serde_json::from_str(&text).unwrap_or(Json::String(text)) }))
}

fn google_error(j: &Json) -> String {
    j["error"]["message"].as_str().or(j["error_description"].as_str()).or(j["error"].as_str()).unwrap_or("unknown error").to_string()
}

fn b64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn random(n: usize) -> String {
    let mut buf = vec![0u8; n];
    getrandom::fill(&mut buf).expect("system random source");
    b64url(&buf)
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn dec(s: &str) -> String {
    let b = s.replace('+', " ").into_bytes();
    let mut out = vec![];
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(x) = u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or(""), 16) {
                out.push(x);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Cached access token: (token, expires at unix seconds).
static ACCESS: LazyLock<Mutex<Option<(String, i64)>>> = LazyLock::new(|| Mutex::new(None));

fn access_token(client_id: &str, force: bool) -> Result<String> {
    let now = Local::now().timestamp();
    if !force {
        if let Some((t, exp)) = ACCESS.lock().unwrap().clone() {
            if exp - 60 > now {
                return Ok(t);
            }
        }
    }
    let refresh = secret("refresh", client_id).ok_or_else(|| anyhow!("Not signed in to Google. Sign in again in Calendar → ⚙."))?;
    let client_secret = secret("client-secret", client_id).unwrap_or_default();
    let (status, j) = read(agent().post(TOKEN_URL).send_form([
        ("client_id", client_id),
        ("client_secret", client_secret.as_str()),
        ("refresh_token", refresh.as_str()),
        ("grant_type", "refresh_token"),
    ])?)?;
    if status != 200 {
        if j["error"] == "invalid_grant" {
            bail!("Google signed Commonplace out (the sign-in expired or was revoked). Sign in again in Calendar → ⚙.");
        }
        bail!("Google sign-in failed: {}", google_error(&j));
    }
    let t = j["access_token"].as_str().ok_or_else(|| anyhow!("Google sent no access token"))?.to_string();
    *ACCESS.lock().unwrap() = Some((t.clone(), now + j["expires_in"].as_i64().unwrap_or(3600)));
    Ok(t)
}

// ---------- sign-in (OAuth 2 for desktop apps: loopback redirect + PKCE) ----------

/// Opens Google's sign-in page in the browser and waits (up to 5 minutes) for
/// the user to finish. Stores the tokens in the Keychain.
pub fn connect(v: &Vault, client_id: &str, client_secret: &str, open: impl Fn(&str) -> Result<()>) -> Result<Settings> {
    let (client_id, client_secret) = (client_id.trim(), client_secret.trim());
    if !client_id.ends_with(".apps.googleusercontent.com") {
        bail!("That doesn't look like a Google client ID. It ends in .apps.googleusercontent.com");
    }
    if client_secret.is_empty() {
        bail!("Paste the client secret too (it's shown next to the client ID)");
    }
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr()?.port());
    let verifier = random(48);
    let challenge = b64url(&sha2::Sha256::digest(verifier.as_bytes()));
    let csrf = random(18);
    let url = format!(
        "{AUTH_URL}?client_id={}&redirect_uri={}&response_type=code&scope={}&code_challenge={challenge}&code_challenge_method=S256&access_type=offline&prompt=consent&state={csrf}",
        enc(client_id),
        enc(&redirect),
        enc(SCOPES)
    );
    open(&url)?;

    // wait for Google to send the browser back to us
    listener.set_nonblocking(true)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
    let params = loop {
        match listener.accept() {
            Ok((mut sock, _)) => {
                sock.set_nonblocking(false)?;
                sock.set_read_timeout(Some(std::time::Duration::from_secs(5)))?;
                let mut buf = [0u8; 8192];
                let n = sock.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let target = req.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("");
                let query = target.split_once('?').map(|x| x.1).unwrap_or("");
                let params: HashMap<String, String> = query.split('&').filter_map(|kv| kv.split_once('=')).map(|(k, v)| (dec(k), dec(v))).collect();
                if !params.contains_key("code") && !params.contains_key("error") {
                    // e.g. the browser asking for /favicon.ico
                    let _ = sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    continue;
                }
                let ok = params.contains_key("code");
                let page = format!(
                    "<!doctype html><meta charset=utf-8><title>Commonplace</title><body style=\"font:16px -apple-system,sans-serif;background:#16161a;color:#eee;display:grid;place-items:center;height:90vh\"><div style=text-align:center><h2>{}</h2><p>{}</p></div>",
                    if ok { "Commonplace is connected to Google Calendar" } else { "Google sign-in was cancelled" },
                    if ok { "You can close this tab and go back to Commonplace." } else { "You can close this tab and try again from Commonplace." }
                );
                let _ = sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", page.len()).as_bytes());
                break params;
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if std::time::Instant::now() > deadline {
                    bail!("Google sign-in timed out. Try again.");
                }
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            Err(e) => return Err(e.into()),
        }
    };
    if let Some(e) = params.get("error") {
        bail!(if e == "access_denied" { "Google sign-in was cancelled".to_string() } else { format!("Google sign-in failed: {e}") });
    }
    if params.get("state") != Some(&csrf) {
        bail!("Google sign-in failed a security check. Try again.");
    }
    let code = params.get("code").cloned().unwrap_or_default();
    let (status, j) = read(agent().post(TOKEN_URL).send_form([
        ("code", code.as_str()),
        ("client_id", client_id),
        ("client_secret", client_secret),
        ("redirect_uri", redirect.as_str()),
        ("grant_type", "authorization_code"),
        ("code_verifier", verifier.as_str()),
    ])?)?;
    if status != 200 {
        bail!("Google sign-in failed: {}", google_error(&j));
    }
    let refresh = j["refresh_token"].as_str().ok_or_else(|| anyhow!("Google didn't allow offline access. Try signing in again."))?;
    let scope = j["scope"].as_str().unwrap_or("");
    if !scope.contains("calendar.events") {
        bail!("Commonplace needs permission to see and edit calendar events. Sign in again and tick the calendar boxes.");
    }
    entry("client-secret", client_id)?.set_password(client_secret)?;
    entry("refresh", client_id)?.set_password(refresh)?;
    *ACCESS.lock().unwrap() = j["access_token"].as_str().map(|t| (t.to_string(), Local::now().timestamp() + j["expires_in"].as_i64().unwrap_or(3600)));
    let email = j["id_token"]
        .as_str()
        .and_then(|t| t.split('.').nth(1))
        .and_then(|p| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(p.trim_end_matches('=')).ok())
        .and_then(|b| serde_json::from_slice::<Json>(&b).ok())
        .and_then(|c| c["email"].as_str().map(String::from))
        .unwrap_or_else(|| "your Google account".into());
    let mut s = settings(v);
    if s.client_id != client_id {
        // a different Google project: start the links over
        s.calendars.clear();
    }
    s.client_id = client_id.into();
    s.account = email;
    s.last_error.clear();
    write_settings(v, &s)?;
    Ok(s)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCal {
    pub id: String,
    pub name: String,
    pub color: String,
    pub time_zone: String,
    pub read_only: bool,
    pub primary: bool,
}

/// The signed-in account's calendars, for choosing which to sync.
pub fn available(v: &Vault) -> Result<Vec<GoogleCal>> {
    let s = settings(v);
    let mut api = Http::new(&s.client_id);
    let mut out = vec![];
    let mut page: Option<String> = None;
    loop {
        let mut url = format!("{API}/users/me/calendarList?maxResults=250");
        if let Some(p) = &page {
            url.push_str(&format!("&pageToken={}", enc(p)));
        }
        let j = api.ok("GET", &url, None)?;
        for c in j["items"].as_array().cloned().unwrap_or_default() {
            let role = c["accessRole"].as_str().unwrap_or("");
            if role == "freeBusyReader" {
                continue;
            }
            out.push(GoogleCal {
                id: c["id"].as_str().unwrap_or_default().into(),
                name: c["summaryOverride"].as_str().or(c["summary"].as_str()).unwrap_or("Calendar").into(),
                color: c["backgroundColor"].as_str().unwrap_or("#7aa7e8").into(),
                time_zone: c["timeZone"].as_str().unwrap_or_default().into(),
                read_only: !matches!(role, "owner" | "writer"),
                primary: c["primary"].as_bool().unwrap_or(false),
            });
        }
        page = j["nextPageToken"].as_str().map(String::from);
        if page.is_none() {
            break;
        }
    }
    out.sort_by_key(|c| (!c.primary, c.read_only, c.name.to_lowercase()));
    Ok(out)
}

// ---------- the Google API, behind a trait so the sync logic can be tested offline ----------

pub struct Page {
    pub items: Vec<Json>,
    pub next_page: Option<String>,
    pub next_sync: Option<String>,
    /// The sync token expired; do a full sync.
    pub gone: bool,
}

pub trait Remote {
    fn list(&mut self, cal: &str, sync_token: Option<&str>, page: Option<&str>) -> Result<Page>;
    fn insert(&mut self, cal: &str, body: &Json) -> Result<Json>;
    /// None = the event no longer exists there.
    fn patch(&mut self, cal: &str, id: &str, body: &Json) -> Result<Option<Json>>;
    fn delete(&mut self, cal: &str, id: &str) -> Result<()>;
    /// Dates of a repeating event's occurrences between two dates.
    fn instances(&mut self, cal: &str, id: &str, from: NaiveDate, to: NaiveDate) -> Result<Vec<Json>>;
}

struct Http {
    client_id: String,
    agent: ureq::Agent,
}

impl Http {
    fn new(client_id: &str) -> Self {
        Http { client_id: client_id.into(), agent: agent() }
    }

    fn send(&mut self, method: &str, url: &str, body: Option<&Json>) -> Result<(u16, Json)> {
        for attempt in 0..2 {
            let token = access_token(&self.client_id, attempt > 0)?;
            let auth = format!("Bearer {token}");
            let r = match (method, body) {
                ("GET", _) => self.agent.get(url).header("Authorization", &auth).call()?,
                ("DELETE", _) => self.agent.delete(url).header("Authorization", &auth).call()?,
                ("POST", Some(b)) => self.agent.post(url).header("Authorization", &auth).header("Content-Type", "application/json").send(b.to_string())?,
                ("PATCH", Some(b)) => self.agent.patch(url).header("Authorization", &auth).header("Content-Type", "application/json").send(b.to_string())?,
                _ => bail!("bad request"),
            };
            let (status, j) = read(r)?;
            if status == 401 && attempt == 0 {
                continue;
            }
            return Ok((status, j));
        }
        unreachable!()
    }

    fn ok(&mut self, method: &str, url: &str, body: Option<&Json>) -> Result<Json> {
        let (status, j) = self.send(method, url, body)?;
        if !(200..300).contains(&status) {
            bail!("Google Calendar: {} ({status})", google_error(&j));
        }
        Ok(j)
    }
}

fn ev_url(cal: &str, id: Option<&str>) -> String {
    match id {
        Some(id) => format!("{API}/calendars/{}/events/{}", enc(cal), enc(id)),
        None => format!("{API}/calendars/{}/events", enc(cal)),
    }
}

impl Remote for Http {
    fn list(&mut self, cal: &str, sync_token: Option<&str>, page: Option<&str>) -> Result<Page> {
        let mut url = format!("{}?maxResults=250", ev_url(cal, None));
        match sync_token {
            Some(t) => url.push_str(&format!("&syncToken={}", enc(t))),
            None => url.push_str("&showDeleted=false"),
        }
        if let Some(p) = page {
            url.push_str(&format!("&pageToken={}", enc(p)));
        }
        let (status, j) = self.send("GET", &url, None)?;
        if status == 410 {
            return Ok(Page { items: vec![], next_page: None, next_sync: None, gone: true });
        }
        if status != 200 {
            bail!("Google Calendar: {} ({status})", google_error(&j));
        }
        Ok(Page {
            items: j["items"].as_array().cloned().unwrap_or_default(),
            next_page: j["nextPageToken"].as_str().map(String::from),
            next_sync: j["nextSyncToken"].as_str().map(String::from),
            gone: false,
        })
    }

    fn insert(&mut self, cal: &str, body: &Json) -> Result<Json> {
        self.ok("POST", &ev_url(cal, None), Some(body))
    }

    fn patch(&mut self, cal: &str, id: &str, body: &Json) -> Result<Option<Json>> {
        let (status, j) = self.send("PATCH", &ev_url(cal, Some(id)), Some(body))?;
        match status {
            200..=299 if j["status"] != "cancelled" => Ok(Some(j)),
            200..=299 | 404 | 410 => Ok(None),
            _ => bail!("Google Calendar: {} ({status})", google_error(&j)),
        }
    }

    fn delete(&mut self, cal: &str, id: &str) -> Result<()> {
        let (status, j) = self.send("DELETE", &ev_url(cal, Some(id)), None)?;
        match status {
            200..=299 | 404 | 410 => Ok(()),
            _ => bail!("Google Calendar: {} ({status})", google_error(&j)),
        }
    }

    fn instances(&mut self, cal: &str, id: &str, from: NaiveDate, to: NaiveDate) -> Result<Vec<Json>> {
        let mut out = vec![];
        let mut page: Option<String> = None;
        loop {
            let mut url = format!(
                "{}/instances?maxResults=1000&timeMin={}&timeMax={}",
                ev_url(cal, Some(id)),
                enc(&format!("{}T00:00:00Z", from)),
                enc(&format!("{}T00:00:00Z", to))
            );
            if let Some(p) = &page {
                url.push_str(&format!("&pageToken={}", enc(p)));
            }
            let j = self.ok("GET", &url, None)?;
            out.extend(j["items"].as_array().cloned().unwrap_or_default());
            page = j["nextPageToken"].as_str().map(String::from);
            if page.is_none() || out.len() > 3000 {
                return Ok(out);
            }
        }
    }
}

// ---------- converting between Google events and event files ----------

/// (local date, local time or None for all-day) from a Google start/end object.
fn g_time(t: &Json) -> Option<(NaiveDate, Option<NaiveTime>)> {
    if let Some(d) = t["date"].as_str() {
        return Some((NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()?, None));
    }
    let dt = DateTime::parse_from_rfc3339(t["dateTime"].as_str()?).ok()?.with_timezone(&Local).naive_local();
    Some((dt.date(), Some(dt.time())))
}

fn ymd(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

fn html_to_text(s: &str) -> String {
    if !s.contains('<') && !s.contains("&") {
        return s.to_string();
    }
    let s = regex::Regex::new(r"(?i)<br\s*/?>|</p>|</div>|</li>").unwrap().replace_all(s, "\n");
    let s = regex::Regex::new(r"(?i)<a [^>]*href=.([^\x22']+).[^>]*>([^<]*)</a>").unwrap().replace_all(&s, |c: &regex::Captures| {
        if &c[1] == &c[2] { c[1].to_string() } else { format!("[{}]({})", &c[2], &c[1]) }
    });
    let s = regex::Regex::new(r"<[^>]+>").unwrap().replace_all(&s, "");
    s.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&")
}

/// What a Google event says, in event-file terms.
#[derive(Debug, Default, Clone)]
struct Fields {
    title: String,
    date: NaiveDate,
    end_date: Option<NaiveDate>,
    start: Option<String>,
    end: Option<String>,
    repeat: Option<String>,
    exdates: Vec<String>,
    location: String,
    notes: String,
}

fn from_google(g: &Json) -> Option<Fields> {
    let (sd, st) = g_time(&g["start"])?;
    let (ed, et) = g_time(&g["end"]).unwrap_or((sd, st));
    let (end_date, start, end) = match (st, et) {
        (None, _) => {
            let last = ed - Duration::days(1); // Google's all-day end date is exclusive
            ((last > sd).then_some(last), None, None)
        }
        (Some(s), e) => ((ed > sd).then_some(ed), Some(s.format("%H:%M").to_string()), e.map(|e| e.format("%H:%M").to_string())),
    };
    let mut repeat = None;
    let mut exdates = vec![];
    for line in g["recurrence"].as_array().cloned().unwrap_or_default().iter().filter_map(|x| x.as_str()) {
        if let Some(r) = line.strip_prefix("RRULE:") {
            // UNTIL in UTC (20261231T155959Z) → the local date
            let fixed: Vec<String> = r
                .split(';')
                .map(|p| match p.split_once('=') {
                    Some(("UNTIL", u)) if u.len() > 8 => calendar::ics_time(u, "")
                        .map(|(dt, _, tz, utc)| format!("UNTIL={}", calendar::to_local(dt, tz, utc).format("%Y%m%d")))
                        .unwrap_or_else(|| p.to_string()),
                    _ => p.to_string(),
                })
                .collect();
            repeat = Some(fixed.join(";"));
        } else if let Some(rest) = line.strip_prefix("EXDATE") {
            let (params, values) = rest.trim_start_matches(';').split_once(':').unwrap_or(("", rest.trim_start_matches(':')));
            for val in values.split(',') {
                if let Some((dt, _, tz, utc)) = calendar::ics_time(val, params) {
                    exdates.push(ymd(calendar::to_local(dt, tz, utc).date()));
                }
            }
        }
    }
    Some(Fields {
        title: g["summary"].as_str().map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or("(No title)").to_string(),
        date: sd,
        end_date,
        start,
        end,
        repeat,
        exdates,
        location: g["location"].as_str().unwrap_or("").to_string(),
        notes: html_to_text(g["description"].as_str().unwrap_or("")),
    })
}

/// This Mac's time zone name (e.g. Asia/Manila), for repeating events.
fn local_tz() -> Option<String> {
    let p = fs::read_link("/etc/localtime").ok()?;
    let s = p.to_string_lossy();
    Some(s.split("zoneinfo/").nth(1)?.to_string()).filter(|z| z.parse::<chrono_tz::Tz>().is_ok())
}

fn rfc3339(d: NaiveDate, hm: &str) -> Option<String> {
    let t = NaiveTime::parse_from_str(hm, "%H:%M").ok()?;
    let dt = d.and_time(t).and_local_timezone(Local).earliest()?;
    Some(dt.to_rfc3339())
}

/// The Google event body for an event file. `full` adds explicit nulls so a
/// PATCH clears what the file no longer has.
fn to_google(fm: &serde_yaml::Mapping, body: &str, tz: &str, instance: bool) -> Result<Json> {
    let s = |k: &str| markdown::get_str(fm, k).filter(|x| !x.trim().is_empty());
    let date = journal::parse_date(&s("date").ok_or_else(|| anyhow!("event has no date"))?)?;
    let end_date = s("end_date").and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()).filter(|d| *d > date);
    let start = s("start");
    let all_day = markdown::get_bool(fm, "all_day").unwrap_or(start.is_none()) || start.is_none();
    let (gs, ge) = if all_day {
        (json!({"date": ymd(date), "dateTime": null, "timeZone": null}), json!({"date": ymd(end_date.unwrap_or(date) + Duration::days(1)), "dateTime": null, "timeZone": null}))
    } else {
        let st = start.unwrap();
        let begin = rfc3339(date, &st).ok_or_else(|| anyhow!("bad start time"))?;
        let mut finish = s("end").and_then(|e| rfc3339(end_date.unwrap_or(date), &e)).unwrap_or_default();
        if finish.is_empty() || finish <= begin {
            let t = NaiveTime::parse_from_str(&st, "%H:%M")?;
            let dt = date.and_time(t) + Duration::hours(1);
            finish = dt.and_local_timezone(Local).earliest().map(|x| x.to_rfc3339()).unwrap_or(begin.clone());
        }
        (json!({"dateTime": begin, "date": null, "timeZone": tz}), json!({"dateTime": finish, "date": null, "timeZone": tz}))
    };
    let mut g = json!({
        "summary": s("title").unwrap_or_else(|| "(No title)".into()),
        "location": s("location").unwrap_or_default(),
        "description": body.trim(),
        "start": gs,
        "end": ge,
    });
    if !instance {
        let mut rec = vec![];
        if let Some(r) = s("repeat") {
            let r = r.trim_start_matches("RRULE:");
            // Google wants UNTIL as a UTC date-time for timed events
            let r: Vec<String> = r
                .split(';')
                .map(|p| match p.split_once('=') {
                    Some(("UNTIL", u)) if u.len() == 8 && !all_day => format!("UNTIL={u}T235959Z"),
                    _ => p.to_string(),
                })
                .collect();
            rec.push(format!("RRULE:{}", r.join(";")));
            let start_hm = s("start").unwrap_or_default().replace(':', "");
            for d in markdown::get_list(fm, "exdates") {
                let compact = d.replace('-', "");
                rec.push(if all_day { format!("EXDATE;VALUE=DATE:{compact}") } else { format!("EXDATE;TZID={tz}:{compact}T{start_hm}00") });
            }
        }
        g["recurrence"] = json!(rec);
    }
    Ok(g)
}

/// Fingerprint of what we sync, to notice local edits.
fn hash(fm: &serde_yaml::Mapping, body: &str) -> String {
    let s = |k: &str| markdown::get_str(fm, k).unwrap_or_default();
    let all_day = markdown::get_bool(fm, "all_day").unwrap_or(false);
    let key = format!(
        "{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}",
        s("title").trim(),
        s("date"),
        s("end_date"),
        s("start"),
        s("end"),
        all_day,
        s("repeat"),
        s("location").trim(),
        markdown::get_list(fm, "exdates").join(","),
        s("calendar"),
        body.trim()
    );
    b64url(&sha2::Sha256::digest(key.as_bytes())[..12])
}

// ---------- local event files ----------

struct Local_ {
    path: String,
    fm: serde_yaml::Mapping,
    body: String,
}

/// Every event file, read from disk (not the index, which may be rebuilding:
/// a missing file here means "deleted" and would delete it on Google).
fn local_files(v: &Vault) -> Vec<Local_> {
    let dir = v.abs("Calendar");
    let mut out = vec![];
    for e in walkdir::WalkDir::new(&dir).max_depth(3).into_iter().flatten() {
        if e.file_type().is_file() && e.path().extension().is_some_and(|x| x == "md") {
            let Ok(src) = fs::read_to_string(e.path()) else { continue };
            let rel = e.path().strip_prefix(v.abs("")).unwrap_or(e.path()).to_string_lossy().replace('\\', "/");
            let doc = markdown::parse(&src);
            out.push(Local_ { path: rel, fm: doc.fm, body: doc.body });
        }
    }
    out
}

fn gid(fm: &serde_yaml::Mapping) -> Option<String> {
    markdown::get_str(fm, "google_id").filter(|x| !x.is_empty())
}

fn mtime(v: &Vault, rel: &str) -> i64 {
    fs::metadata(v.abs(rel)).and_then(|m| m.modified()).map(|t| DateTime::<Local>::from(t).timestamp()).unwrap_or(0)
}

fn sv(s: &str) -> Value {
    markdown::str_val(s.trim())
}

/// Write (create or update) an event file from Google's version. Renames the
/// file when its date or title changed. Returns the path.
fn write_from_google(v: &Vault, existing: Option<&str>, f: &Fields, cal: &LinkedCal, g: &Json, extra: &[(&str, Value)]) -> Result<String> {
    let probe = calendar::Event { title: f.title.clone(), date: ymd(f.date), ..Default::default() };
    let mut rel = calendar::file_for(v, &probe, existing);
    if let Some(old) = existing.filter(|p| v.abs(p).exists()) {
        if old != rel {
            v.rename(old, &rel)?;
        } else {
            rel = old.to_string();
        }
    }
    let mut doc = v.read(&rel).map(|s| markdown::parse(&s)).unwrap_or_default();
    let fm = &mut doc.fm;
    markdown::set(fm, "title", sv(&f.title));
    markdown::set(fm, "date", Value::String(ymd(f.date)));
    markdown::set(fm, "end_date", sv(&f.end_date.map(ymd).unwrap_or_default()));
    markdown::set(fm, "start", sv(f.start.as_deref().unwrap_or("")));
    markdown::set(fm, "end", sv(f.end.as_deref().unwrap_or("")));
    markdown::set(fm, "all_day", if f.start.is_none() { Value::Bool(true) } else { Value::Null });
    markdown::set(fm, "repeat", sv(f.repeat.as_deref().unwrap_or("")));
    markdown::set(fm, "exdates", if f.exdates.is_empty() { Value::Null } else { markdown::list_val(&f.exdates) });
    markdown::set(fm, "calendar", sv(&cal.local));
    markdown::set(fm, "location", sv(&f.location));
    markdown::set(fm, "google_id", sv(g["id"].as_str().unwrap_or_default()));
    markdown::set(fm, "google_cal", sv(&cal.id));
    markdown::set(fm, "google_readonly", if cal.read_only { Value::Bool(true) } else { Value::Null });
    for (k, val) in extra {
        markdown::set(fm, k, val.clone());
    }
    doc.body = if f.notes.trim().is_empty() { String::new() } else { format!("{}\n", f.notes.trim()) };
    v.write(&rel, &markdown::render(&doc))?;
    Ok(rel)
}

fn reread(v: &Vault, rel: &str) -> Option<(serde_yaml::Mapping, String)> {
    let d = markdown::parse(&v.read(rel)?);
    Some((d.fm, d.body))
}

// ---------- sync ----------

#[derive(Serialize, Default, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub pulled: usize,
    pub pushed: usize,
    pub removed: usize,
    pub errors: Vec<String>,
    #[serde(skip)]
    pub paths: Vec<String>,
}

static SYNC_LOCK: Mutex<()> = Mutex::new(());

/// Sync every linked calendar with Google.
pub fn sync(v: &Vault) -> Result<Report> {
    let s = settings(v);
    if s.account.is_empty() || s.calendars.is_empty() {
        return Ok(Report::default());
    }
    let mut api = Http::new(&s.client_id);
    sync_with(v, &mut api)
}

pub fn sync_with(v: &Vault, api: &mut dyn Remote) -> Result<Report> {
    let _guard = SYNC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut s = settings(v);
    let mut st = state(v);
    let mut rep = Report::default();
    let tz = local_tz().unwrap_or_default();
    for i in 0..s.calendars.len() {
        let cal = s.calendars[i].clone();
        let tz = if tz.is_empty() { cal.time_zone.clone() } else { tz.clone() };
        let res = pull(v, api, &cal, &mut st, &mut rep).and_then(|_| if cal.read_only { Ok(()) } else { push(v, api, &cal, &tz, &mut st, &mut rep) });
        let c = &mut s.calendars[i];
        match res {
            Ok(()) => {
                c.last_error.clear();
                c.last_sync = Local::now().timestamp();
            }
            Err(e) => {
                c.last_error = e.to_string();
                rep.errors.push(format!("{}: {e}", cal.name));
            }
        }
        c.count = st.events.values().filter(|b| b.cal == cal.id).count();
        // save progress after each calendar so a failure later doesn't redo work
        write_state(v, &st)?;
    }
    moved_out(v, api, &s, &mut st, &mut rep);
    write_state(v, &st)?;
    s.last_sync = Local::now().timestamp();
    s.last_error = rep.errors.first().cloned().unwrap_or_default();
    write_settings(v, &s)?;
    rep.paths.sort();
    rep.paths.dedup();
    Ok(rep)
}

fn pull(v: &Vault, api: &mut dyn Remote, cal: &LinkedCal, st: &mut State, rep: &mut Report) -> Result<()> {
    let mut items = vec![];
    let mut token = st.tokens.get(&cal.id).cloned();
    let mut page: Option<String> = None;
    let next_sync = loop {
        let p = api.list(&cal.id, token.as_deref(), page.as_deref())?;
        if p.gone {
            // sync token expired: start over with a full sync
            token = None;
            page = None;
            items.clear();
            continue;
        }
        items.extend(p.items);
        if p.next_page.is_none() {
            break p.next_sync;
        }
        page = p.next_page;
    };
    let full = token.is_none();
    let mut files: HashMap<String, (String, i64)> = HashMap::new(); // google id → (path, mtime)
    for f in local_files(v) {
        if let Some(id) = gid(&f.fm) {
            let m = mtime(v, &f.path);
            files.insert(id, (f.path, m));
        }
    }
    let seen: HashSet<String> = items.iter().filter_map(|g| g["id"].as_str().map(String::from)).collect();
    // series first, then their moved/changed/cancelled occurrences
    items.sort_by_key(|g| g["recurringEventId"].is_string());
    let today = Local::now().date_naive();
    for g in &items {
        let Some(id) = g["id"].as_str().map(String::from) else { continue };
        let local = files.get(&id).cloned();
        let base = st.events.get(&id).cloned();
        let master_id = g["recurringEventId"].as_str().map(String::from);
        let original = g_time(&g["originalStartTime"]).map(|(d, _)| ymd(d));

        if g["status"] == "cancelled" {
            if let (Some(m), Some(d)) = (&master_id, &original) {
                // one occurrence was deleted on Google
                if let Some((mp, _)) = files.get(m).cloned() {
                    add_to_list(v, &mp, "exdates", d, st, m, rep)?;
                }
            }
            remote_deleted(v, &id, local.as_ref().map(|x| x.0.as_str()), base.as_ref(), st, rep)?;
            continue;
        }
        if base.as_ref().is_some_and(|b| b.etag == g["etag"].as_str().unwrap_or("") && local.is_some()) {
            continue; // unchanged
        }
        // edited on both sides: the newer edit wins
        if let (Some((path, m)), Some(b)) = (&local, &base) {
            if let Some((fm, body)) = reread(v, path) {
                if hash(&fm, &body) != b.hash {
                    let remote_updated = g["updated"].as_str().and_then(|u| DateTime::parse_from_rfc3339(u).ok()).map(|d| d.timestamp()).unwrap_or(0);
                    if *m > remote_updated {
                        continue; // keep ours; push sends it
                    }
                }
            }
        }
        let Some(mut f) = from_google(g) else { continue };
        let last = f.end_date.unwrap_or(f.date);
        if f.repeat.is_none() && local.is_none() && (today - last).num_days() > KEEP_PAST_DAYS {
            continue;
        }
        let mut extra: Vec<(&str, Value)> = vec![];
        if let Some(m) = &master_id {
            extra.push(("google_recurring", sv(m)));
            f.repeat = None;
            f.exdates.clear();
        } else {
            extra.push(("google_recurring", Value::Null));
        }
        // keep the list of overridden occurrences the file already has
        let keep_overridden = local.as_ref().and_then(|(p, _)| reread(v, p)).map(|(fm, _)| markdown::get_list(&fm, "overridden")).unwrap_or_default();
        extra.push(("overridden", if keep_overridden.is_empty() { Value::Null } else { markdown::list_val(&keep_overridden) }));
        let occ = match &f.repeat {
            Some(r) if !calendar::rule_supported(r) => {
                let list: Vec<String> = api
                    .instances(&cal.id, &id, today - Duration::days(KEEP_PAST_DAYS), today + Duration::days(730))?
                    .iter()
                    .filter_map(|x| g_time(&x["originalStartTime"]).or_else(|| g_time(&x["start"])))
                    .map(|(d, _)| ymd(d))
                    .collect();
                markdown::list_val(&list)
            }
            _ => Value::Null,
        };
        extra.push(("occurrences", occ));
        let path = write_from_google(v, local.as_ref().map(|x| x.0.as_str()), &f, cal, g, &extra)?;
        if let (Some(m), Some(d)) = (&master_id, &original) {
            if let Some((mp, _)) = files.get(m).cloned() {
                add_to_list(v, &mp, "overridden", d, st, m, rep)?;
            }
        }
        let (fm, body) = reread(v, &path).ok_or_else(|| anyhow!("couldn't read {path} back"))?;
        st.events.insert(id.clone(), Base { cal: cal.id.clone(), hash: hash(&fm, &body), etag: g["etag"].as_str().unwrap_or("").into() });
        files.insert(id, (path.clone(), mtime(v, &path)));
        rep.paths.push(path);
        rep.pulled += 1;
    }
    if full {
        // a full listing: whatever we knew about that Google no longer has was deleted there
        let gone: Vec<String> = st.events.iter().filter(|(id, b)| b.cal == cal.id && !seen.contains(*id)).map(|(id, _)| id.clone()).collect();
        for id in gone {
            let local = files.get(&id).map(|x| x.0.clone());
            let base = st.events.get(&id).cloned();
            remote_deleted(v, &id, local.as_deref(), base.as_ref(), st, rep)?;
        }
    }
    match next_sync {
        Some(t) => {
            st.tokens.insert(cal.id.clone(), t);
        }
        None => {
            st.tokens.remove(&cal.id);
        }
    }
    Ok(())
}

/// Add a date to a list field (exdates / overridden) of a series' file, keeping
/// its sync fingerprint in step so this isn't mistaken for a local edit.
fn add_to_list(v: &Vault, path: &str, key: &str, date: &str, st: &mut State, master: &str, rep: &mut Report) -> Result<()> {
    let Some(src) = v.read(path) else { return Ok(()) };
    let mut doc = markdown::parse(&src);
    let mut list = markdown::get_list(&doc.fm, key);
    if list.iter().any(|d| d == date) {
        return Ok(());
    }
    let was_clean = st.events.get(master).is_some_and(|b| b.hash == hash(&doc.fm, &doc.body));
    list.push(date.into());
    list.sort();
    markdown::set(&mut doc.fm, key, markdown::list_val(&list));
    v.write(path, &markdown::render(&doc))?;
    if was_clean {
        if let Some(b) = st.events.get_mut(master) {
            b.hash = hash(&doc.fm, &doc.body);
        }
    }
    rep.paths.push(path.into());
    Ok(())
}

/// Google deleted an event. Remove our copy, unless it was edited here since
/// the last sync: then keep it and let push re-create it on Google.
fn remote_deleted(v: &Vault, id: &str, local: Option<&str>, base: Option<&Base>, st: &mut State, rep: &mut Report) -> Result<()> {
    if let Some(path) = local {
        if let Some((mut fm, body)) = reread(v, path) {
            let edited = base.is_some_and(|b| b.hash != hash(&fm, &body));
            if edited {
                for k in ["google_id", "google_cal", "google_recurring"] {
                    markdown::set(&mut fm, k, Value::Null);
                }
                v.write(path, &markdown::render(&markdown::Doc { fm, body }))?;
            } else {
                v.remove_to_trash(path)?;
                rep.removed += 1;
            }
            rep.paths.push(path.into());
        }
    }
    st.events.remove(id);
    Ok(())
}

fn push(v: &Vault, api: &mut dyn Remote, cal: &LinkedCal, tz: &str, st: &mut State, rep: &mut Report) -> Result<()> {
    let files = local_files(v);
    let mine: Vec<&Local_> = files.iter().filter(|f| markdown::get_str(&f.fm, "calendar").is_some_and(|c| c.eq_ignore_ascii_case(&cal.local))).collect();
    let ids_here: HashSet<String> = files.iter().filter_map(|f| gid(&f.fm)).collect();

    // deleted here → delete on Google. Refuse suspicious mass deletions.
    let known = st.events.iter().filter(|(_, b)| b.cal == cal.id).count();
    let gone: Vec<String> = st.events.iter().filter(|(id, b)| b.cal == cal.id && !ids_here.contains(*id)).map(|(id, _)| id.clone()).collect();
    if gone.len() > 20 && gone.len() * 2 > known {
        bail!(
            "{} of its {} events are missing from your vault, so Commonplace didn't delete them on Google. If you meant to delete them, delete them in Google Calendar; otherwise restore them from .commonplace/trash.",
            gone.len(),
            known
        );
    }
    for id in gone {
        api.delete(&cal.id, &id)?;
        st.events.remove(&id);
        rep.pushed += 1;
    }

    for f in mine {
        let h = hash(&f.fm, &f.body);
        let instance = markdown::get_str(&f.fm, "google_recurring").is_some_and(|x| !x.is_empty());
        let body = match to_google(&f.fm, &f.body, tz, instance) {
            Ok(b) => b,
            Err(e) => {
                rep.errors.push(format!("{}: {e}", f.path));
                continue;
            }
        };
        let existing = gid(&f.fm);
        let from_cal = markdown::get_str(&f.fm, "google_cal").unwrap_or_default();
        let result = match &existing {
            Some(id) if from_cal == cal.id => {
                if st.events.get(id).is_some_and(|b| b.hash == h) {
                    continue; // unchanged since the last sync
                }
                match api.patch(&cal.id, id, &body)? {
                    Some(g) => g,
                    None if instance => {
                        // the occurrence is gone on Google: drop ours too
                        v.remove_to_trash(&f.path)?;
                        st.events.remove(id);
                        rep.paths.push(f.path.clone());
                        continue;
                    }
                    None => api.insert(&cal.id, &strip_nulls(body))?,
                }
            }
            _ => {
                // new here, or moved in from another calendar
                if let Some(id) = &existing {
                    if !from_cal.is_empty() && st.events.get(id).is_some() {
                        api.delete(&from_cal, id)?;
                        st.events.remove(id);
                    }
                }
                if instance {
                    // a single occurrence can't move between calendars; make it a plain event
                    let mut b = strip_nulls(body);
                    b.as_object_mut().unwrap().remove("recurrence");
                    api.insert(&cal.id, &b)?
                } else {
                    api.insert(&cal.id, &strip_nulls(body))?
                }
            }
        };
        let new_id = result["id"].as_str().unwrap_or_default().to_string();
        let mut fm = f.fm.clone();
        markdown::set(&mut fm, "google_id", sv(&new_id));
        markdown::set(&mut fm, "google_cal", sv(&cal.id));
        if existing.as_deref() != Some(new_id.as_str()) && instance {
            markdown::set(&mut fm, "google_recurring", Value::Null);
        }
        if fm != f.fm {
            v.write(&f.path, &markdown::render(&markdown::Doc { fm: fm.clone(), body: f.body.clone() }))?;
            rep.paths.push(f.path.clone());
        }
        st.events.insert(new_id, Base { cal: cal.id.clone(), hash: hash(&fm, &f.body), etag: result["etag"].as_str().unwrap_or("").into() });
        rep.pushed += 1;
    }
    Ok(())
}

/// Events moved from a linked calendar to one that isn't linked: remove them
/// from Google and make them plain local events.
fn moved_out(v: &Vault, api: &mut dyn Remote, s: &Settings, st: &mut State, rep: &mut Report) {
    for f in local_files(v) {
        let (Some(id), Some(from)) = (gid(&f.fm), markdown::get_str(&f.fm, "google_cal").filter(|x| !x.is_empty())) else { continue };
        let cal_name = markdown::get_str(&f.fm, "calendar").unwrap_or_default();
        if s.calendars.iter().any(|c| c.local.eq_ignore_ascii_case(&cal_name)) {
            continue;
        }
        let Some(src) = s.calendars.iter().find(|c| c.id == from) else { continue }; // that Google calendar isn't linked any more: leave it
        if !src.read_only && st.events.contains_key(&id) {
            if let Err(e) = api.delete(&from, &id) {
                rep.errors.push(format!("{}: {e}", f.path));
                continue;
            }
        }
        st.events.remove(&id);
        let mut fm = f.fm.clone();
        for k in ["google_id", "google_cal", "google_recurring", "google_readonly", "occurrences", "overridden"] {
            markdown::set(&mut fm, k, Value::Null);
        }
        if v.write(&f.path, &markdown::render(&markdown::Doc { fm, body: f.body })).is_ok() {
            rep.paths.push(f.path);
        }
    }
}

fn strip_nulls(mut j: Json) -> Json {
    if let Some(o) = j.as_object_mut() {
        o.retain(|_, x| !x.is_null());
        for x in o.values_mut() {
            *x = strip_nulls(x.take());
        }
    }
    j
}

// ---------- tests ----------

#[cfg(test)]
mod tests {
    use super::*;

    /// An in-memory Google Calendar.
    #[derive(Default)]
    struct Fake {
        events: HashMap<String, Json>, // id → event (cal ignored: one calendar)
        log: Vec<String>,
        next: usize,
        version: usize,
        changed_since: HashMap<String, usize>,
    }

    impl Fake {
        fn put(&mut self, mut g: Json) -> Json {
            self.version += 1;
            let id = g["id"].as_str().map(String::from).unwrap_or_else(|| {
                self.next += 1;
                format!("g{}", self.next)
            });
            g["id"] = json!(id);
            g["etag"] = json!(format!("\"{}\"", self.version));
            g["updated"] = json!(chrono::Utc::now().to_rfc3339());
            if g["status"].is_null() {
                g["status"] = json!("confirmed");
            }
            self.changed_since.insert(id.clone(), self.version);
            self.events.insert(id, g.clone());
            g
        }
    }

    impl Remote for Fake {
        fn list(&mut self, _cal: &str, sync_token: Option<&str>, _page: Option<&str>) -> Result<Page> {
            let since: usize = sync_token.and_then(|t| t.parse().ok()).unwrap_or(0);
            let items = self
                .events
                .values()
                .filter(|g| self.changed_since.get(g["id"].as_str().unwrap()).copied().unwrap_or(0) > since)
                .filter(|g| sync_token.is_some() || g["status"] != "cancelled")
                .cloned()
                .collect();
            Ok(Page { items, next_page: None, next_sync: Some(self.version.to_string()), gone: false })
        }
        fn insert(&mut self, _cal: &str, body: &Json) -> Result<Json> {
            self.log.push(format!("insert {}", body["summary"]));
            let mut b = body.clone();
            b.as_object_mut().unwrap().remove("id");
            Ok(self.put(b))
        }
        fn patch(&mut self, _cal: &str, id: &str, body: &Json) -> Result<Option<Json>> {
            self.log.push(format!("patch {id}"));
            let Some(old) = self.events.get(id).cloned().filter(|g| g["status"] != "cancelled") else { return Ok(None) };
            let mut g = old;
            for (k, x) in body.as_object().unwrap() {
                g[k] = x.clone();
            }
            Ok(Some(self.put(g)))
        }
        fn delete(&mut self, _cal: &str, id: &str) -> Result<()> {
            self.log.push(format!("delete {id}"));
            if let Some(mut g) = self.events.get(id).cloned() {
                g["status"] = json!("cancelled");
                self.put(g);
            }
            Ok(())
        }
        fn instances(&mut self, _cal: &str, _id: &str, _from: NaiveDate, _to: NaiveDate) -> Result<Vec<Json>> {
            Ok(vec![json!({"originalStartTime": {"date": "2026-12-08"}}), json!({"originalStartTime": {"date": "2026-12-15"}})])
        }
    }

    fn setup() -> (tempfile::TempDir, Vault) {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        write_settings(&v, &Settings { client_id: "x".into(), account: "me@example.com".into(), ..Default::default() }).unwrap();
        save_links(&v, vec![LinkedCal { id: "primary".into(), name: "Me".into(), local: "Google".into(), ..Default::default() }]).unwrap();
        (dir, v)
    }

    fn find(v: &Vault, title: &str) -> Option<(String, serde_yaml::Mapping, String)> {
        local_files(v).into_iter().find(|f| markdown::get_str(&f.fm, "title").as_deref() == Some(title)).map(|f| (f.path, f.fm, f.body))
    }

    #[test]
    fn a_hidden_event_file_is_sent_once() {
        for p in ["Calendar/.2026-12-20 Draft.md", "Calendar/.old/2026-12-20 Draft.md"] {
            let (_d, v) = setup();
            let mut g = Fake::default();
            fs::create_dir_all(v.abs(p).parent().unwrap()).unwrap();
            fs::write(v.abs(p), "---\ntitle: Draft\ndate: 2026-12-20\ncalendar: Google\n---\n").unwrap();
            for _ in 0..3 {
                sync_with(&v, &mut g).unwrap();
            }
            assert_eq!(g.events.len(), 1, "{p}: {:?}", g.log);
            assert!(gid(&find(&v, "Draft").unwrap().1).is_some());
        }
    }

    #[test]
    fn two_way_sync() {
        let (_d, v) = setup();
        let mut g = Fake::default();
        assert!(calendar::config(&v).calendars.iter().any(|c| c.name == "Google"), "linking creates the local calendar");

        // Google → Commonplace: a timed event, an all-day trip, a weekly series with a skipped and a moved occurrence
        g.put(json!({"id": "a", "summary": "Thesis consult", "start": {"dateTime": "2026-12-15T10:00:00+08:00"}, "end": {"dateTime": "2026-12-15T11:00:00+08:00"}, "location": "Room 3", "description": "Bring <b>draft</b><br>and notes"}));
        g.put(json!({"id": "b", "summary": "Trip", "start": {"date": "2026-12-27"}, "end": {"date": "2026-12-31"}}));
        g.put(json!({"id": "c", "summary": "Lecture", "start": {"date": "2026-12-01"}, "end": {"date": "2026-12-02"}, "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261231", "EXDATE;VALUE=DATE:20261222"]}));
        g.put(json!({"id": "c_1208", "recurringEventId": "c", "originalStartTime": {"date": "2026-12-08"}, "summary": "Lecture (moved)", "start": {"date": "2026-12-09"}, "end": {"date": "2026-12-10"}}));
        g.put(json!({"id": "old", "summary": "Ancient", "start": {"date": "2019-01-01"}, "end": {"date": "2019-01-02"}}));
        let r = sync_with(&v, &mut g).unwrap();
        assert_eq!(r.pulled, 4, "{r:?}");
        assert!(find(&v, "Ancient").is_none(), "one-off events older than a year are left on Google");
        let (_, fm, body) = find(&v, "Thesis consult").unwrap();
        assert_eq!(markdown::get_str(&fm, "calendar").as_deref(), Some("Google"));
        assert_eq!(markdown::get_str(&fm, "location").as_deref(), Some("Room 3"));
        assert!(body.contains("Bring draft\nand notes"), "{body}");
        let (_, fm, _) = find(&v, "Trip").unwrap();
        assert_eq!(markdown::get_str(&fm, "end_date").as_deref(), Some("2026-12-30"), "Google's exclusive end date");
        let evs = calendar::events(&v, "2026-12-01", "2026-12-31").unwrap();
        let lectures: Vec<&str> = evs.iter().filter(|e| e.title.starts_with("Lecture")).map(|e| e.date.as_str()).collect();
        assert_eq!(lectures, vec!["2026-12-01", "2026-12-09", "2026-12-15", "2026-12-29"], "series minus the skipped and moved, plus the moved one");
        assert!(g.log.is_empty(), "nothing pushed back after a pull: {:?}", g.log);

        // a second sync with nothing changed does nothing
        let r = sync_with(&v, &mut g).unwrap();
        assert_eq!((r.pulled, r.pushed, r.removed), (0, 0, 0), "{r:?}");

        // Commonplace → Google: a new event, an edit, a deletion
        calendar::save(&v, &calendar::Event { title: "Gym".into(), date: "2026-12-16".into(), start: Some("18:00".into()), end: Some("19:00".into()), calendar: "Google".into(), ..Default::default() }).unwrap();
        let (p, _, _) = find(&v, "Thesis consult").unwrap();
        let mut e = calendar::get(&v, &p).unwrap();
        e.start = Some("13:00".into());
        e.end = Some("14:00".into());
        calendar::save(&v, &e).unwrap();
        let (trip, _, _) = find(&v, "Trip").unwrap();
        calendar::delete(&v, &trip).unwrap();
        // a plain local event in another calendar stays local
        calendar::save(&v, &calendar::Event { title: "Private".into(), date: "2026-12-17".into(), all_day: true, calendar: "Personal".into(), ..Default::default() }).unwrap();
        let r = sync_with(&v, &mut g).unwrap();
        assert_eq!(r.pushed, 3, "{r:?} {:?}", g.log);
        let gym = g.events.values().find(|x| x["summary"] == "Gym").unwrap();
        assert!(gym["start"]["dateTime"].as_str().unwrap().contains("T18:00:00"));
        assert!(gym["start"]["date"].is_null());
        assert!(g.events["a"]["start"]["dateTime"].as_str().unwrap().contains("T13:00:00"));
        assert_eq!(g.events["b"]["status"], "cancelled");
        assert!(!g.events.values().any(|x| x["summary"] == "Private"));
        let (_, fm, _) = find(&v, "Gym").unwrap();
        assert!(gid(&fm).is_some(), "the new event remembers its Google id");

        // our own pushes don't come back as changes
        let r = sync_with(&v, &mut g).unwrap();
        assert_eq!((r.pulled, r.pushed), (0, 0), "{r:?}");

        // Google-side edit and deletion
        let mut a = g.events["a"].clone();
        a["summary"] = json!("Thesis consult (online)");
        g.put(a);
        g.delete("primary", "c_1208").unwrap();
        g.log.clear();
        let r = sync_with(&v, &mut g).unwrap();
        assert!(find(&v, "Thesis consult (online)").is_some() && find(&v, "Thesis consult").is_none(), "renamed with the title");
        assert!(find(&v, "Lecture (moved)").is_none());
        assert_eq!(r.removed, 1);
        assert!(g.log.is_empty(), "{:?}", g.log);

        // a Google deletion doesn't remove an event edited here meanwhile
        let (p, _, _) = find(&v, "Gym").unwrap();
        let gym_id = gid(&find(&v, "Gym").unwrap().1).unwrap();
        let mut e = calendar::get(&v, &p).unwrap();
        e.location = "New gym".into();
        calendar::save(&v, &e).unwrap();
        g.delete("primary", &gym_id).unwrap();
        sync_with(&v, &mut g).unwrap();
        let (_, fm, _) = find(&v, "Gym").expect("kept");
        assert_ne!(gid(&fm), Some(gym_id), "re-created on Google with a new id");

        // moving an event to an unlinked calendar removes it from Google
        let (p, _, _) = find(&v, "Gym").unwrap();
        let id = gid(&find(&v, "Gym").unwrap().1).unwrap();
        let mut e = calendar::get(&v, &p).unwrap();
        e.calendar = "Personal".into();
        calendar::save(&v, &e).unwrap();
        sync_with(&v, &mut g).unwrap();
        assert_eq!(g.events[&id]["status"], "cancelled");
        assert!(gid(&find(&v, "Gym").unwrap().1).is_none());
    }

    #[test]
    fn mass_deletion_is_refused() {
        let (_d, v) = setup();
        let mut g = Fake::default();
        for i in 0..30 {
            g.put(json!({"id": format!("e{i}"), "summary": format!("Event {i}"), "start": {"date": "2026-12-20"}, "end": {"date": "2026-12-21"}}));
        }
        sync_with(&v, &mut g).unwrap();
        fs::remove_dir_all(v.abs("Calendar")).unwrap();
        let r = sync_with(&v, &mut g).unwrap();
        assert!(r.errors.iter().any(|e| e.contains("didn't delete")), "{r:?}");
        assert!(g.events.values().all(|x| x["status"] != "cancelled"));
    }

    #[test]
    fn unsupported_rules_use_google_dates() {
        let (_d, v) = setup();
        let mut g = Fake::default();
        g.put(json!({"id": "m", "summary": "Board meeting", "start": {"date": "2026-12-08"}, "end": {"date": "2026-12-09"}, "recurrence": ["RRULE:FREQ=MONTHLY;BYDAY=2TU"]}));
        sync_with(&v, &mut g).unwrap();
        let evs = calendar::events(&v, "2026-12-01", "2026-12-31").unwrap();
        let dates: Vec<&str> = evs.iter().filter(|e| e.title == "Board meeting").map(|e| e.date.as_str()).collect();
        assert_eq!(dates, vec!["2026-12-08", "2026-12-15"], "dates come from Google's instances");
        assert!(calendar::rule_supported("FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270101"));
        assert!(!calendar::rule_supported("FREQ=MONTHLY;BYDAY=2TU"));
        assert!(!calendar::rule_supported("FREQ=MONTHLY;BYMONTHDAY=-1"));
    }

    #[test]
    fn read_only_calendars_never_push() {
        let (_d, v) = setup();
        save_links(&v, vec![LinkedCal { id: "holidays".into(), name: "Holidays".into(), local: "Holidays".into(), read_only: true, ..Default::default() }]).unwrap();
        let mut g = Fake::default();
        g.put(json!({"id": "h", "summary": "Christmas", "start": {"date": "2026-12-25"}, "end": {"date": "2026-12-26"}}));
        sync_with(&v, &mut g).unwrap();
        let ev = calendar::events(&v, "2026-12-25", "2026-12-25").unwrap();
        assert!(ev.iter().any(|e| e.title == "Christmas" && e.read_only));
        let (p, _, _) = find(&v, "Christmas").unwrap();
        let mut e = calendar::get(&v, &p).unwrap();
        e.title = "Xmas".into();
        calendar::save(&v, &e).unwrap();
        sync_with(&v, &mut g).unwrap();
        assert!(g.log.is_empty(), "{:?}", g.log);
    }

    #[test]
    fn helpers() {
        assert_eq!(dec("a%2Fb+c"), "a/b c");
        assert_eq!(enc("a b/c"), "a%20b%2Fc");
        assert_eq!(html_to_text("x<br>y &amp; <a href=\"https://a.b\">link</a>"), "x\ny & [link](https://a.b)");
        let f = from_google(&json!({"summary": "x", "start": {"dateTime": "2026-12-15T23:00:00Z"}, "end": {"dateTime": "2026-12-16T00:30:00Z"}, "recurrence": ["RRULE:FREQ=DAILY;UNTIL=20261231T155959Z"]})).unwrap();
        let expected_until = calendar::to_local(NaiveDate::from_ymd_opt(2026, 12, 31).unwrap().and_hms_opt(15, 59, 59).unwrap(), None, true).format("%Y%m%d").to_string();
        assert_eq!(f.repeat.unwrap(), format!("FREQ=DAILY;UNTIL={expected_until}"));
    }
}
