//! Search and links between pages: backlinks, link targets.
use super::{err, AppState, Res};
use crate::{index, journal, markdown, notes};
use serde::Serialize;
use tauri::{State};

#[tauri::command]
pub fn search(state: State<AppState>, query: String, module: Option<String>, limit: Option<i64>) -> Res<Vec<journal::SearchHit>> {
    journal::search(&*state.vault()?, &query, module.as_deref(), limit.unwrap_or(20)).map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backlink {
    path: String,
    module: String,
    title: String,
    date: Option<String>,
    snippet: String,
}

/// Pages that link to `path`. A page is known by its file name, title and id.
#[tauri::command]
pub fn backlinks(state: State<AppState>, path: String) -> Res<Vec<Backlink>> {
    let v = state.vault()?;
    let stem = journal::stem(&path);
    let mut keys = vec![stem.clone()];
    {
        let db = v.db();
        if let Ok((title, id)) = db.query_row(
            "SELECT title, COALESCE(id,'') FROM files WHERE path=?1",
            [&path],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        ) {
            keys.push(title);
            keys.push(id);
        }
    }
    let rows = index::backlinks(&v.db(), &keys, &path).map_err(err)?;
    let needles: Vec<String> = keys.iter().filter(|k| !k.is_empty()).map(|k| k.to_lowercase()).collect();
    Ok(rows
        .into_iter()
        .map(|(p, module, title, body)| {
            // the line that contains the link, as context
            let snippet = body
                .lines()
                .find(|l| {
                    let ll = l.to_lowercase();
                    needles.iter().any(|n| ll.contains(&format!("[[{n}")))
                })
                .map(|l| markdown::excerpt(l, 160))
                .unwrap_or_default();
            let date = (module == "journal").then(|| journal::stem(&p));
            Backlink { path: p, module, title, date, snippet }
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    module: String,
    path: Option<String>,
    key: String,
    label: String,
}

/// Where a `[[target]]` points. Dates always resolve to a journal day.
#[tauri::command]
pub fn resolve_link(state: State<AppState>, target: String) -> Res<Option<LinkTarget>> {
    let v = state.vault()?;
    let (name, _) = notes::split_target(&target);
    let t = name.as_str();
    if journal::parse_date(t).is_ok() {
        return Ok(Some(LinkTarget { module: "journal".into(), path: None, key: t.into(), label: t.into() }));
    }
    let db = v.db();
    let found = db
        .query_row(
            "SELECT path, module, title, COALESCE(id,'') FROM files
             WHERE (module IN ('journal','habit','note','template') OR module LIKE 'record:%')
               AND (lower(title)=lower(?1) OR lower(id)=lower(?1) OR lower(path) LIKE '%/' || lower(?1) || '.md')
             ORDER BY CASE module WHEN 'habit' THEN 0 WHEN 'journal' THEN 1 ELSE 2 END LIMIT 1",
            [t],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)),
        )
        .ok();
    Ok(found.map(|(path, module, title, id)| {
        let key = match module.as_str() {
            "journal" => journal::stem(&path),
            m if m.starts_with("record:") => path.clone(),
            _ => id,
        };
        LinkTarget { module, path: Some(path), key, label: title }
    }))
}

/// Suggestions for `[[` autocomplete: habits, collection records, notes, journal days.
#[tauri::command]
pub fn link_targets(state: State<AppState>, query: String) -> Res<Vec<LinkTarget>> {
    let v = state.vault()?;
    let db = v.db();
    let q = format!("%{}%", query.to_lowercase());
    let mut st = db
        .prepare(
            "SELECT path, module, title FROM files
             WHERE (module IN ('journal','habit','note') OR module LIKE 'record:%') AND (lower(title) LIKE ?1 OR lower(path) LIKE ?1)
             ORDER BY CASE WHEN module = 'habit' THEN 0 WHEN module LIKE 'record:%' THEN 1 WHEN module = 'note' THEN 2 ELSE 3 END, path DESC LIMIT 30",
        )
        .map_err(err)?;
    let rows = st
        .query_map([q], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .map_err(err)?;
    Ok(rows
        .flatten()
        .map(|(path, module, title)| {
            let stem = journal::stem(&path);
            let (key, label) = match module.as_str() {
                "journal" => (stem.clone(), if title.is_empty() { stem } else { format!("{stem} · {title}") }),
                "habit" => (title.clone(), title),
                _ => (stem.clone(), if title.is_empty() { stem } else { title }),
            };
            LinkTarget { module, path: Some(path), key, label }
        })
        .collect())
}
