//! Logins: notes of kind "login" that hold a username, password, website and one-time-code secret.
//!
//! A login is an ordinary note whose body starts with a fenced `login` block of JSON, then free notes.
//! Logins are always locked, so the block is encrypted on disk like any locked note. This module builds
//! that body and imports logins from the CSV files that Chrome, 1Password and Bitwarden export.

use crate::{lock, notes};
use crate::vault::Vault;
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};

const FOLDER: &str = "Logins";

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
pub struct LoginFields {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    /// The one-time-code secret (base32), or a full otpauth:// link.
    #[serde(default)]
    pub totp: String,
}

/// The note body for a login: the fields in a fenced block, then the free-form notes.
pub fn compose(f: &LoginFields, notes: &str) -> String {
    let json = serde_json::to_string(f).unwrap_or_else(|_| "{}".into());
    format!("```login\n{json}\n```\n\n{notes}")
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub created: usize,
    pub skipped: usize,
}

/// One row, whatever the exporter called its columns.
#[derive(Debug, Default, PartialEq)]
struct Row {
    title: String,
    fields: LoginFields,
    notes: String,
}

/// Map a CSV file's header names to what they mean. Covers Chrome/Edge/Safari (name, url, username,
/// password, note), 1Password (Title, Url, Username, Password, Notes, OTPAuth) and Bitwarden
/// (name, login_uri, login_username, login_password, login_totp, notes).
fn parse_csv(text: &str) -> Result<Vec<Row>> {
    let mut rdr = csv::ReaderBuilder::new().flexible(true).trim(csv::Trim::All).from_reader(text.as_bytes());
    let headers: Vec<String> = rdr.headers()?.iter().map(|h| h.trim().trim_start_matches('\u{feff}').to_lowercase()).collect();
    let col = |names: &[&str]| headers.iter().position(|h| names.contains(&h.as_str()));
    let (title, url, user, pass, notes_c, totp) = (
        col(&["name", "title"]),
        col(&["url", "login_uri", "website", "web site", "login uri"]),
        col(&["username", "login_username", "login", "user name", "user"]),
        col(&["password", "login_password"]),
        col(&["note", "notes", "extra", "comment", "comments"]),
        col(&["otpauth", "totp", "login_totp", "one-time password", "otp"]),
    );
    if pass.is_none() && totp.is_none() {
        bail!("This doesn't look like a password export: no password column found");
    }
    let mut rows = vec![];
    for rec in rdr.records().flatten() {
        let get = |c: Option<usize>| c.and_then(|i| rec.get(i)).unwrap_or("").to_string();
        let r = Row {
            title: get(title),
            fields: LoginFields { url: get(url), username: get(user), password: get(pass), totp: get(totp) },
            notes: get(notes_c),
        };
        rows.push(r);
    }
    Ok(rows)
}

/// A readable title when the export has none: the site's name, else the username.
fn title_for(r: &Row) -> String {
    let t = r.title.trim();
    if !t.is_empty() {
        return t.to_string();
    }
    let host = r.fields.url.trim().trim_start_matches("https://").trim_start_matches("http://").trim_start_matches("www.").split(['/', '?', '#']).next().unwrap_or("").to_string();
    if !host.is_empty() { host } else if !r.fields.username.is_empty() { r.fields.username.clone() } else { "Login".into() }
}

/// Create a locked Login note. Needs the global lock set up and unlocked.
pub fn create(v: &Vault, title: &str, f: &LoginFields, notes_text: &str, hide_title: bool) -> Result<notes::Note> {
    if !lock::status(v).unlocked {
        bail!("Unlock locked notes first");
    }
    let n = notes::create_in(v, FOLDER, title, "login", &compose(f, notes_text), "")?;
    let path = lock::lock_note(v, &n.path, hide_title)?;
    notes::get(v, &path)
}

pub fn import_csv(v: &Vault, path: &str, hide_title: bool) -> Result<ImportResult> {
    if !lock::status(v).unlocked {
        bail!("Unlock locked notes first");
    }
    let text = std::fs::read_to_string(path).map_err(|e| anyhow!("Couldn't read that file: {e}"))?;
    let mut out = ImportResult::default();
    for r in parse_csv(&text)? {
        let f = &r.fields;
        if f.password.is_empty() && f.username.is_empty() && f.totp.is_empty() {
            out.skipped += 1;
            continue;
        }
        create(v, &title_for(&r), f, &r.notes, hide_title)?;
        out.created += 1;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::seal::Kdf;

    #[test]
    fn reads_chrome_1password_and_bitwarden_exports() {
        let chrome = "name,url,username,password,note\nGitHub,https://github.com/login,me@x.com,hunter2,work account\n";
        let r = parse_csv(chrome).unwrap();
        assert_eq!(r[0].title, "GitHub");
        assert_eq!(r[0].fields, LoginFields { url: "https://github.com/login".into(), username: "me@x.com".into(), password: "hunter2".into(), totp: "".into() });
        assert_eq!(r[0].notes, "work account");

        let onep = "Title,Url,Username,Password,OTPAuth,Notes,Type\nBank,https://bank.example,joe,s3cret,otpauth://totp/Bank?secret=JBSWY3DPEHPK3PXP,pin 1234,Login\n";
        let r = parse_csv(onep).unwrap();
        assert_eq!((r[0].fields.username.as_str(), r[0].fields.password.as_str()), ("joe", "s3cret"));
        assert!(r[0].fields.totp.contains("JBSWY3DPEHPK3PXP"));

        let bw = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Mail,,,0,https://mail.example,ann,pw!,JBSWY3DPEHPK3PXP\n";
        let r = parse_csv(bw).unwrap();
        assert_eq!((r[0].title.as_str(), r[0].fields.url.as_str(), r[0].fields.password.as_str(), r[0].fields.totp.as_str()), ("Mail", "https://mail.example", "pw!", "JBSWY3DPEHPK3PXP"));

        assert!(parse_csv("a,b\n1,2\n").is_err(), "not a password export");
    }

    #[test]
    fn titles_fall_back_to_the_site_then_the_username() {
        let mut r = Row { fields: LoginFields { url: "https://www.example.com/login?x=1".into(), ..Default::default() }, ..Default::default() };
        assert_eq!(title_for(&r), "example.com");
        r.fields.url.clear();
        r.fields.username = "ann".into();
        assert_eq!(title_for(&r), "ann");
    }

    #[test]
    fn imported_logins_are_locked_notes_with_no_plaintext_on_disk() {
        let _turn = crate::lock::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        lock::lock();
        assert!(import_csv(&v, "/nonexistent.csv", false).is_err(), "locked vault refuses");
        lock::setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        let csv_path = dir.path().join("export.csv");
        std::fs::write(&csv_path, "name,url,username,password,note\nGitHub,https://github.com,me,hunter2-pw,hello\n,,,,\nBlank pw,,,,x\nShop,https://shop.example,me@x.com,p@ss,\n").unwrap();
        let res = import_csv(&v, csv_path.to_str().unwrap(), false).unwrap();
        assert_eq!(res, ImportResult { created: 2, skipped: 2 });

        let list = notes::list(&v, Some("login"), None).unwrap();
        assert_eq!(list.len(), 2);
        assert!(list.iter().all(|n| n.locked && n.excerpt.is_empty()));
        for n in &list {
            let raw = v.read(&n.path).unwrap();
            assert!(!raw.contains("hunter2-pw") && !raw.contains("p@ss") && !raw.contains("me@x.com"), "plaintext on disk");
            assert!(n.path.starts_with("Notes/Logins/"));
        }
        // readable while unlocked, with the fields intact
        let gh = list.iter().find(|n| n.title == "GitHub").unwrap();
        let note = notes::get(&v, &gh.path).unwrap();
        assert!(note.readable && note.body.contains("hunter2-pw") && note.body.trim_end().ends_with("hello"));
        lock::lock();
        // not findable by their secrets
        let hits: i64 = v.db().query_row("SELECT count(*) FROM fts WHERE fts MATCH 'hunter2'", [], |r| r.get(0)).unwrap();
        assert_eq!(hits, 0);
    }

    #[test]
    fn logins_imported_together_with_hidden_titles_are_all_kept() {
        let _turn = crate::lock::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        lock::lock();
        lock::setup(&v, "a long enough passphrase", Kdf::FAST).unwrap();
        let csv_path = dir.path().join("export.csv");
        let rows: String = (0..5).map(|i| format!("Site {i},https://s{i}.example,me,secret-{i},\n")).collect();
        std::fs::write(&csv_path, format!("name,url,username,password,note\n{rows}")).unwrap();
        assert_eq!(import_csv(&v, csv_path.to_str().unwrap(), true).unwrap().created, 5);

        let list = notes::list(&v, Some("login"), None).unwrap();
        assert_eq!(list.len(), 5, "a login overwrote another");
        let bodies: String = list.iter().map(|n| notes::get(&v, &n.path).unwrap().body).collect();
        assert!((0..5).all(|i| bodies.contains(&format!("secret-{i}"))));
        lock::lock();
    }

    #[test]
    fn compose_puts_fields_in_a_fenced_block() {
        let body = compose(&LoginFields { username: "a\"b".into(), password: "p".into(), ..Default::default() }, "notes here");
        assert!(body.starts_with("```login\n{") && body.contains("\\\"") && body.ends_with("```\n\nnotes here"));
    }
}
