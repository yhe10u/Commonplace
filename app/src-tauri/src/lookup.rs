//! Look up details and covers for collection records from free public sources.
//!
//! | provider | source                         | key needed |
//! |----------|--------------------------------|------------|
//! | books    | Open Library                   | no         |
//! | anime    | AniList (GraphQL)              | no         |
//! | shows    | TVmaze                         | no         |
//! | movies   | TMDB if a key is set, otherwise Wikipedia (no posters) | optional |
//!
//! Only the search text is sent. Chosen covers are downloaded into the vault
//! (`Attachments/covers/`) so they show offline and never go stale.

use crate::{markdown, vault::Vault};
use anyhow::{anyhow, bail, Result};
use serde::Serialize;
use serde_json::{json, Map, Value as Json};
use std::time::Duration;

#[derive(Serialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub title: String,
    /// Second line in the results list (author, studio…).
    pub subtitle: String,
    pub year: Option<i64>,
    /// Remote cover image, if any.
    pub cover: Option<String>,
    /// Provider fields: author, year, pages, genres, episodes, studio, season, link, director, kind, summary.
    pub fields: Map<String, Json>,
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(15)))
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).build())
        .user_agent("LTMS/0.1 (personal journal app)")
        .build()
        .into()
}

fn get_json(url: &str) -> Result<Json> {
    let mut r = agent().get(url).call().map_err(|e| anyhow!("Lookup failed: {e}"))?;
    Ok(serde_json::from_str(&r.body_mut().read_to_string()?)?)
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.trim().bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn s(v: &Json, path: &[&str]) -> Option<String> {
    let mut cur = v;
    for p in path {
        cur = cur.get(*p)?;
    }
    match cur {
        Json::String(x) if !x.is_empty() => Some(x.clone()),
        Json::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn strip_html(s: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in s.chars() {
        match c {
            '<' => tag = true,
            '>' => tag = false,
            _ if !tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").trim().to_string()
}

pub fn search(provider: &str, query: &str, tmdb_key: Option<&str>) -> Result<Vec<Item>> {
    let q = query.trim();
    if q.len() < 2 {
        return Ok(vec![]);
    }
    match provider {
        "books" => books(q),
        "anime" => anime(q),
        "shows" => shows(q),
        "movies" => match tmdb_key.filter(|k| !k.trim().is_empty()) {
            Some(k) => tmdb(q, k),
            None => wikipedia_films(q),
        },
        _ => bail!("Unknown lookup source: {provider}"),
    }
}

fn books(q: &str) -> Result<Vec<Item>> {
    let j = get_json(&format!(
        "https://openlibrary.org/search.json?q={}&limit=12&fields=key,title,author_name,first_publish_year,cover_i,number_of_pages_median,subject",
        enc(q)
    ))?;
    Ok(j["docs"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|d| {
            let author = d["author_name"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).take(3).collect::<Vec<_>>().join(", ")).unwrap_or_default();
            let year = d["first_publish_year"].as_i64();
            let mut f = Map::new();
            f.insert("author".into(), json!(author));
            if let Some(y) = year {
                f.insert("year".into(), json!(y));
            }
            if let Some(p) = d["number_of_pages_median"].as_i64() {
                f.insert("pages".into(), json!(p));
            }
            let subjects: Vec<String> = d["subject"].as_array().into_iter().flatten().filter_map(|x| x.as_str()).take(12).map(String::from).collect();
            f.insert("genres".into(), json!(subjects));
            if let Some(k) = s(d, &["key"]) {
                f.insert("link".into(), json!(format!("https://openlibrary.org{k}")));
            }
            Item {
                title: s(d, &["title"]).unwrap_or_default(),
                subtitle: author,
                year,
                cover: d["cover_i"].as_i64().map(|c| format!("https://covers.openlibrary.org/b/id/{c}-L.jpg")),
                fields: f,
            }
        })
        .collect())
}

fn anime(q: &str) -> Result<Vec<Item>> {
    let body = json!({
        "query": "query($s:String){Page(perPage:12){media(search:$s,type:ANIME,sort:SEARCH_MATCH){title{romaji english} coverImage{extraLarge large} episodes season seasonYear genres studios(isMain:true){nodes{name}} siteUrl description(asHtml:false)}}}",
        "variables": {"s": q}
    });
    let mut r = agent()
        .post("https://graphql.anilist.co")
        .header("Content-Type", "application/json")
        .send(body.to_string())
        .map_err(|e| anyhow!("Lookup failed: {e}"))?;
    let j: Json = serde_json::from_str(&r.body_mut().read_to_string()?)?;
    Ok(j["data"]["Page"]["media"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|m| {
            let title = s(m, &["title", "english"]).or_else(|| s(m, &["title", "romaji"])).unwrap_or_default();
            let studio = m["studios"]["nodes"].as_array().and_then(|a| a.first()).and_then(|x| x["name"].as_str()).unwrap_or("").to_string();
            let season = match (s(m, &["season"]), m["seasonYear"].as_i64()) {
                (Some(se), Some(y)) => format!("{} {y}", se[..1].to_uppercase() + &se[1..].to_lowercase()),
                (None, Some(y)) => y.to_string(),
                _ => String::new(),
            };
            let mut f = Map::new();
            if let Some(e) = m["episodes"].as_i64() {
                f.insert("episodes".into(), json!(e));
            }
            f.insert("studio".into(), json!(studio));
            f.insert("season".into(), json!(season));
            f.insert("genres".into(), m["genres"].clone());
            if let Some(y) = m["seasonYear"].as_i64() {
                f.insert("year".into(), json!(y));
            }
            if let Some(u) = s(m, &["siteUrl"]) {
                f.insert("link".into(), json!(u));
            }
            if let Some(d) = s(m, &["description"]) {
                f.insert("summary".into(), json!(strip_html(&d)));
            }
            let romaji = s(m, &["title", "romaji"]).filter(|r| *r != title);
            Item {
                subtitle: [Some(studio), Some(season), romaji].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · "),
                year: m["seasonYear"].as_i64(),
                cover: s(m, &["coverImage", "extraLarge"]).or_else(|| s(m, &["coverImage", "large"])),
                title,
                fields: f,
            }
        })
        .collect())
}

fn shows(q: &str) -> Result<Vec<Item>> {
    let j = get_json(&format!("https://api.tvmaze.com/search/shows?q={}", enc(q)))?;
    Ok(j.as_array()
        .into_iter()
        .flatten()
        .take(12)
        .map(|r| {
            let sh = &r["show"];
            let year = s(sh, &["premiered"]).and_then(|p| p.get(..4).and_then(|y| y.parse().ok()));
            let net = s(sh, &["network", "name"]).or_else(|| s(sh, &["webChannel", "name"])).unwrap_or_default();
            let mut f = Map::new();
            f.insert("kind".into(), json!("Show"));
            if let Some(y) = year {
                f.insert("year".into(), json!(y));
            }
            f.insert("genres".into(), sh["genres"].clone());
            if let Some(u) = s(sh, &["url"]) {
                f.insert("link".into(), json!(u));
            }
            if let Some(d) = s(sh, &["summary"]) {
                f.insert("summary".into(), json!(strip_html(&d)));
            }
            Item {
                title: s(sh, &["name"]).unwrap_or_default(),
                subtitle: [net, year.map(|y: i64| y.to_string()).unwrap_or_default()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · "),
                year,
                cover: s(sh, &["image", "original"]).or_else(|| s(sh, &["image", "medium"])),
                fields: f,
            }
        })
        .collect())
}

fn tmdb(q: &str, key: &str) -> Result<Vec<Item>> {
    let j = get_json(&format!("https://api.themoviedb.org/3/search/multi?query={}&include_adult=false&api_key={}", enc(q), enc(key)))?;
    if let Some(msg) = s(&j, &["status_message"]) {
        bail!("TMDB: {msg}");
    }
    Ok(j["results"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| matches!(r["media_type"].as_str(), Some("movie") | Some("tv")))
        .take(12)
        .map(|r| {
            let tv = r["media_type"] == "tv";
            let date = s(r, &[if tv { "first_air_date" } else { "release_date" }]).unwrap_or_default();
            let year = date.get(..4).and_then(|y| y.parse().ok());
            let mut f = Map::new();
            f.insert("kind".into(), json!(if tv { "Show" } else { "Movie" }));
            if let Some(y) = year {
                f.insert("year".into(), json!(y));
            }
            if let Some(o) = s(r, &["overview"]) {
                f.insert("summary".into(), json!(o));
            }
            if let Some(id) = r["id"].as_i64() {
                f.insert("link".into(), json!(format!("https://www.themoviedb.org/{}/{id}", if tv { "tv" } else { "movie" })));
            }
            Item {
                title: s(r, &[if tv { "name" } else { "title" }]).unwrap_or_default(),
                subtitle: format!("{}{}", if tv { "TV show" } else { "Movie" }, year.map(|y: i64| format!(" · {y}")).unwrap_or_default()),
                year,
                cover: s(r, &["poster_path"]).map(|p| format!("https://image.tmdb.org/t/p/w500{p}")),
                fields: f,
            }
        })
        .collect())
}

/// Films and series from Wikipedia: title, year and director from the short
/// description ("2024 film by Denis Villeneuve"). No posters (those are not free images).
fn wikipedia_films(q: &str) -> Result<Vec<Item>> {
    let j = get_json(&format!(
        "https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch={}&gsrlimit=15&prop=description&format=json&formatversion=2",
        enc(&format!("{q} film OR series"))
    ))?;
    let mut pages: Vec<&Json> = j["query"]["pages"].as_array().into_iter().flatten().collect();
    pages.sort_by_key(|p| p["index"].as_i64().unwrap_or(99));
    Ok(pages
        .into_iter()
        .filter_map(|p| {
            let desc = s(p, &["description"]).unwrap_or_default();
            let lower = desc.to_lowercase();
            let is_film = lower.contains("film");
            let is_show = lower.contains("series") || lower.contains("television");
            if !is_film && !is_show {
                return None;
            }
            let year = desc.split_whitespace().find_map(|w| w.get(..4).and_then(|y| y.parse::<i64>().ok()).filter(|y| (1880..2100).contains(y)));
            let title = s(p, &["title"])?;
            let clean = title.split(" (").next().unwrap_or(&title).to_string();
            let mut f = Map::new();
            f.insert("kind".into(), json!(if is_film { "Movie" } else { "Show" }));
            if let Some(y) = year {
                f.insert("year".into(), json!(y));
            }
            if let Some(dir) = desc.split(" by ").nth(1) {
                f.insert("director".into(), json!(dir.trim()));
            }
            f.insert("link".into(), json!(format!("https://en.wikipedia.org/wiki/{}", title.replace(' ', "_"))));
            Some(Item { title: clean, subtitle: desc, year, cover: None, fields: f })
        })
        .take(10)
        .collect())
}

/// Download a cover into `Attachments/covers/` and return its vault path.
pub fn download_cover(v: &Vault, url: &str, title: &str) -> Result<String> {
    if !url.starts_with("https://") {
        bail!("Covers must come from an https address");
    }
    let mut r = agent().get(url).call().map_err(|e| anyhow!("Couldn't download the cover: {e}"))?;
    let ctype = r.headers().get("content-type").and_then(|h| h.to_str().ok()).unwrap_or("").to_string();
    let ext = if ctype.contains("png") { "png" } else if ctype.contains("webp") { "webp" } else { "jpg" };
    let bytes = r.body_mut().with_config().limit(15 * 1024 * 1024).read_to_vec()?;
    if bytes.len() < 200 {
        bail!("The cover image was empty");
    }
    let dir = v.root.join("Attachments/covers");
    std::fs::create_dir_all(&dir)?;
    let base = markdown::slug(title);
    let mut name = format!("{base}.{ext}");
    let mut n = 2;
    while dir.join(&name).exists() {
        name = format!("{base}-{n}.{ext}");
        n += 1;
    }
    std::fs::write(dir.join(&name), bytes)?;
    Ok(format!("Attachments/covers/{name}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_encoding_and_html() {
        assert_eq!(enc("Dune: Part Two & more"), "Dune%3A+Part+Two+%26+more");
        assert_eq!(strip_html("<p>A <b>bold</b> &amp; quiet story.</p>"), "A bold & quiet story.");
    }

    /// Hits the real services; run with `cargo test -- --ignored` when online.
    #[test]
    #[ignore]
    fn live_providers() {
        let b = search("books", "project hail mary", None).unwrap();
        assert!(b[0].cover.is_some() && b[0].fields["author"].as_str().unwrap().contains("Weir"));
        let a = search("anime", "frieren", None).unwrap();
        assert!(a[0].fields["episodes"].as_i64().unwrap() > 0);
        let s = search("shows", "severance", None).unwrap();
        assert!(s[0].cover.is_some());
        let m = search("movies", "dune part two", None).unwrap();
        assert!(m.iter().any(|x| x.year == Some(2024)));
    }
}
