//! Reading and writing the local event files. Their paths come from walking `Calendar/`, never from
//! outside, so they go through the vault's `*_found` calls: a hidden file, or a `Calendar` that is a link,
//! has to take the google_id it is given, or every sync would send the event again.
use super::*;

pub(super) struct Local_ {
    pub(super) path: String,
    pub(super) fm: serde_yaml::Mapping,
    pub(super) body: String,
}

/// Every event file, read from disk (not the index, which may be rebuilding:
/// a missing file here means "deleted" and would delete it on Google).
pub(super) fn local_files(v: &Vault) -> Vec<Local_> {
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

/// Where those files are, for a calendar rename: it has to reach every file the sync can see.
pub(crate) fn event_paths(v: &Vault) -> Vec<String> {
    local_files(v).into_iter().map(|f| f.path).collect()
}

pub(super) fn gid(fm: &serde_yaml::Mapping) -> Option<String> {
    markdown::get_str(fm, "google_id").filter(|x| !x.is_empty())
}

pub(super) fn mtime(v: &Vault, rel: &str) -> i64 {
    fs::metadata(v.abs(rel)).and_then(|m| m.modified()).map(|t| DateTime::<Local>::from(t).timestamp()).unwrap_or(0)
}

pub(super) fn sv(s: &str) -> Value {
    markdown::str_val(s.trim())
}

/// Write (create or update) an event file from Google's version. Renames the
/// file when its date or title changed. Returns the path.
pub(super) fn write_from_google(v: &Vault, existing: Option<&str>, f: &Fields, cal: &LinkedCal, g: &Json, extra: &[(&str, Value)]) -> Result<String> {
    let probe = calendar::Event { title: f.title.clone(), date: ymd(f.date), ..Default::default() };
    let mut rel = calendar::file_for(v, &probe, existing);
    if let Some(old) = existing.filter(|p| v.abs(p).exists()) {
        if old != rel {
            v.rename_found(old, &rel)?;
        } else {
            rel = old.to_string();
        }
    }
    let mut doc = v.read_found(&rel).map(|s| markdown::parse(&s)).unwrap_or_default();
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
    v.write_found(&rel, &markdown::render(&doc))?;
    Ok(rel)
}

pub(super) fn reread(v: &Vault, rel: &str) -> Option<(serde_yaml::Mapping, String)> {
    let d = markdown::parse(&v.read_found(rel)?);
    Some((d.fm, d.body))
}
