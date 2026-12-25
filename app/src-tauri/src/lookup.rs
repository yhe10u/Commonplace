//! Look up details and covers for collection records from free public sources.
//!
//! | provider | source                         | key needed |
//! |----------|--------------------------------|------------|
//! | books    | Open Library                   | no         |
//! | anime    | AniList (GraphQL)              | no         |
//! | shows    | TVmaze                         | no         |
//! | movies   | TMDB if a key is set, otherwise Wikipedia (no posters) | optional |
//! | manga    | AniList (GraphQL)              | no         |
//! | games    | Wikidata (CC0)                 | no         |
//! | music    | MusicBrainz (CC0) + Cover Art Archive | no  |
//!
//! `search_all` asks every source at once for "Log media".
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
    /// What it is: book, movie, show, anime, manga, game or album.
    pub medium: String,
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
        .user_agent("Commonplace/0.1 (personal journal app)")
        .build()
        .into()
}

fn get_json(url: &str) -> Result<Json> {
    // a busy or rate-limited service (MusicBrainz asks for one request a second) gets one more try
    let mut r = match agent().get(url).call() {
        Err(ureq::Error::StatusCode(503 | 429)) => {
            std::thread::sleep(Duration::from_millis(1300));
            agent().get(url).call()
        }
        other => other,
    }
    .map_err(|e| anyhow!("Lookup failed: {e}"))?;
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
    let mut items = match provider {
        "books" => books(q),
        "anime" => anilist(q, "ANIME"),
        "manga" => anilist(q, "MANGA"),
        "shows" => shows(q),
        "games" => games(q),
        "music" => music(q),
        "movies" => match tmdb_key.filter(|k| !k.trim().is_empty()) {
            Some(k) => tmdb(q, k),
            None => wikipedia_films(q),
        },
        _ => bail!("Unknown lookup source: {provider}"),
    }?;
    for it in &mut items {
        if it.medium.is_empty() {
            it.medium = match provider {
                "books" => "book",
                "anime" => "anime",
                "manga" => "manga",
                "shows" => "show",
                "games" => "game",
                "music" => "album",
                _ => if it.fields.get("kind").and_then(|k| k.as_str()) == Some("Show") { "show" } else { "movie" },
            }
            .into();
        }
    }
    Ok(items)
}

/// Every source at once, for "Log media": each runs in its own thread, a
/// source that fails or is slow is left out, and up to `per` results come
/// from each.
pub fn search_all(query: &str, tmdb_key: Option<&str>, per: usize) -> Result<Vec<Item>> {
    const ALL: [&str; 7] = ["books", "movies", "shows", "anime", "manga", "games", "music"];
    let key = tmdb_key.map(String::from);
    let handles: Vec<_> = ALL
        .iter()
        .map(|p| {
            let (p, q, key) = (p.to_string(), query.to_string(), key.clone());
            std::thread::spawn(move || search(&p, &q, key.as_deref()))
        })
        .collect();
    let words = query_words(query);
    let mut lists = vec![];
    let mut errors = 0;
    for h in handles {
        match h.join() {
            // across every catalogue, keep only titles with the words you typed
            Ok(Ok(items)) => lists.push(items.into_iter().filter(|it| matches_words(&format!("{} {}", it.title, it.subtitle), &words)).take(per).collect::<Vec<_>>()),
            _ => errors += 1,
        }
    }
    if lists.iter().all(|l| l.is_empty()) && errors == ALL.len() {
        bail!("Couldn't reach any catalogue. Check your internet connection.");
    }
    // take turns between catalogues, so the first screen shows every kind
    let mut out = vec![];
    for i in 0..per {
        for l in &lists {
            if let Some(it) = l.get(i) {
                out.push(it.clone());
            }
        }
    }
    Ok(out)
}

fn query_words(q: &str) -> Vec<String> {
    q.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 3).map(|w| w.to_lowercase()).collect()
}

/// Every longer word of the search appears in the title.
fn matches_words(title: &str, words: &[String]) -> bool {
    let t = title.to_lowercase();
    words.iter().all(|w| t.contains(w.as_str()))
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
                ..Default::default()
            }
        })
        .collect())
}

/// Anime or manga from AniList (`kind` is "ANIME" or "MANGA").
fn anilist(q: &str, kind: &str) -> Result<Vec<Item>> {
    let body = json!({
        "query": format!("query($s:String){{Page(perPage:12){{media(search:$s,type:{kind},sort:SEARCH_MATCH){{title{{romaji english}} coverImage{{extraLarge large}} format episodes chapters volumes season seasonYear startDate{{year}} genres studios(isMain:true){{nodes{{name}}}} staff(perPage:2,sort:RELEVANCE){{nodes{{name{{full}}}}}} siteUrl description(asHtml:false)}}}}}}"),
        "variables": {"s": q}
    });
    let manga = kind == "MANGA";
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
            if manga {
                let author = m["staff"]["nodes"].as_array().and_then(|a| a.first()).and_then(|x| x["name"]["full"].as_str()).unwrap_or("").to_string();
                let year = m["startDate"]["year"].as_i64();
                let format = match s(m, &["format"]).as_deref() {
                    Some("NOVEL") => "Light novel".to_string(),
                    Some("ONE_SHOT") => "One-shot".to_string(),
                    _ => "Manga".to_string(),
                };
                let mut f = Map::new();
                f.insert("author".into(), json!(author));
                f.insert("kind".into(), json!(format));
                for k in ["chapters", "volumes"] {
                    if let Some(n) = m[k].as_i64() {
                        f.insert(k.into(), json!(n));
                    }
                }
                f.insert("genres".into(), m["genres"].clone());
                if let Some(y) = year {
                    f.insert("year".into(), json!(y));
                }
                if let Some(u) = s(m, &["siteUrl"]) {
                    f.insert("link".into(), json!(u));
                }
                if let Some(d) = s(m, &["description"]) {
                    f.insert("summary".into(), json!(strip_html(&d)));
                }
                return Item {
                    subtitle: [author, format].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · "),
                    year,
                    cover: s(m, &["coverImage", "extraLarge"]).or_else(|| s(m, &["coverImage", "large"])),
                    title,
                    fields: f,
                    ..Default::default()
                };
            }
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
                ..Default::default()
            }
        })
        .collect())
}

/// Video games from Wikidata (CC0): search, then read release date, developer
/// and genre from the items, then the names of those.
fn games(q: &str) -> Result<Vec<Item>> {
    let found = get_json(&format!(
        "https://www.wikidata.org/w/api.php?action=wbsearchentities&search={}&language=en&type=item&limit=25&format=json",
        enc(q)
    ))?;
    let hits: Vec<(String, String, String)> = found["search"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|h| {
            let desc = s(h, &["description"]).unwrap_or_default();
            if !desc.to_lowercase().contains("video game") {
                return None;
            }
            Some((s(h, &["id"])?, s(h, &["label"])?, desc))
        })
        .take(10)
        .collect();
    if hits.is_empty() {
        return Ok(vec![]);
    }
    let ids: Vec<&str> = hits.iter().map(|h| h.0.as_str()).collect();
    let ents = get_json(&format!("https://www.wikidata.org/w/api.php?action=wbgetentities&ids={}&props=claims&format=json", ids.join("|")))?;
    let claim_ids = |e: &Json, p: &str| -> Vec<String> {
        e["claims"][p].as_array().into_iter().flatten().filter_map(|c| s(c, &["mainsnak", "datavalue", "value", "id"])).take(3).collect()
    };
    let mut wanted: Vec<String> = vec![];
    for id in &ids {
        let e = &ents["entities"][*id];
        wanted.extend(claim_ids(e, "P178"));
        wanted.extend(claim_ids(e, "P136"));
    }
    wanted.sort();
    wanted.dedup();
    let mut names: std::collections::HashMap<String, String> = Default::default();
    for chunk in wanted.chunks(45) {
        let l = get_json(&format!("https://www.wikidata.org/w/api.php?action=wbgetentities&ids={}&props=labels&languages=en&format=json", chunk.join("|")))?;
        for id in chunk {
            if let Some(n) = s(&l["entities"][id.as_str()], &["labels", "en", "value"]) {
                names.insert(id.clone(), n);
            }
        }
    }
    Ok(hits
        .into_iter()
        .map(|(id, title, desc)| {
            let e = &ents["entities"][id.as_str()];
            let year = e["claims"]["P577"].as_array().into_iter().flatten()
                .filter_map(|c| s(c, &["mainsnak", "datavalue", "value", "time"]))
                .filter_map(|t| t.trim_start_matches('+').get(..4).and_then(|y| y.parse::<i64>().ok()))
                .min();
            let label = |p: &str| claim_ids(e, p).iter().filter_map(|i| names.get(i).cloned()).collect::<Vec<_>>();
            let devs = label("P178");
            let mut f = Map::new();
            f.insert("kind".into(), json!("Game"));
            f.insert("author".into(), json!(devs.join(", ")));
            f.insert("genres".into(), json!(label("P136")));
            if let Some(y) = year {
                f.insert("year".into(), json!(y));
            }
            f.insert("summary".into(), json!(desc));
            f.insert("link".into(), json!(format!("https://www.wikidata.org/wiki/{id}")));
            Item {
                subtitle: if devs.is_empty() { desc } else { devs.join(", ") },
                year,
                title,
                fields: f,
                ..Default::default()
            }
        })
        .collect())
}

/// Albums, EPs and singles from MusicBrainz (CC0), covers from the Cover Art Archive.
fn music(q: &str) -> Result<Vec<Item>> {
    let j = get_json(&format!("https://musicbrainz.org/ws/2/release-group/?query={}&fmt=json&limit=12", enc(q)))?;
    Ok(j["release-groups"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let id = s(r, &["id"])?;
            let title = s(r, &["title"])?;
            let artist = r["artist-credit"].as_array().map(|a| a.iter().filter_map(|c| c["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
            let year = s(r, &["first-release-date"]).and_then(|d| d.get(..4).and_then(|y| y.parse::<i64>().ok()));
            let kind = s(r, &["primary-type"]).unwrap_or_else(|| "Album".into());
            let mut f = Map::new();
            f.insert("author".into(), json!(artist));
            f.insert("kind".into(), json!(kind));
            let tags: Vec<String> = r["tags"].as_array().into_iter().flatten().filter_map(|t| s(t, &["name"])).take(4).collect();
            f.insert("genres".into(), json!(tags));
            if let Some(y) = year {
                f.insert("year".into(), json!(y));
            }
            f.insert("link".into(), json!(format!("https://musicbrainz.org/release-group/{id}")));
            Some(Item {
                subtitle: [artist, kind].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · "),
                year,
                cover: Some(format!("https://coverartarchive.org/release-group/{id}/front-250")),
                title,
                fields: f,
                ..Default::default()
            })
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
                ..Default::default()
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
                ..Default::default()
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
            Some(Item { title: clean, subtitle: desc, year, cover: None, fields: f, ..Default::default() })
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
    let dir = v.inside("Attachments/covers")?;
    std::fs::create_dir_all(&dir)?;
    let base = markdown::slug(title);
    let mut name = format!("{base}.{ext}");
    let mut n = 2;
    // (a dangling link counts as taken: writing to it would follow it)
    while dir.join(&name).symlink_metadata().is_ok() {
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
    fn all_search_keeps_titles_with_the_words() {
        let w = query_words("The Bear: s2");
        assert_eq!(w, ["the", "bear"]);
        assert!(matches_words("The Bear", &w));
        assert!(!matches_words("Not Dead Yet", &query_words("dune")));
        assert!(matches_words("Frank Herbert's Dune", &query_words("dune")));
    }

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
        let g = search("games", "hollow knight", None).unwrap();
        assert!(g.iter().any(|x| x.year == Some(2017) && x.medium == "game"), "{g:?}");
        let mu = search("music", "abbey road", None).unwrap();
        assert!(mu.iter().take(6).any(|x| x.fields["author"].as_str().unwrap().contains("Beatles")), "{mu:?}");
        let ma = search("manga", "berserk", None).unwrap();
        assert!(ma[0].fields["author"].as_str().unwrap().contains("Miura"), "{ma:?}");
        let all = search_all("dune", None, 6).unwrap();
        let media: std::collections::HashSet<_> = all.iter().map(|x| x.medium.as_str()).collect();
        assert!(media.contains("book") && media.contains("movie"), "{media:?}");
    }
}
