//! Logs, crash reports and recovery of unsaved files (docs/native-port/15 item 6, docs/mvs/04-ide-core.md C-10).
//!
//! - Logs: `<DLWAY home>/logs/dlway-<date>.log`, one file a day, the last 14 kept. Rust's `tracing` events, the
//!   window's errors (`log_write`) and panics go there.
//! - Backups: the text of every modified, unsaved editor tab is kept in `<DLWAY home>/backups/` while it is
//!   unsaved, so a crash or a power cut loses nothing; the next start offers to restore it.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

const KEEP_DAYS: usize = 14;

pub fn logs_dir(home: &Path) -> PathBuf {
    home.join("logs")
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// A writer for `tracing` that appends to today's log file (the file changes at midnight).
pub struct DailyLog {
    dir: PathBuf,
    current: Mutex<Option<(String, File)>>,
}

impl DailyLog {
    pub fn new(home: &Path) -> Self {
        let dir = logs_dir(home);
        let _ = fs::create_dir_all(&dir);
        prune(&dir, KEEP_DAYS);
        DailyLog { dir, current: Mutex::new(None) }
    }

    pub fn append(&self, bytes: &[u8]) -> std::io::Result<()> {
        let day = today();
        let mut slot = self.current.lock().unwrap_or_else(|p| p.into_inner());
        if slot.as_ref().map(|(d, _)| d != &day).unwrap_or(true) {
            let file = OpenOptions::new().create(true).append(true).open(self.dir.join(format!("dlway-{day}.log")))?;
            *slot = Some((day, file));
        }
        if let Some((_, file)) = slot.as_mut() {
            file.write_all(bytes)?;
        }
        Ok(())
    }
}

/// `tracing_subscriber` asks for a writer per event; each is a handle to the same daily file.
pub struct DailyLogWriter<'a>(&'a DailyLog);

impl Write for DailyLogWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.append(buf)?;
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for DailyLog {
    type Writer = DailyLogWriter<'a>;
    fn make_writer(&'a self) -> Self::Writer {
        DailyLogWriter(self)
    }
}

/// Keeps the newest `keep` log files.
pub fn prune(dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut logs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("dlway-") && n.to_string_lossy().ends_with(".log")).unwrap_or(false)).collect();
    logs.sort();
    if logs.len() > keep {
        for old in &logs[..logs.len() - keep] {
            let _ = fs::remove_file(old);
        }
    }
}

/// The last `lines` lines of the newest log, for "Report Issue" (the person sees them before anything is sent).
pub fn tail(home: &Path, lines: usize) -> String {
    let dir = logs_dir(home);
    let Ok(entries) = fs::read_dir(&dir) else { return String::new() };
    let mut logs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.extension().map(|e| e == "log").unwrap_or(false)).collect();
    logs.sort();
    let Some(newest) = logs.last() else { return String::new() };
    let text = fs::read_to_string(newest).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

// ── Backups of unsaved files ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub path: String,
    pub content: String,
    pub saved_at: i64,
}

pub fn backups_dir(home: &Path) -> PathBuf {
    home.join("backups")
}

fn backup_file(home: &Path, path: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    // The same file however its path is written; letter case only counts where the file system says it does.
    let normal = path.replace('\\', "/");
    let normal = if cfg!(windows) { normal.to_lowercase() } else { normal };
    let digest = Sha256::digest(normal.as_bytes());
    let name: String = digest.iter().take(12).map(|b| format!("{b:02x}")).collect();
    backups_dir(home).join(format!("{name}.json"))
}

pub fn write_backup(home: &Path, path: &str, content: &str) -> Result<(), String> {
    let dir = backups_dir(home);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let backup = Backup { path: path.to_string(), content: content.to_string(), saved_at: chrono::Utc::now().timestamp_millis() };
    let target = backup_file(home, path);
    let temp = target.with_extension("tmp");
    fs::write(&temp, serde_json::to_vec(&backup).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(&temp, &target).map_err(|e| e.to_string())
}

pub fn remove_backup(home: &Path, path: &str) {
    let _ = fs::remove_file(backup_file(home, path));
}

pub fn list_backups(home: &Path) -> Vec<Backup> {
    let Ok(entries) = fs::read_dir(backups_dir(home)) else { return Vec::new() };
    let mut out: Vec<Backup> = entries
        .flatten()
        .filter(|e| e.path().extension().map(|x| x == "json").unwrap_or(false))
        .filter_map(|e| fs::read(e.path()).ok().and_then(|b| serde_json::from_slice::<Backup>(&b).ok()))
        .collect();
    out.sort_by_key(|b| b.saved_at);
    out
}

pub fn clear_backups(home: &Path) {
    let _ = fs::remove_dir_all(backups_dir(home));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dlway-diag-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn logs_go_to_a_daily_file_and_the_tail_is_readable() {
        let home = home();
        let log = DailyLog::new(&home);
        log.append(b"first line\nsecond line\n").unwrap();
        assert!(logs_dir(&home).join(format!("dlway-{}.log", today())).is_file());
        assert_eq!(tail(&home, 1), "second line");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn only_the_newest_logs_are_kept() {
        let home = home();
        let dir = logs_dir(&home);
        fs::create_dir_all(&dir).unwrap();
        for day in 1..=20 {
            fs::write(dir.join(format!("dlway-2026-11-{day:02}.log")), "x").unwrap();
        }
        prune(&dir, KEEP_DAYS);
        let left: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(left.len(), KEEP_DAYS);
        assert!(!dir.join("dlway-2026-11-01.log").exists());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn unsaved_text_is_kept_until_saved() {
        let home = home();
        write_backup(&home, "D:\\p\\a.py", "print(1)").unwrap();
        write_backup(&home, "D:/p/a.py", "print(2)").unwrap();
        write_backup(&home, "D:/p/b.py", "x = 1").unwrap();
        let all = list_backups(&home);
        assert_eq!(all.len(), 2, "the same file is one backup, however its path is written");
        assert!(all.iter().any(|b| b.content == "print(2)"));
        remove_backup(&home, "D:/p/a.py");
        assert_eq!(list_backups(&home).len(), 1);
        clear_backups(&home);
        assert!(list_backups(&home).is_empty());
        let _ = fs::remove_dir_all(home);
    }
}
