//! A simple to-do list for the Calendar, kept in `Tasks.md` at the vault root
//! as ordinary Markdown checkboxes, so it reads well anywhere:
//!
//! ```text
//! - [ ] Email the professor 📅 2026-12-21
//! - [x] Buy notebooks
//! ```
//! Lines that aren't tasks (a heading, notes) are kept as they are.
use crate::vault::Vault;
use anyhow::Result;
use serde::{Deserialize, Serialize};

pub const FILE: &str = "Tasks.md";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub text: String,
    #[serde(default)]
    pub done: bool,
    /// Due day, YYYY-MM-DD.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

fn parse_line(line: &str) -> Option<Task> {
    let t = line.trim_start();
    let rest = t.strip_prefix("- [ ] ").map(|r| (false, r)).or_else(|| t.strip_prefix("- [x] ").or_else(|| t.strip_prefix("- [X] ")).map(|r| (true, r)))?;
    let (done, mut text) = (rest.0, rest.1.trim().to_string());
    let mut date = None;
    if let Some(i) = text.rfind("📅") {
        let d = text[i + "📅".len()..].trim();
        if d.len() == 10 && chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok() {
            date = Some(d.to_string());
            text = text[..i].trim_end().to_string();
        }
    }
    Some(Task { text, done, date })
}

fn render_task(t: &Task) -> String {
    let text = t.text.replace(['\n', '\r'], " ");
    let date = t.date.as_deref().filter(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok());
    format!("- [{}] {}{}", if t.done { "x" } else { " " }, text.trim(), date.map(|d| format!(" 📅 {d}")).unwrap_or_default())
}

pub fn list(v: &Vault) -> Vec<Task> {
    v.read(FILE).map(|s| s.lines().filter_map(parse_line).collect()).unwrap_or_default()
}

/// Write the whole list. Text before the first task and after the last one stays.
pub fn save(v: &Vault, tasks: &[Task]) -> Result<Vec<Task>> {
    let src = v.read(FILE).unwrap_or_else(|| "# Tasks\n\n".into());
    let lines: Vec<&str> = src.lines().collect();
    let first = lines.iter().position(|l| parse_line(l).is_some());
    let last = lines.iter().rposition(|l| parse_line(l).is_some());
    let (head, tail) = match (first, last) {
        (Some(a), Some(b)) => (lines[..a].join("\n"), lines[b + 1..].join("\n")),
        _ => (src.trim_end().to_string(), String::new()),
    };
    let body: Vec<String> = tasks.iter().filter(|t| !t.text.trim().is_empty()).map(render_task).collect();
    let mut out = head.trim_end().to_string();
    if !out.is_empty() {
        out.push_str("\n\n");
    }
    out.push_str(&body.join("\n"));
    if !tail.trim().is_empty() {
        out.push_str("\n\n");
        out.push_str(tail.trim());
    }
    out.push('\n');
    v.write(FILE, &out)?;
    Ok(list(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tasks_round_trip_and_keep_other_text() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        assert!(list(&v).is_empty());
        v.write(FILE, "# Tasks\n\nSome notes up top.\n\n- [ ] Email prof 📅 2026-12-21\n- [x] Buy notebooks\n\nKeep this footer.\n").unwrap();
        let ts = list(&v);
        assert_eq!(ts, vec![
            Task { text: "Email prof".into(), done: false, date: Some("2026-12-21".into()) },
            Task { text: "Buy notebooks".into(), done: true, date: None },
        ]);
        let mut ts2 = ts.clone();
        ts2[0].done = true;
        ts2.push(Task { text: "New one".into(), done: false, date: Some("bad".into()) });
        ts2.push(Task { text: "   ".into(), ..Default::default() });
        let saved = save(&v, &ts2).unwrap();
        assert_eq!(saved.len(), 3);
        assert_eq!(saved[2].date, None, "invalid dates are dropped");
        let src = v.read(FILE).unwrap();
        assert!(src.starts_with("# Tasks\n\nSome notes up top."));
        assert!(src.contains("- [x] Email prof 📅 2026-12-21"));
        assert!(src.trim_end().ends_with("Keep this footer."));
    }
}
