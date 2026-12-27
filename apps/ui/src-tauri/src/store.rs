//! The flat files: one append-only `data/YYYY-MM.jsonl` per month and a few
//! small JSON documents beside them. Nothing here knows about Tauri.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use serde::{de::IgnoredAny, Serialize};

pub type Result<T> = std::result::Result<T, String>;

pub fn fail<E: std::fmt::Display>(what: &str) -> impl FnOnce(E) -> String + '_ {
    move |e| format!("{what}: {e}")
}

/// Waits until a file is on its disk. Some Android document providers hand out a
/// pipe, which cannot be synced; closing it is what completes the save there.
pub fn settle(file: &File) -> io::Result<()> {
    match file.sync_all() {
        Err(e) if e.kind() == io::ErrorKind::InvalidInput => Ok(()),
        other => other,
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MonthFile {
    pub month: String,
    pub size: u64,
    pub modified_ms: u64,
}

/// One set of records. Practice mode uses a second folder, so trying things out
/// can never touch real weighments.
pub struct Store {
    root: PathBuf,
}

const DOCS: [&str; 3] = ["config", "exports_index", "archive_log"];

impl Store {
    pub fn open(app_data: &Path, space: &str) -> Result<Self> {
        if space != "live" && space != "practice" {
            return Err(format!("Unknown record space {space:?}"));
        }
        let root = app_data.join(space);
        fs::create_dir_all(root.join("data")).map_err(fail("Cannot create the data folder"))?;
        Ok(Self { root })
    }

    pub fn data_dir(&self) -> PathBuf {
        self.root.join("data")
    }

    pub fn month_path(&self, month: &str) -> Result<PathBuf> {
        if !is_month(month) {
            return Err(format!("{month:?} is not a month"));
        }
        Ok(self.data_dir().join(format!("{month}.jsonl")))
    }

    /// Oldest first.
    pub fn list_months(&self) -> Result<Vec<MonthFile>> {
        let mut months = Vec::new();
        for entry in fs::read_dir(self.data_dir()).map_err(fail("Cannot read the data folder"))? {
            let entry = entry.map_err(fail("Cannot read the data folder"))?;
            let name = entry.file_name();
            let Some(month) = name.to_str().and_then(|n| n.strip_suffix(".jsonl")) else {
                continue;
            };
            if !is_month(month) {
                continue;
            }
            let meta = entry.metadata().map_err(fail("Cannot read a data file"))?;
            months.push(MonthFile {
                month: month.to_owned(),
                size: meta.len(),
                modified_ms: modified_ms(&meta),
            });
        }
        months.sort_by(|a, b| a.month.cmp(&b.month));
        Ok(months)
    }

    /// The whole file as it is on disk, damage included. Missing means empty.
    pub fn read_month(&self, month: &str) -> Result<Vec<u8>> {
        match fs::read(self.month_path(month)?) {
            Ok(bytes) => Ok(bytes),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(format!("Cannot read {month}.jsonl: {e}")),
        }
    }

    /// Adds one line and waits until it is on the disk. If the file ends in a
    /// half-written line, the new one starts on a line of its own, so old damage
    /// never spreads to a new record.
    pub fn append_line(&self, month: &str, line: &str) -> Result<()> {
        if line.contains(['\n', '\r']) || serde_json::from_str::<IgnoredAny>(line).is_err() {
            return Err("Refused to store a record that is not one line of JSON".into());
        }
        let path = self.month_path(month)?;
        let write = || -> io::Result<()> {
            let mut f = OpenOptions::new().read(true).append(true).create(true).open(&path)?;
            let mut out = String::with_capacity(line.len() + 2);
            if f.metadata()?.len() > 0 {
                f.seek(SeekFrom::End(-1))?;
                let mut last = [0u8];
                f.read_exact(&mut last)?;
                if last[0] != b'\n' {
                    out.push('\n');
                }
            }
            out.push_str(line);
            out.push('\n');
            f.write_all(out.as_bytes())?;
            f.sync_data()
        };
        write().map_err(fail("Cannot save the record"))
    }

    fn doc_path(&self, name: &str) -> Result<PathBuf> {
        if !DOCS.contains(&name) {
            return Err(format!("Unknown document {name:?}"));
        }
        Ok(self.root.join(format!("{name}.json")))
    }

    /// Reads a document, falling back to the previous version if the current one
    /// is unreadable.
    pub fn read_doc(&self, name: &str) -> Result<Option<String>> {
        let path = self.doc_path(name)?;
        let current = fs::read_to_string(&path).ok();
        if let Some(text) = current.as_ref().filter(|t| is_json(t)) {
            return Ok(Some(text.clone()));
        }
        let previous = fs::read_to_string(path.with_extension("json.bak")).ok();
        Ok(previous.filter(|t| is_json(t)).or(current))
    }

    /// Replaces a document in one step and keeps the version before it.
    pub fn write_doc(&self, name: &str, text: &str) -> Result<()> {
        if !is_json(text) {
            return Err(format!("Refused to store {name}: not valid JSON"));
        }
        let path = self.doc_path(name)?;
        let write = || -> io::Result<()> {
            let tmp = path.with_extension("json.tmp");
            let mut f = File::create(&tmp)?;
            f.write_all(text.as_bytes())?;
            f.sync_all()?;
            drop(f);
            if fs::read_to_string(&path).is_ok_and(|t| is_json(&t)) {
                fs::copy(&path, path.with_extension("json.bak"))?;
            }
            fs::rename(&tmp, &path)
        };
        write().map_err(fail("Cannot save"))
    }

    /// Hands out the next label number for a station and stores it before
    /// returning, so a number is never given out twice. A crash can leave a gap.
    pub fn next_label_seq(&self, station: &str) -> Result<String> {
        if station.is_empty() || station.len() > 6 || !station.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err("The station ID must be 1 to 6 letters or digits".into());
        }
        let path = self.root.join("sequence.json");
        let mut counters: serde_json::Map<String, serde_json::Value> = fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        let stored = counters.get(station).and_then(|v| v.as_u64()).unwrap_or(0);
        // The counter file could be lost or restored from an old copy; the
        // records themselves have the last word.
        let next = stored.max(self.highest_used(station)?) + 1;
        counters.insert(station.to_owned(), next.into());
        let write = || -> io::Result<()> {
            let tmp = path.with_extension("json.tmp");
            let mut f = File::create(&tmp)?;
            f.write_all(serde_json::Value::Object(counters).to_string().as_bytes())?;
            f.sync_all()?;
            drop(f);
            fs::rename(&tmp, &path)
        };
        write().map_err(fail("Cannot store the label counter"))?;
        Ok(format!("{station}-{next:06}"))
    }

    /// Highest number this station used in its two newest month files. Works on
    /// raw bytes, so damaged lines do not get in the way.
    fn highest_used(&self, station: &str) -> Result<u64> {
        let needle = format!("\"label_seq\":\"{station}-").into_bytes();
        let mut highest = 0;
        for file in self.list_months()?.iter().rev().take(2) {
            let bytes = self.read_month(&file.month)?;
            let mut at = 0;
            while let Some(i) = find(&bytes[at..], &needle) {
                at += i + needle.len();
                let digits = bytes[at..].iter().take_while(|b| b.is_ascii_digit()).count();
                // A number cut short by damage has no closing quote and is not trusted.
                if bytes.get(at + digits) == Some(&b'"') {
                    if let Ok(n) = std::str::from_utf8(&bytes[at..at + digits]).unwrap_or("").parse::<u64>() {
                        highest = highest.max(n);
                    }
                }
            }
        }
        Ok(highest)
    }

    /// Replaces a whole month. Practice records only.
    pub fn write_practice_month(&self, month: &str, text: &str) -> Result<()> {
        if self.root.file_name().and_then(|n| n.to_str()) != Some("practice") {
            return Err("Sample records can only be written in practice mode".into());
        }
        fs::write(self.month_path(month)?, text).map_err(fail("Cannot write sample records"))
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    let first = needle[0];
    let mut at = 0;
    while let Some(i) = haystack[at..].iter().position(|&b| b == first) {
        at += i;
        if haystack[at..].starts_with(needle) {
            return Some(at);
        }
        at += 1;
    }
    None
}

fn is_json(text: &str) -> bool {
    serde_json::from_str::<IgnoredAny>(text).is_ok()
}

pub fn is_month(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7
        && b[4] == b'-'
        && b[..4].iter().chain(&b[5..]).all(u8::is_ascii_digit)
        && matches!(&s[5..], "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12")
}

pub fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(dir.path(), "live").unwrap();
        (dir, s)
    }

    #[test]
    fn appending_after_a_power_cut_starts_a_new_line() {
        let (_d, s) = store();
        s.append_line("2026-12", r#"{"label_seq":"S1-000001"}"#).unwrap();
        let mut f = OpenOptions::new().append(true).open(s.month_path("2026-12").unwrap()).unwrap();
        f.write_all(br#"{"label_seq":"S1-0000"#).unwrap();
        s.append_line("2026-12", r#"{"label_seq":"S1-000003"}"#).unwrap();
        let text = String::from_utf8(s.read_month("2026-12").unwrap()).unwrap();
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[2], r#"{"label_seq":"S1-000003"}"#);
    }

    #[test]
    fn refuses_anything_that_is_not_one_json_line() {
        let (_d, s) = store();
        assert!(s.append_line("2026-12", "{\"a\":1}\n{\"b\":2}").is_err());
        assert!(s.append_line("2026-12", "{\"a\":").is_err());
        assert!(s.append_line("../../x", "{}").is_err());
    }

    #[test]
    fn label_numbers_go_up_and_survive_a_lost_counter() {
        let (_d, s) = store();
        assert_eq!(s.next_label_seq("S1").unwrap(), "S1-000001");
        assert_eq!(s.next_label_seq("S1").unwrap(), "S1-000002");
        assert_eq!(s.next_label_seq("T2").unwrap(), "T2-000001");
        s.append_line("2026-11", r#"{"label_seq":"S1-000040"}"#).unwrap();
        fs::remove_file(s.root.join("sequence.json")).unwrap();
        assert_eq!(s.next_label_seq("S1").unwrap(), "S1-000041");
        fs::write(s.root.join("sequence.json"), "{\"S1\":4").unwrap();
        assert_eq!(s.next_label_seq("S1").unwrap(), "S1-000041");
        assert!(s.next_label_seq("a/b").is_err());
    }

    #[test]
    fn documents_fall_back_to_the_previous_version() {
        let (_d, s) = store();
        assert_eq!(s.read_doc("exports_index").unwrap(), None);
        s.write_doc("exports_index", "{\"v\":1}").unwrap();
        s.write_doc("exports_index", "{\"v\":2}").unwrap();
        assert_eq!(s.read_doc("exports_index").unwrap().unwrap(), "{\"v\":2}");
        fs::write(s.root.join("exports_index.json"), "{\"v\":").unwrap();
        assert_eq!(s.read_doc("exports_index").unwrap().unwrap(), "{\"v\":1}");
        // The damaged file must not replace the good earlier copy.
        s.write_doc("exports_index", "{\"v\":3}").unwrap();
        assert_eq!(fs::read_to_string(s.root.join("exports_index.json.bak")).unwrap(), "{\"v\":1}");
        assert!(s.read_doc("passwords").is_err());
    }

    #[test]
    fn lists_only_month_files() {
        let (_d, s) = store();
        for n in ["2026-12.jsonl", "2025-01.jsonl", "2026-13.jsonl", "notes.txt", "2026-12.jsonl.bak"] {
            fs::write(s.data_dir().join(n), "x").unwrap();
        }
        let months: Vec<_> = s.list_months().unwrap().into_iter().map(|m| m.month).collect();
        assert_eq!(months, ["2025-01", "2026-12"]);
    }

    #[test]
    fn sample_records_cannot_reach_real_data() {
        let (d, s) = store();
        assert!(s.write_practice_month("2026-12", "{}\n").is_err());
        assert!(Store::open(d.path(), "practice").unwrap().write_practice_month("2026-12", "{}\n").is_ok());
        assert!(Store::open(d.path(), "../x").is_err());
    }
}
