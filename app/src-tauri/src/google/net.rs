//! HTTP helpers and the cached access token.
use super::*;

pub(super) fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(30)))
        .http_status_as_error(false)
        .user_agent("Commonplace/0.1 (personal calendar sync)")
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).build())
        .build()
        .into()
}

pub(super) fn read(mut r: ureq::http::Response<ureq::Body>) -> Result<(u16, Json)> {
    let status = r.status().as_u16();
    let text = r.body_mut().with_config().limit(20 * 1024 * 1024).read_to_string()?;
    Ok((status, if text.trim().is_empty() { Json::Null } else { serde_json::from_str(&text).unwrap_or(Json::String(text)) }))
}

pub(super) fn google_error(j: &Json) -> String {
    j["error"]["message"].as_str().or(j["error_description"].as_str()).or(j["error"].as_str()).unwrap_or("unknown error").to_string()
}

pub(super) fn b64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub(super) fn random(n: usize) -> String {
    let mut buf = vec![0u8; n];
    getrandom::fill(&mut buf).expect("system random source");
    b64url(&buf)
}

pub(super) fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub(super) fn dec(s: &str) -> String {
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
pub(super) static ACCESS: LazyLock<Mutex<Option<(String, i64)>>> = LazyLock::new(|| Mutex::new(None));

pub(super) fn access_token(client_id: &str, force: bool) -> Result<String> {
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
