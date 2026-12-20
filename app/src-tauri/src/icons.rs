//! Icon packs: folders of SVG/PNG icons the user imports. They are copied into
//! the vault (.commonplace/icons/<pack>/) so they travel with it, and handed to the
//! app as data URIs. Icons are shown with <img>, so an SVG's scripts never run.

use anyhow::{bail, Context, Result};
use base64::Engine;
use serde::Serialize;
use std::{collections::HashSet, fs, path::Path};

const EXTS: [&str; 6] = ["svg", "png", "jpg", "jpeg", "webp", "gif"];
const MAX_BYTES: u64 = 512 * 1024;
const MAX_ICONS: usize = 3000;

#[derive(Serialize, Clone)]
pub struct Icon { pub name: String, pub src: String }
#[derive(Serialize, Clone)]
pub struct Pack { pub name: String, pub icons: Vec<Icon> }

fn packs_dir(vault_root: &Path) -> std::path::PathBuf { vault_root.join(crate::vault::META).join("icons") }

/// "Heart Filled.svg" → "heart-filled"
fn icon_name(stem: &str) -> String {
    let s: String = stem.trim().to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '-' }).collect();
    s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-")
}

fn ext_of(p: &Path) -> Option<String> {
    let e = p.extension()?.to_str()?.to_lowercase();
    EXTS.contains(&e.as_str()).then_some(e)
}

fn mime(ext: &str) -> &'static str {
    match ext { "svg" => "image/svg+xml", "png" => "image/png", "webp" => "image/webp", "gif" => "image/gif", _ => "image/jpeg" }
}

/// Image files under `dir` (up to three folders deep), with the names they'll get.
fn collect(dir: &Path, depth: usize, out: &mut Vec<(String, std::path::PathBuf, String)>, seen: &mut HashSet<String>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        if out.len() >= MAX_ICONS { return; }
        if p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with('.')) { continue; }
        if p.is_dir() {
            if depth < 3 { collect(&p, depth + 1, out, seen); }
            continue;
        }
        let Some(ext) = ext_of(&p) else { continue };
        if fs::metadata(&p).map(|m| m.len() > MAX_BYTES).unwrap_or(true) { continue; }
        let name = icon_name(p.file_stem().and_then(|s| s.to_str()).unwrap_or(""));
        if name.is_empty() || !seen.insert(name.clone()) { continue; }
        out.push((name, p, ext));
    }
}

/// Copy the icons in `src` into the vault as a pack called `name`. Replaces a pack of the same name.
pub fn import(vault_root: &Path, src: &Path, name: &str) -> Result<Pack> {
    let slug = crate::markdown::slug(name);
    if slug.is_empty() { bail!("Give the icon pack a name"); }
    let mut files = vec![];
    collect(src, 0, &mut files, &mut HashSet::new());
    if files.is_empty() { bail!("No icons found there. Commonplace imports .svg, .png, .jpg, .webp and .gif files up to 512 KB."); }
    let dest = packs_dir(vault_root).join(&slug);
    if dest.exists() { fs::remove_dir_all(&dest)?; }
    fs::create_dir_all(&dest)?;
    for (n, p, ext) in &files {
        fs::copy(p, dest.join(format!("{n}.{ext}"))).with_context(|| format!("Couldn't copy {}", p.display()))?;
    }
    read_pack(&dest, &slug)
}

fn read_pack(dir: &Path, name: &str) -> Result<Pack> {
    let mut icons = vec![];
    let mut entries: Vec<_> = fs::read_dir(dir)?.flatten().map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        let Some(ext) = ext_of(&p) else { continue };
        let Ok(bytes) = fs::read(&p) else { continue };
        let src = format!("data:{};base64,{}", mime(&ext), base64::engine::general_purpose::STANDARD.encode(bytes));
        icons.push(Icon { name: p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string(), src });
    }
    Ok(Pack { name: name.to_string(), icons })
}

pub fn list(vault_root: &Path) -> Vec<Pack> {
    let Ok(rd) = fs::read_dir(packs_dir(vault_root)) else { return vec![] };
    let mut dirs: Vec<_> = rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    dirs.sort();
    dirs.iter().filter_map(|d| read_pack(d, d.file_name()?.to_str()?).ok()).filter(|p| !p.icons.is_empty()).collect()
}

pub fn remove(vault_root: &Path, name: &str) -> Result<()> {
    let slug = crate::markdown::slug(name);
    if slug.is_empty() { bail!("No such icon pack"); }
    let dir = packs_dir(vault_root).join(slug);
    if dir.exists() { fs::remove_dir_all(dir)?; }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_lists_and_removes_a_pack() {
        let vault = tempfile::tempdir().unwrap();
        let src = tempfile::tempdir().unwrap();
        fs::write(src.path().join("Heart Filled.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
        fs::create_dir(src.path().join("outline")).unwrap();
        fs::write(src.path().join("outline/book.png"), [137, 80, 78, 71]).unwrap();
        fs::write(src.path().join("outline/heart_filled.svg"), "<svg/>").unwrap(); // same name: skipped
        fs::write(src.path().join("readme.txt"), "not an icon").unwrap();
        fs::write(src.path().join("huge.png"), vec![0u8; (MAX_BYTES + 1) as usize]).unwrap();

        let p = import(vault.path(), src.path(), "My Icons").unwrap();
        assert_eq!(p.name, "my-icons");
        let names: Vec<_> = p.icons.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, ["book", "heart-filled"]);
        assert!(p.icons[1].src.starts_with("data:image/svg+xml;base64,"));
        assert_eq!(list(vault.path()).len(), 1);

        remove(vault.path(), "my-icons").unwrap();
        assert!(list(vault.path()).is_empty());
        assert!(import(vault.path(), tempfile::tempdir().unwrap().path(), "empty").is_err());
    }
}
