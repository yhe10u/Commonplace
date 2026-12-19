//! Zip backups of a vault: every file you'd want to keep, without the
//! rebuildable index and caches.

use crate::vault::Vault;
use anyhow::Result;
use serde::Serialize;
use std::{fs, io::Write, path::Path};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub path: String,
    pub files: usize,
    pub bytes: u64,
}

fn skip(rel: &str) -> bool {
    rel.starts_with(".commonplace/index.db")
        || rel.starts_with(".commonplace/cache/")
        || rel.ends_with(".DS_Store")
        || rel.ends_with(".commonplace-tmp")
        || rel.split('/').any(|c| crate::index::IGNORED_DIRS.contains(&c) || c == ".git")
}

/// Write `<dest>` (a .zip path) with the whole vault inside a top folder named after it.
pub fn backup(v: &Vault, dest: &Path) -> Result<BackupInfo> {
    let top = v.root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "Commonplace Vault".into());
    let file = fs::File::create(dest)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let (mut files, mut bytes) = (0usize, 0u64);
    for entry in walkdir::WalkDir::new(&v.root).into_iter().filter_entry(|e| {
        e.depth() == 0 || !matches!(e.file_name().to_string_lossy().as_ref(), "node_modules" | "target" | ".git")
    }) {
        let entry = entry?;
        if !entry.file_type().is_file() {
            continue;
        }
        let Some(rel) = crate::index::rel_path(&v.root, entry.path()) else { continue };
        if skip(&rel) || entry.path() == dest {
            continue;
        }
        let data = fs::read(entry.path())?;
        zip.start_file(format!("{top}/{rel}"), opts)?;
        zip.write_all(&data)?;
        files += 1;
        bytes += data.len() as u64;
    }
    zip.finish()?;
    Ok(BackupInfo { path: dest.to_string_lossy().to_string(), files, bytes })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_includes_files_not_index() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        crate::notes::create(&v, "Kept", "permanent", "hello", "").unwrap();
        let out = tempfile::tempdir().unwrap();
        let dest = out.path().join("b.zip");
        let info = backup(&v, &dest).unwrap();
        assert!(info.files >= 1);
        let names: Vec<String> = {
            let mut a = zip::ZipArchive::new(fs::File::open(&dest).unwrap()).unwrap();
            (0..a.len()).map(|i| a.by_index(i).unwrap().name().unwrap().to_string()).collect()
        };
        assert!(names.iter().any(|n| n.ends_with("Notes/Kept.md")));
        assert!(!names.iter().any(|n| n.contains("index.db")));
    }
}
