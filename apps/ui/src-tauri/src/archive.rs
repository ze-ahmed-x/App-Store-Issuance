//! Backing up old months and removing them. A month is deleted only when it is
//! wholly older than 12 months and a backup that was read back and checked
//! holds exactly the same bytes.

use std::{
    fs::{self, File},
    io::{self, BufReader, BufWriter, Read, Seek, Write},
    path::Path,
};

use serde::{de::IgnoredAny, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

use crate::store::{fail, is_month, settle, Result, Store};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveMonth {
    pub month: String,
    pub size: u64,
    pub modified_ms: u64,
    pub rows: u64,
    pub damaged_lines: u64,
    pub sha256: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BackedUpFile {
    pub month: String,
    pub sha256: String,
    pub size: u64,
    pub rows: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Receipt {
    pub id: String,
    pub created_at: String,
    pub kind: String,
    pub destination: String,
    pub files: Vec<BackedUpFile>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Removal {
    pub month: String,
    pub removed_at: String,
    pub backup_id: String,
    pub rows: u64,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Log {
    pub version: u32,
    pub backups: Vec<Receipt>,
    pub removed: Vec<Removal>,
}

impl Log {
    pub fn load(store: &Store) -> Result<Self> {
        match store.read_doc("archive_log")? {
            None => Ok(Self { version: 1, backups: vec![], removed: vec![] }),
            Some(text) => serde_json::from_str(&text).map_err(fail("The archive log is damaged")),
        }
    }
    fn save(&self, store: &Store) -> Result<()> {
        let text = serde_json::to_string(self).map_err(fail("Cannot write the archive log"))?;
        store.write_doc("archive_log", &text)
    }
}

#[derive(Deserialize)]
struct Probe {
    #[serde(rename = "type")]
    kind: Option<String>,
    label_seq: Option<IgnoredAny>,
}

fn inspect(store: &Store, month: &str) -> Result<(Vec<u8>, BackedUpFile, u64)> {
    let bytes = store.read_month(month)?;
    let (mut rows, mut damaged) = (0, 0);
    for line in bytes.split(|&b| b == b'\n') {
        let line = line.trim_ascii();
        if line.is_empty() {
            continue;
        }
        match serde_json::from_slice::<Probe>(line) {
            Ok(p) if p.label_seq.is_some() => {
                rows += u64::from(p.kind.is_none_or(|k| k == "weighment"));
            }
            _ => damaged += 1,
        }
    }
    let file = BackedUpFile {
        month: month.to_owned(),
        sha256: hex(&Sha256::digest(&bytes)),
        size: bytes.len() as u64,
        rows,
    };
    Ok((bytes, file, damaged))
}

pub fn list(store: &Store) -> Result<Vec<ArchiveMonth>> {
    store
        .list_months()?
        .into_iter()
        .map(|f| {
            let (_, info, damaged_lines) = inspect(store, &f.month)?;
            Ok(ArchiveMonth {
                month: f.month,
                size: info.size,
                modified_ms: f.modified_ms,
                rows: info.rows,
                damaged_lines,
                sha256: info.sha256,
            })
        })
        .collect()
}

/// Copies months into a new folder inside `parent`, reads each copy back and
/// compares it, then records the receipt.
pub fn backup_to_folder(store: &Store, months: &[String], parent: &Path, id: &str, created_at: &str) -> Result<Receipt> {
    let folder = parent.join(id);
    fs::create_dir(&folder).map_err(fail("Cannot create the backup folder"))?;
    let mut files = Vec::new();
    for month in checked(months)? {
        let (bytes, info, _) = inspect(store, month)?;
        let path = folder.join(format!("{month}.jsonl"));
        let mut out = File::create(&path).map_err(fail("Cannot write the backup"))?;
        out.write_all(&bytes).and_then(|()| out.sync_all()).map_err(fail("Cannot write the backup"))?;
        drop(out);
        let copy = File::open(&path).map_err(fail("Cannot read the backup back"))?;
        verify(&hash(copy).map_err(fail("Cannot read the backup back"))?, &info)?;
        files.push(info);
    }
    let receipt = Receipt {
        id: id.into(),
        created_at: created_at.into(),
        kind: "folder".into(),
        destination: folder.display().to_string(),
        files,
    };
    fs::write(folder.join("manifest.json"), manifest(&receipt)?).map_err(fail("Cannot write the backup"))?;
    if let Some(index) = store.read_doc("exports_index")? {
        fs::write(folder.join("exports_index.json"), index).map_err(fail("Cannot write the backup"))?;
    }
    remember(store, receipt)
}

/// Builds the ZIP in `scratch`, copies it to the destination, reads the
/// destination back and checks it, then records the receipt.
///
/// `open_out` and `open_in` open the destination, which on Android is a document
/// the person picked and not a path.
pub fn backup_to_zip(
    store: &Store,
    months: &[String],
    scratch: &Path,
    id: &str,
    created_at: &str,
    destination: &str,
    open_out: impl FnOnce() -> io::Result<File>,
    open_in: impl FnOnce() -> io::Result<File>,
) -> Result<Receipt> {
    fs::create_dir_all(scratch).map_err(fail("Cannot create a working folder"))?;
    let tmp = scratch.join(format!("{id}.zip"));
    let result: Result<Receipt> = (|| {
        let receipt = Receipt {
            id: id.into(),
            created_at: created_at.into(),
            kind: "zip".into(),
            destination: destination.into(),
            files: write_zip(store, months, &tmp, id, created_at, destination)?,
        };
        check_zip(File::open(&tmp).map_err(fail("Cannot read the ZIP back"))?, &receipt)?;
        let source = hash(File::open(&tmp).map_err(fail("Cannot read the ZIP back"))?).map_err(fail("Cannot read the ZIP back"))?;

        let mut from = File::open(&tmp).map_err(fail("Cannot read the ZIP back"))?;
        let mut to = open_out().map_err(fail("Cannot write to the chosen place"))?;
        io::copy(&mut from, &mut to)
            .and_then(|_| to.flush())
            .and_then(|()| settle(&to))
            .map_err(fail("Cannot write to the chosen place"))?;
        drop(to);
        let copied = hash(open_in().map_err(fail("Cannot read the backup back"))?).map_err(fail("Cannot read the backup back"))?;
        if copied != source {
            return Err("The backup did not match after it was written. Nothing was removed; try another drive.".into());
        }
        Ok(receipt)
    })();
    let _ = fs::remove_file(&tmp);
    remember(store, result?)
}

fn write_zip(store: &Store, months: &[String], path: &Path, id: &str, created_at: &str, destination: &str) -> Result<Vec<BackedUpFile>> {
    let mut zip = ZipWriter::new(BufWriter::new(File::create(path).map_err(fail("Cannot create the ZIP"))?));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut put = |name: String, bytes: &[u8]| -> Result<()> {
        zip.start_file(name, options).map_err(fail("Cannot write the ZIP"))?;
        zip.write_all(bytes).map_err(fail("Cannot write the ZIP"))
    };
    let mut files = Vec::new();
    for month in checked(months)? {
        let (bytes, info, _) = inspect(store, month)?;
        put(format!("data/{month}.jsonl"), &bytes)?;
        files.push(info);
    }
    let receipt = Receipt {
        id: id.into(),
        created_at: created_at.into(),
        kind: "zip".into(),
        destination: destination.into(),
        files,
    };
    put("manifest.json".into(), manifest(&receipt)?.as_bytes())?;
    if let Some(index) = store.read_doc("exports_index")? {
        put("exports_index.json".into(), index.as_bytes())?;
    }
    zip.finish()
        .map_err(fail("Cannot finish the ZIP"))?
        .into_inner()
        .map_err(fail("Cannot finish the ZIP"))?
        .sync_all()
        .map_err(fail("Cannot finish the ZIP"))?;
    Ok(receipt.files)
}

fn check_zip(file: impl Read + Seek, receipt: &Receipt) -> Result<()> {
    let mut zip = ZipArchive::new(BufReader::new(file)).map_err(fail("The ZIP cannot be opened"))?;
    for info in &receipt.files {
        let entry = zip.by_name(&format!("data/{}.jsonl", info.month)).map_err(fail("The ZIP is incomplete"))?;
        verify(&hash(entry).map_err(fail("The ZIP is damaged"))?, info)?;
    }
    Ok(())
}

/// Deletes months, checking age and backup again at the moment of deletion.
/// Either all of them qualify or none is touched.
pub fn remove(store: &Store, months: &[String], current_month: &str, removed_at: &str) -> Result<Log> {
    let mut log = Log::load(store)?;
    let mut removals = Vec::new();
    for month in checked(months)? {
        if months_between(month, current_month) < 13 {
            return Err(format!("{month} is not yet wholly older than 12 months"));
        }
        let (_, info, _) = inspect(store, month)?;
        let receipt = log
            .backups
            .iter()
            .rev()
            .find(|b| b.files.iter().any(|f| f.month == info.month && f.sha256 == info.sha256))
            .ok_or_else(|| format!("{month} has no backup that matches it. Back it up first."))?;
        removals.push(Removal {
            month: month.clone(),
            removed_at: removed_at.into(),
            backup_id: receipt.id.clone(),
            rows: info.rows,
        });
    }
    // The log goes first: a file that outlives its log entry is harmless, a file
    // that vanished without one is not.
    let paths: Vec<_> = removals.iter().map(|r| store.month_path(&r.month)).collect::<Result<_>>()?;
    log.removed.extend(removals);
    log.save(store)?;
    for path in paths {
        fs::remove_file(path).map_err(fail("Cannot remove the file"))?;
    }
    Ok(log)
}

fn remember(store: &Store, receipt: Receipt) -> Result<Receipt> {
    let mut log = Log::load(store)?;
    log.backups.push(receipt.clone());
    log.save(store)?;
    Ok(receipt)
}

fn checked(months: &[String]) -> Result<&[String]> {
    if months.is_empty() {
        return Err("Choose at least one month".into());
    }
    match months.iter().find(|m| !is_month(m)) {
        Some(m) => Err(format!("{m:?} is not a month")),
        None => Ok(months),
    }
}

fn manifest(receipt: &Receipt) -> Result<String> {
    serde_json::to_string_pretty(receipt).map_err(fail("Cannot write the manifest"))
}

fn verify(sha256: &str, info: &BackedUpFile) -> Result<()> {
    if sha256 == info.sha256 {
        return Ok(());
    }
    Err(format!("The copy of {} does not match the original. Try another drive.", info.month))
}

fn hash(mut from: impl Read) -> io::Result<String> {
    let mut hasher = Sha256::new();
    io::copy(&mut from, &mut hasher)?;
    Ok(hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn months_between(older: &str, newer: &str) -> i32 {
    let index = |m: &str| m[..4].parse::<i32>().unwrap_or(0) * 12 + m[5..].parse::<i32>().unwrap_or(0);
    index(newer) - index(older)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROW: &str = r#"{"type":"weighment","label_seq":"S1-000001"}"#;
    const REPRINT: &str = r#"{"type":"reprint","label_seq":"S1-000001","ok":true}"#;

    fn setup() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(dir.path(), "live").unwrap();
        for m in ["2025-10", "2025-11", "2025-12"] {
            s.append_line(m, ROW).unwrap();
            s.append_line(m, REPRINT).unwrap();
        }
        (dir, s)
    }

    fn zip_to(s: &Store, months: &[&str], out: &Path) -> Result<Receipt> {
        let months: Vec<String> = months.iter().map(|m| m.to_string()).collect();
        let scratch = out.parent().unwrap().join("scratch");
        backup_to_zip(s, &months, &scratch, "B1", "now", "usb", || File::create(out), || File::open(out))
    }

    #[test]
    fn counts_weighments_not_events_and_reports_damage() {
        let (_d, s) = setup();
        fs::write(s.month_path("2025-10").unwrap(), format!("{ROW}\n{REPRINT}\n{{\"label_se")).unwrap();
        let m = &list(&s).unwrap()[0];
        assert_eq!((m.rows, m.damaged_lines), (1, 1));
    }

    #[test]
    fn nothing_is_removed_without_a_backup() {
        let (_d, s) = setup();
        let e = remove(&s, &["2025-10".into()], "2026-12", "now").unwrap_err();
        assert!(e.contains("Back it up first"));
        assert!(s.month_path("2025-10").unwrap().exists());
    }

    #[test]
    fn a_checked_zip_allows_removal_of_old_months_only() {
        let (d, s) = setup();
        let r = zip_to(&s, &["2025-10", "2025-11", "2025-12"], &d.path().join("b.zip")).unwrap();
        assert_eq!(r.files.len(), 3);
        // December 2025 still has days inside the last 12 months, so all three stay.
        let all: Vec<String> = r.files.iter().map(|f| f.month.clone()).collect();
        assert!(remove(&s, &all, "2026-12", "now").is_err());
        assert_eq!(s.list_months().unwrap().len(), 3);
        let log = remove(&s, &all[..2], "2026-12", "now").unwrap();
        assert_eq!(log.removed.len(), 2);
        assert_eq!(s.list_months().unwrap().len(), 1);
        let mut zip = ZipArchive::new(File::open(d.path().join("b.zip")).unwrap()).unwrap();
        let mut text = String::new();
        zip.by_name("data/2025-10.jsonl").unwrap().read_to_string(&mut text).unwrap();
        assert_eq!(text, format!("{ROW}\n{REPRINT}\n"));
        assert!(zip.by_name("manifest.json").is_ok());
    }

    #[test]
    fn a_month_changed_after_its_backup_is_kept() {
        let (d, s) = setup();
        zip_to(&s, &["2025-10"], &d.path().join("b.zip")).unwrap();
        s.append_line("2025-10", REPRINT).unwrap();
        assert!(remove(&s, &["2025-10".into()], "2026-12", "now").is_err());
    }

    #[test]
    fn a_drive_that_corrupts_the_copy_gives_no_receipt() {
        let (d, s) = setup();
        let out = d.path().join("b.zip");
        let r = backup_to_zip(&s, &["2025-10".into()], d.path(), "B1", "now", "usb", || File::create(&out), || {
            let mut bytes = fs::read(&out)?;
            bytes[40] ^= 1;
            fs::write(&out, bytes)?;
            File::open(&out)
        });
        assert!(r.unwrap_err().contains("did not match"));
        assert!(Log::load(&s).unwrap().backups.is_empty());
    }

    #[test]
    fn folder_backup_is_checked_and_allows_removal() {
        let (d, s) = setup();
        let out = d.path().join("usb");
        fs::create_dir(&out).unwrap();
        backup_to_folder(&s, &["2025-11".into()], &out, "B2", "now").unwrap();
        assert!(out.join("B2/2025-11.jsonl").exists());
        assert!(remove(&s, &["2025-11".into()], "2026-12", "now").is_ok());
        // A second backup under the same name must not overwrite the first.
        assert!(backup_to_folder(&s, &["2025-12".into()], &out, "B2", "now").is_err());
    }
}
