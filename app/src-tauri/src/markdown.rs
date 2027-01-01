//! Markdown files with YAML frontmatter: parse, render, links, words.
//!
//! Frontmatter is kept as an ordered `serde_yaml::Mapping`, so keys the app does
//! not know about survive a round trip in their original order.

use regex::Regex;
use serde_yaml::{Mapping, Value};
use std::sync::LazyLock;

#[derive(Debug, Clone, Default)]
pub struct Doc {
    pub fm: Mapping,
    pub body: String,
}

static WIKILINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!?\[\[([^\[\]\|#\n]+)(#[^\[\]\|\n]*)?(\|[^\[\]\n]*)?\]\]").unwrap()
});

/// Split `---\nyaml\n---\nbody` into frontmatter and body. Files without
/// frontmatter (or with invalid YAML) are treated as all body.
pub fn parse(src: &str) -> Doc {
    let src = src.strip_prefix('\u{feff}').unwrap_or(src);
    let rest = match src.strip_prefix("---\n").or_else(|| src.strip_prefix("---\r\n")) {
        Some(r) => r,
        None => return Doc { fm: Mapping::new(), body: src.to_string() },
    };
    // closing fence: a line that is exactly `---`
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end_matches(['\r', '\n']) == "---" {
            let yaml = &rest[..offset];
            let body = &rest[offset + line.len()..];
            let fm = match serde_yaml::from_str::<Value>(yaml) {
                Ok(Value::Mapping(m)) => m,
                Ok(Value::Null) => Mapping::new(),
                _ => return Doc { fm: Mapping::new(), body: src.to_string() },
            };
            let body = body.strip_prefix("\r\n").or_else(|| body.strip_prefix('\n')).unwrap_or(body);
            return Doc { fm, body: body.to_string() };
        }
        offset += line.len();
    }
    Doc { fm: Mapping::new(), body: src.to_string() }
}

pub fn render(doc: &Doc) -> String {
    if doc.fm.is_empty() {
        return doc.body.clone();
    }
    let yaml = serde_yaml::to_string(&doc.fm).unwrap_or_default();
    let mut out = String::with_capacity(yaml.len() + doc.body.len() + 16);
    out.push_str("---\n");
    out.push_str(&yaml);
    if !yaml.ends_with('\n') {
        out.push('\n');
    }
    out.push_str("---\n\n");
    out.push_str(doc.body.trim_start_matches('\n'));
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

// ---------- frontmatter helpers ----------

pub fn get<'a>(fm: &'a Mapping, key: &str) -> Option<&'a Value> {
    fm.get(Value::String(key.to_string()))
}

pub fn get_str(fm: &Mapping, key: &str) -> Option<String> {
    match get(fm, key)? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

pub fn get_i64(fm: &Mapping, key: &str) -> Option<i64> {
    match get(fm, key)? {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f.round() as i64)),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

pub fn get_f64(fm: &Mapping, key: &str) -> Option<f64> {
    match get(fm, key)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

pub fn get_bool(fm: &Mapping, key: &str) -> Option<bool> {
    match get(fm, key)? {
        Value::Bool(b) => Some(*b),
        Value::String(s) => Some(matches!(s.as_str(), "true" | "yes" | "1")),
        _ => None,
    }
}

/// Tags may be a YAML list or a comma/space separated string.
pub fn get_list(fm: &Mapping, key: &str) -> Vec<String> {
    match get(fm, key) {
        Some(Value::Sequence(seq)) => seq
            .iter()
            .filter_map(|v| match v {
                Value::String(s) => Some(s.trim().trim_start_matches('#').to_string()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .filter(|s| !s.is_empty())
            .collect(),
        Some(Value::String(s)) => s
            .split([',', ' '])
            .map(|t| t.trim().trim_start_matches('#').to_string())
            .filter(|t| !t.is_empty())
            .collect(),
        _ => vec![],
    }
}

pub fn set(fm: &mut Mapping, key: &str, value: Value) {
    let k = Value::String(key.to_string());
    if value.is_null() {
        fm.remove(&k);
    } else if let Some(slot) = fm.get_mut(&k) {
        *slot = value; // keeps the key's original position
    } else {
        fm.insert(k, value);
    }
}

pub fn str_val(s: &str) -> Value {
    if s.is_empty() { Value::Null } else { Value::String(s.to_string()) }
}

pub fn list_val(items: &[String]) -> Value {
    if items.is_empty() {
        Value::Null
    } else {
        Value::Sequence(items.iter().map(|s| Value::String(s.clone())).collect())
    }
}

pub fn fm_to_json(fm: &Mapping) -> serde_json::Value {
    serde_json::to_value(fm).unwrap_or(serde_json::Value::Null)
}

// ---------- body helpers ----------

/// Link targets in the body, e.g. `[[Gym]]`, `[[2026-12-14|yesterday]]`, `![[Note#Heading]]`.
pub fn wikilinks(body: &str) -> Vec<String> {
    let mut out: Vec<String> = WIKILINK
        .captures_iter(body)
        .map(|c| c[1].trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    out.sort();
    out.dedup();
    out
}

/// Replace links that point at `old` (case-insensitive) with `new`, keeping
/// any `#heading` and `|alias` parts. Returns None when nothing changed.
pub fn rewrite_links(body: &str, old: &str, new: &str) -> Option<String> {
    let old_l = old.trim().to_lowercase();
    let mut changed = false;
    let out = WIKILINK.replace_all(body, |c: &regex::Captures| {
        if c[1].trim().to_lowercase() == old_l {
            changed = true;
            let bang = if c[0].starts_with('!') { "!" } else { "" };
            format!(
                "{bang}[[{new}{}{}]]",
                c.get(2).map_or("", |m| m.as_str()),
                c.get(3).map_or("", |m| m.as_str())
            )
        } else {
            c[0].to_string()
        }
    });
    changed.then(|| out.into_owned())
}

/// Rewrite `[[old]]` links inside frontmatter values (relation fields, lists,
/// nested maps). Returns true if anything changed.
pub fn rewrite_links_in_fm(fm: &mut Mapping, old: &str, new: &str) -> bool {
    fn walk(v: &mut serde_yaml::Value, old: &str, new: &str) -> bool {
        match v {
            serde_yaml::Value::String(s) => match rewrite_links(s, old, new) {
                Some(t) => {
                    *s = t;
                    true
                }
                None => false,
            },
            serde_yaml::Value::Sequence(seq) => seq.iter_mut().fold(false, |acc, x| walk(x, old, new) | acc),
            serde_yaml::Value::Mapping(m) => m.iter_mut().fold(false, |acc, (_, x)| walk(x, old, new) | acc),
            _ => false,
        }
    }
    fm.iter_mut().fold(false, |acc, (_, v)| walk(v, old, new) | acc)
}

pub fn word_count(body: &str) -> i64 {
    body.split_whitespace()
        .filter(|w| w.chars().any(|c| c.is_alphanumeric()))
        .count() as i64
}

/// What starts the one line of ciphertext in a private toggle list.
pub const SEALED_LINE: &str = "cp-sealed:1:";

/// A line that holds a private toggle's ciphertext, wherever it is nested.
pub fn is_sealed_line(line: &str) -> bool {
    line.find(SEALED_LINE).is_some_and(|i| line[i + SEALED_LINE.len()..].bytes().take_while(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_').count() >= 40)
}

/// `body` without the ciphertext of private toggles. Their titles stay. For everything that reads a
/// page's text to show, count, search or compare it; never for what is written back to the file.
pub fn redact_private(body: &str) -> std::borrow::Cow<'_, str> {
    if !body.contains(SEALED_LINE) {
        return body.into();
    }
    body.split_inclusive('\n').filter(|l| !is_sealed_line(l)).collect::<String>().into()
}

/// First H1 in the body, if any.
pub fn first_heading(body: &str) -> Option<String> {
    body.lines()
        .find_map(|l| l.strip_prefix("# ").map(|t| t.trim().to_string()))
        .filter(|t| !t.is_empty())
}

/// Plain-text preview: drops headings markers, list markers, link brackets.
pub fn excerpt(body: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for line in body.lines() {
        let l = line.trim();
        // headings are structure ("## What happened"), not content
        if l.is_empty() || l.starts_with("```") || l.starts_with("---") || l.starts_with('#') {
            continue;
        }
        let l = l.trim_start_matches('#').trim_start();
        let l = l
            .strip_prefix("- [ ] ")
            .or_else(|| l.strip_prefix("- [x] "))
            .or_else(|| l.strip_prefix("- "))
            .or_else(|| l.strip_prefix("* "))
            .unwrap_or(l);
        let l = WIKILINK.replace_all(l, |c: &regex::Captures| {
            c.get(3).map_or(c[1].to_string(), |a| a.as_str()[1..].to_string())
        });
        let l = l.replace("**", "").replace('_', " ");
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(l.trim());
        if out.chars().count() >= max_chars {
            break;
        }
    }
    if out.chars().count() > max_chars {
        let cut: String = out.chars().take(max_chars).collect();
        return format!("{}…", cut.trim_end());
    }
    out
}

/// Safe file name for a title: strips characters macOS/Windows/Obsidian dislike.
pub fn safe_filename(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| if "/\\:*?\"<>|#^[]".contains(c) { ' ' } else { c })
        .collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    // Drop a leading run that would hide the file (it has a dot, or is all there is). A lone direction
    // mark stays, so a folder that already carries one keeps answering to its own name.
    let rest = s.trim_start_matches(|c: char| c == '.' || c == ' ' || crate::vault::ignorable(c));
    let s = if rest.is_empty() || s[..s.len() - rest.len()].contains('.') { rest.to_string() } else { s };
    if s.is_empty() { "Untitled".into() } else { s }
}

/// Today's date as YYYY-MM-DD, in local time.
pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

pub fn slug(name: &str) -> String {
    let mut s = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_alphanumeric() {
            s.push(c);
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
    }
    let s = s.trim_end_matches('-').to_string();
    if s.is_empty() { "item".into() } else { s }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_preserves_unknown_keys_and_order() {
        let src = "---\ndate: 2026-12-14\ncustom: keep me\nmood: 4\n---\n\nHello [[Gym]]\n";
        let mut d = parse(src);
        assert_eq!(get_i64(&d.fm, "mood"), Some(4));
        set(&mut d.fm, "mood", Value::from(5));
        let out = render(&d);
        assert!(out.contains("custom: keep me"));
        let custom_pos = out.find("custom").unwrap();
        let mood_pos = out.find("mood").unwrap();
        assert!(custom_pos < mood_pos, "key order kept");
        assert!(out.contains("mood: 5"));
        assert!(out.ends_with("Hello [[Gym]]\n"));
    }

    #[test]
    fn no_frontmatter_is_all_body() {
        let d = parse("# Title\ntext");
        assert!(d.fm.is_empty());
        assert_eq!(d.body, "# Title\ntext");
        assert_eq!(first_heading(&d.body).as_deref(), Some("Title"));
    }

    #[test]
    fn links_parse_and_rewrite() {
        let body = "Did [[Gym]] and [[gym|the gym]] then ![[Read 20 min#Notes]] and [[2026-12-13]]";
        assert_eq!(wikilinks(body), vec!["2026-12-13", "Gym", "Read 20 min", "gym"]);
        let out = rewrite_links(body, "Gym", "Strength training").unwrap();
        assert!(out.contains("[[Strength training]]"));
        assert!(out.contains("[[Strength training|the gym]]"));
        assert!(out.contains("![[Read 20 min#Notes]]"));
        assert!(rewrite_links(body, "Nope", "X").is_none());
    }

    #[test]
    fn tags_from_list_or_string() {
        let d = parse("---\ntags: [uni, '#coding']\nt2: a, b c\n---\n");
        assert_eq!(get_list(&d.fm, "tags"), vec!["uni", "coding"]);
        assert_eq!(get_list(&d.fm, "t2"), vec!["a", "b", "c"]);
    }

    #[test]
    fn excerpt_strips_markup() {
        let e = excerpt("## What happened\n- Went to [[Gym|the gym]] **today**\n", 100);
        assert_eq!(e, "Went to the gym today");
    }
}
