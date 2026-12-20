//! Sign-in: OAuth 2 for desktop apps (loopback redirect and PKCE), and listing the account's calendars.
use super::*;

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
