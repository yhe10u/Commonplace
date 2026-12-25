//! Folders inside a top-level vault folder (`Notes/`, or a collection's folder
//! like `Books/`). Notes and collections share these rules: a folder is a real
//! directory, links use titles (so moving a file never breaks one), and
//! deleting a folder moves its contents up a level instead of removing them.
use crate::{index, markdown, vault::Vault};
use anyhow::{Result, bail};

/// Clean a folder path typed by the user: each part made safe, no empty parts,
/// nothing that climbs out of the base folder, and no name the indexer skips.
pub fn clean(folder: &str) -> Result<String> {
    let parts: Vec<String> = folder
        .split('/')
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .map(|p| {
            if p == "." || p == ".." || p.starts_with('.') {
                bail!("A folder name can't start with a dot");
            }
            let s = markdown::safe_filename(p);
            if index::IGNORED_DIRS.contains(&s.as_str()) {
                bail!("“{s}” is a name Commonplace skips when it reads your vault. Pick another.");
            }
            Ok(s)
        })
        .collect::<Result<_>>()?;
    if parts.len() > 8 {
        bail!("Folders can go 8 levels deep");
    }
    Ok(parts.join("/"))
}

/// The folder a file lives in, relative to `base` ("" for the top level).
pub fn of(base: &str, path: &str) -> String {
    let rest = path.strip_prefix(&format!("{base}/")).unwrap_or(path);
    rest.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default()
}

/// Every folder under `base`, empty ones included, sorted.
pub fn list(v: &Vault, base: &str) -> Result<Vec<String>> {
    let root = v.inside(base)?;
    let mut out = vec![];
    if !root.exists() {
        return Ok(out);
    }
    for e in walkdir::WalkDir::new(&root).min_depth(1).into_iter().filter_entry(|e| {
        let n = e.file_name().to_string_lossy();
        !n.starts_with('.') && !index::IGNORED_DIRS.contains(&n.as_ref())
    }) {
        let Ok(e) = e else { continue };
        if e.file_type().is_dir() {
            if let Ok(rel) = e.path().strip_prefix(&root) {
                out.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    out.sort_by_key(|a| a.to_lowercase());
    Ok(out)
}

pub fn create(v: &Vault, base: &str, folder: &str) -> Result<String> {
    let f = clean(folder)?;
    if f.is_empty() {
        bail!("Give the folder a name");
    }
    let abs = v.inside(&format!("{base}/{f}"))?;
    if abs.exists() {
        bail!("There's already a folder named “{}”", f.rsplit('/').next().unwrap_or(&f));
    }
    std::fs::create_dir_all(abs)?;
    Ok(f)
}

/// Rename a folder in place (same parent). Links use titles, so nothing else
/// needs rewriting.
pub fn rename(v: &Vault, base: &str, folder: &str, name: &str) -> Result<String> {
    let from = clean(folder)?;
    let name = clean(name)?;
    if from.is_empty() || name.is_empty() || name.contains('/') {
        bail!("Give the folder a name, without slashes");
    }
    let to = match from.rsplit_once('/') {
        Some((parent, _)) => format!("{parent}/{name}"),
        None => name,
    };
    if to == from {
        return Ok(to);
    }
    if to.eq_ignore_ascii_case(&from) {
        // a change of case only: go through a temporary name (macOS ignores case)
        let tmp = format!("{from}.renaming");
        v.rename_dir(&format!("{base}/{from}"), &format!("{base}/{tmp}"))?;
        v.rename_dir(&format!("{base}/{tmp}"), &format!("{base}/{to}"))?;
    } else {
        v.rename_dir(&format!("{base}/{from}"), &format!("{base}/{to}"))?;
    }
    Ok(to)
}

/// Move a whole folder under another one ("" for the top level). Returns its new path.
pub fn move_folder(v: &Vault, base: &str, folder: &str, into: &str) -> Result<String> {
    let from = clean(folder)?;
    let into = clean(into)?;
    if from.is_empty() {
        bail!("No folder given");
    }
    if into == from || into.starts_with(&format!("{from}/")) {
        bail!("A folder can't go inside itself");
    }
    let leaf = from.rsplit('/').next().unwrap_or(&from).to_string();
    let to = if into.is_empty() { leaf.clone() } else { format!("{into}/{leaf}") };
    if to == from {
        return Ok(to);
    }
    if v.abs(&format!("{base}/{to}")).exists() {
        bail!("There's already a folder named “{leaf}” there");
    }
    if to.matches('/').count() >= 8 {
        bail!("Folders can go 8 levels deep");
    }
    v.rename_dir(&format!("{base}/{from}"), &format!("{base}/{to}"))?;
    Ok(to)
}

/// Delete a folder. Its files and sub-folders move up one level first, so
/// nothing is ever lost.
pub fn delete(v: &Vault, base: &str, folder: &str) -> Result<()> {
    let f = clean(folder)?;
    if f.is_empty() {
        bail!("No folder given");
    }
    let parent = f.rsplit_once('/').map(|(p, _)| p.to_string()).unwrap_or_default();
    let dir = v.inside(&format!("{base}/{f}"))?;
    // "moving its contents up" would pull the files of a linked folder into the vault
    if dir.symlink_metadata()?.is_symlink() {
        bail!("“{f}” is a link to a folder somewhere else. Remove the link in Finder instead.");
    }
    let entries: Vec<_> = std::fs::read_dir(&dir)?.flatten().collect();
    // hidden files are removed with the folder, which is not ours to do in a folder outside the vault
    if v.page(&format!("{base}/{f}")).is_err() {
        if let Some(hidden) = entries.iter().map(|e| e.file_name().to_string_lossy().to_string()).find(|n| n.starts_with('.') && n != ".DS_Store") {
            bail!("“{f}” is outside your vault and holds hidden files ({hidden}). Delete it in Finder instead.");
        }
    }
    // check for clashes before moving anything, so a refusal leaves the folder as it was
    for e in &entries {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        // something that can't be moved stops the delete before anything has moved
        v.inside(&format!("{base}/{f}/{name}"))?;
        let to = if parent.is_empty() { format!("{base}/{name}") } else { format!("{base}/{parent}/{name}") };
        if v.abs(&to).exists() {
            bail!("“{name}” is already in the folder above. Move or rename it first.");
        }
    }
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let from = format!("{base}/{f}/{name}");
        let to = if parent.is_empty() { format!("{base}/{name}") } else { format!("{base}/{parent}/{name}") };
        if e.path().is_dir() {
            v.rename_dir(&from, &to)?;
        } else {
            v.rename(&from, &to)?;
        }
    }
    // only hidden files (like .DS_Store) can be left
    std::fs::remove_dir_all(&dir)?;
    Ok(())
}

/// Move a file into a folder ("" for the top level). The title stays the same.
/// Returns the new path.
pub fn move_file(v: &Vault, base: &str, path: &str, folder: &str) -> Result<String> {
    let f = clean(folder)?;
    if !v.abs(path).exists() {
        bail!("This file no longer exists on disk");
    }
    if of(base, path) == f {
        return Ok(path.to_string());
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    let to = if f.is_empty() { format!("{base}/{name}") } else { format!("{base}/{f}/{name}") };
    if v.abs(&to).exists() {
        bail!("Something with that name is already in that folder");
    }
    v.rename(path, &to)?;
    Ok(to)
}
