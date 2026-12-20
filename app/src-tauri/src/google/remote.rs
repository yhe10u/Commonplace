//! The Google Calendar API behind a trait, so the sync logic can be tested offline.
use super::*;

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

pub(super) struct Http {
    pub(super) client_id: String,
    pub(super) agent: ureq::Agent,
}

impl Http {
    pub(super) fn new(client_id: &str) -> Self {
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

    pub(super) fn ok(&mut self, method: &str, url: &str, body: Option<&Json>) -> Result<Json> {
        let (status, j) = self.send(method, url, body)?;
        if !(200..300).contains(&status) {
            bail!("Google Calendar: {} ({status})", google_error(&j));
        }
        Ok(j)
    }
}

pub(super) fn ev_url(cal: &str, id: Option<&str>) -> String {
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
