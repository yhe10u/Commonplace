//! The sync itself: pull (with sync tokens), then push local changes.
use super::*;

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

pub(super) static SYNC_LOCK: Mutex<()> = Mutex::new(());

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

pub(super) fn pull(v: &Vault, api: &mut dyn Remote, cal: &LinkedCal, st: &mut State, rep: &mut Report) -> Result<()> {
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
pub(super) fn add_to_list(v: &Vault, path: &str, key: &str, date: &str, st: &mut State, master: &str, rep: &mut Report) -> Result<()> {
    let Some(src) = v.read_found(path) else { return Ok(()) };
    let mut doc = markdown::parse(&src);
    let mut list = markdown::get_list(&doc.fm, key);
    if list.iter().any(|d| d == date) {
        return Ok(());
    }
    let was_clean = st.events.get(master).is_some_and(|b| b.hash == hash(&doc.fm, &doc.body));
    list.push(date.into());
    list.sort();
    markdown::set(&mut doc.fm, key, markdown::list_val(&list));
    v.write_found(path, &markdown::render(&doc))?;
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
pub(super) fn remote_deleted(v: &Vault, id: &str, local: Option<&str>, base: Option<&Base>, st: &mut State, rep: &mut Report) -> Result<()> {
    if let Some(path) = local {
        if let Some((mut fm, body)) = reread(v, path) {
            let edited = base.is_some_and(|b| b.hash != hash(&fm, &body));
            if edited {
                for k in ["google_id", "google_cal", "google_recurring"] {
                    markdown::set(&mut fm, k, Value::Null);
                }
                v.write_found(path, &markdown::render(&markdown::Doc { fm, body }))?;
            } else {
                v.trash_found(path)?;
                rep.removed += 1;
            }
            rep.paths.push(path.into());
        }
    }
    st.events.remove(id);
    Ok(())
}

pub(super) fn push(v: &Vault, api: &mut dyn Remote, cal: &LinkedCal, tz: &str, st: &mut State, rep: &mut Report) -> Result<()> {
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
                        v.trash_found(&f.path)?;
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
            v.write_found(&f.path, &markdown::render(&markdown::Doc { fm: fm.clone(), body: f.body.clone() }))?;
            rep.paths.push(f.path.clone());
        }
        st.events.insert(new_id, Base { cal: cal.id.clone(), hash: hash(&fm, &f.body), etag: result["etag"].as_str().unwrap_or("").into() });
        rep.pushed += 1;
    }
    Ok(())
}

/// Events moved from a linked calendar to one that isn't linked: remove them
/// from Google and make them plain local events.
pub(super) fn moved_out(v: &Vault, api: &mut dyn Remote, s: &Settings, st: &mut State, rep: &mut Report) {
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
        if v.write_found(&f.path, &markdown::render(&markdown::Doc { fm, body: f.body })).is_ok() {
            rep.paths.push(f.path);
        }
    }
}

pub(super) fn strip_nulls(mut j: Json) -> Json {
    if let Some(o) = j.as_object_mut() {
        o.retain(|_, x| !x.is_null());
        for x in o.values_mut() {
            *x = strip_nulls(x.take());
        }
    }
    j
}
