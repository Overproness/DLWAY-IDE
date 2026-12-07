//! A project's records in its own folder: `<project>/.dlway/project.db` (docs/native-port/01). The Studio keeps
//! its working copy in the WebView's database; this file is what travels with the folder. No `tauri::` imports here.
//!
//! Rows are opaque to Rust: a store name, a canonical key, a value the frame encoded, and the frame's hash of it.
//! Every applied change bumps the file's generation, so the frame can tell which side is newer.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

const FORMAT: i64 = 1;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub exists: bool,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub generation: u64,
    /// Another running copy of the app holds this project: read it, do not write it.
    pub locked: bool,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Row {
    pub store: String,
    pub key: String,
    pub hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RowKey {
    pub store: String,
    pub key: String,
}

#[derive(Default)]
pub struct Records {
    /// Folders this process holds the lock of.
    held: Mutex<HashMap<PathBuf, ()>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn database_path(root: &Path) -> PathBuf {
    root.join(".dlway").join("project.db")
}

fn lock_path(root: &Path) -> PathBuf {
    root.join(".dlway").join("records.lock")
}

fn describe(error: impl std::fmt::Display) -> String {
    format!("The project's records could not be used: {error}")
}

fn process_alive(pid: u32) -> bool {
    let mut system = sysinfo::System::new();
    system.refresh_processes();
    system.process(sysinfo::Pid::from_u32(pid)).is_some()
}

fn connect(path: &Path) -> Result<Connection, String> {
    let connection = Connection::open(path).map_err(describe)?;
    // One plain file (no -wal beside it), so copying the folder copies everything.
    connection
        .execute_batch(
            "PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;
             CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS records (store TEXT NOT NULL, key TEXT NOT NULL, hash TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (store, key));",
        )
        .map_err(describe)?;
    Ok(connection)
}

fn meta(connection: &Connection, key: &str) -> Result<Option<String>, String> {
    connection.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| row.get(0)).optional().map_err(describe)
}

/// Opens an existing records file. A file that cannot be read is set aside, never overwritten.
fn open_existing(root: &Path) -> Result<Option<Connection>, String> {
    let path = database_path(root);
    if !path.is_file() {
        return Ok(None);
    }
    let checked = connect(&path).and_then(|connection| {
        let ok: String = connection.query_row("PRAGMA quick_check", [], |row| row.get(0)).map_err(describe)?;
        if ok != "ok" {
            return Err(describe(ok));
        }
        Ok(connection)
    });
    match checked {
        Ok(connection) => {
            let format = meta(&connection, "format")?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(FORMAT);
            if format > FORMAT {
                return Err("This project was saved by a newer DLWAY. Update the app to open its records.".into());
            }
            Ok(Some(connection))
        }
        Err(_) => {
            let aside = path.with_file_name(format!("project.db.broken-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or_default()));
            std::fs::rename(&path, aside).map_err(describe)?;
            Ok(None)
        }
    }
}

/// A look at a project's records that takes no lock and changes nothing: for the native clock, which reads a dataset's newest version
/// while no window has the project open (docs/native-port/19 T2). It sees the file as the last window left it, or as another process
/// has just written it (a write in progress is waited for a couple of seconds, then the look is given up).
pub struct Reader {
    connection: Connection,
}

impl Reader {
    /// None when the project has no records file, or it cannot be read (the native clock then has nothing to go on and does nothing).
    pub fn open(root: &Path) -> Option<Reader> {
        let path = database_path(root);
        if !path.is_file() {
            return None;
        }
        let connection = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
        connection.busy_timeout(std::time::Duration::from_secs(2)).ok()?;
        Some(Reader { connection })
    }

    /// The text of a row (its value as the frame encoded it) by store and key, as `JSON.stringify` wrote the key (`"id"`, or `["tree","path"]`).
    pub fn value(&self, store: &str, key: &str) -> Option<String> {
        self.connection.query_row("SELECT value FROM records WHERE store = ?1 AND key = ?2", params![store, key], |row| row.get(0)).optional().ok().flatten()
    }

    /// The id of the project the records belong to.
    pub fn project_id(&self) -> Option<String> {
        meta(&self.connection, "project_id").ok().flatten()
    }
}

impl Records {
    /// Takes the folder's lock unless another live process has it. Returns whether this process now holds it.
    fn hold(&self, root: &Path) -> Result<bool, String> {
        let mut held = lock(&self.held);
        if held.contains_key(root) {
            return Ok(true);
        }
        let file = lock_path(root);
        if let Ok(text) = std::fs::read_to_string(&file) {
            if let Ok(pid) = text.trim().parse::<u32>() {
                if pid != std::process::id() && process_alive(pid) {
                    return Ok(false);
                }
            }
        }
        std::fs::create_dir_all(root.join(".dlway")).map_err(describe)?;
        std::fs::write(&file, std::process::id().to_string()).map_err(describe)?;
        held.insert(root.to_path_buf(), ());
        Ok(true)
    }

    pub fn release(&self, root: &Path) {
        if lock(&self.held).remove(root).is_some() {
            let _ = std::fs::remove_file(lock_path(root));
        }
    }

    pub fn open(&self, root: &Path) -> Result<Opened, String> {
        let locked = !self.hold(root)?;
        let Some(connection) = open_existing(root)? else {
            return Ok(Opened { exists: false, project_id: None, project_name: None, generation: 0, locked });
        };
        Ok(Opened {
            exists: true,
            project_id: meta(&connection, "project_id")?,
            project_name: meta(&connection, "project_name")?,
            generation: meta(&connection, "generation")?.and_then(|v| v.parse().ok()).unwrap_or(0),
            locked,
        })
    }

    /// Every row's store, key and hash, without values.
    pub fn index(&self, root: &Path) -> Result<Vec<Row>, String> {
        let Some(connection) = open_existing(root)? else { return Ok(Vec::new()) };
        let mut statement = connection.prepare("SELECT store, key, hash FROM records ORDER BY store, key").map_err(describe)?;
        let rows = statement
            .query_map([], |row| Ok(Row { store: row.get(0)?, key: row.get(1)?, hash: row.get(2)?, value: None }))
            .map_err(describe)?
            .collect::<Result<_, _>>()
            .map_err(describe)?;
        Ok(rows)
    }

    /// A page of rows with their values, in (store, key) order, after the given one.
    pub fn read(&self, root: &Path, after: Option<RowKey>, limit: u32) -> Result<Vec<Row>, String> {
        let Some(connection) = open_existing(root)? else { return Ok(Vec::new()) };
        let (store, key) = after.map(|a| (a.store, a.key)).unwrap_or_default();
        let mut statement = connection
            .prepare("SELECT store, key, hash, value FROM records WHERE (store, key) > (?1, ?2) ORDER BY store, key LIMIT ?3")
            .map_err(describe)?;
        let rows = statement
            .query_map(params![store, key, limit.max(1)], |row| Ok(Row { store: row.get(0)?, key: row.get(1)?, hash: row.get(2)?, value: Some(row.get(3)?) }))
            .map_err(describe)?
            .collect::<Result<_, _>>()
            .map_err(describe)?;
        Ok(rows)
    }

    /// Writes changes in one transaction and returns the new generation. `base` is the generation the changes were
    /// made against: if the file has moved on since, nothing is written and the error starts with "conflict".
    pub fn apply(&self, root: &Path, project_id: &str, project_name: &str, base: u64, upserts: &[Row], deletes: &[RowKey]) -> Result<u64, String> {
        if !self.hold(root)? {
            return Err("locked|Another DLWAY window has this project open.".into());
        }
        std::fs::create_dir_all(root.join(".dlway")).map_err(describe)?;
        let mut connection = match open_existing(root)? {
            Some(connection) => connection,
            None => connect(&database_path(root))?,
        };
        let transaction = connection.transaction().map_err(describe)?;
        let current: u64 = meta(&transaction, "generation")?.and_then(|v| v.parse().ok()).unwrap_or(0);
        if current != base {
            return Err(format!("conflict|The project's records changed elsewhere (generation {current}, expected {base})."));
        }
        if let Some(owner) = meta(&transaction, "project_id")? {
            if owner != project_id {
                return Err("conflict|These records belong to another project.".into());
            }
        }
        for row in upserts {
            let value = row.value.as_deref().ok_or_else(|| describe("a row without a value"))?;
            transaction
                .execute("INSERT INTO records (store, key, hash, value) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (store, key) DO UPDATE SET hash = excluded.hash, value = excluded.value", params![row.store, row.key, row.hash, value])
                .map_err(describe)?;
        }
        for row in deletes {
            transaction.execute("DELETE FROM records WHERE store = ?1 AND key = ?2", params![row.store, row.key]).map_err(describe)?;
        }
        let next = current + 1;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default();
        for (key, value) in [("format", FORMAT.to_string()), ("project_id", project_id.to_string()), ("project_name", project_name.to_string()), ("generation", next.to_string()), ("updated_at", now.to_string())] {
            transaction.execute("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params![key, value]).map_err(describe)?;
        }
        transaction.commit().map_err(describe)?;
        Ok(next)
    }
}

impl Drop for Records {
    fn drop(&mut self) {
        for root in lock(&self.held).keys() {
            let _ = std::fs::remove_file(lock_path(root));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("dlway-records-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn row(store: &str, key: &str, value: &str) -> Row {
        Row { store: store.into(), key: key.into(), hash: format!("h-{value}"), value: Some(value.into()) }
    }

    #[test]
    fn changes_are_kept_and_counted() {
        let root = folder("apply");
        let records = Records::default();
        let empty = records.open(&root).unwrap();
        assert!(!empty.exists && empty.generation == 0 && !empty.locked);
        let first = records.apply(&root, "p1", "demo", 0, &[row("datasets", "\"a\"", "1"), row("versions", "\"v\"", "2")], &[]).unwrap();
        assert_eq!(first, 1);
        let second = records.apply(&root, "p1", "demo", 1, &[row("datasets", "\"a\"", "3")], &[RowKey { store: "versions".into(), key: "\"v\"".into() }]).unwrap();
        assert_eq!(second, 2);
        let opened = records.open(&root).unwrap();
        assert!(opened.exists);
        assert_eq!((opened.project_id.as_deref(), opened.project_name.as_deref(), opened.generation), (Some("p1"), Some("demo"), 2));
        assert_eq!(records.index(&root).unwrap(), vec![Row { value: None, ..row("datasets", "\"a\"", "3") }]);
        records.release(&root);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn rows_are_read_in_pages() {
        let root = folder("pages");
        let records = Records::default();
        let rows: Vec<Row> = (0..7).map(|i| row("kv", &format!("k{i}"), &i.to_string())).collect();
        records.apply(&root, "p", "n", 0, &rows, &[]).unwrap();
        let mut seen = Vec::new();
        let mut after = None;
        loop {
            let page = records.read(&root, after, 3).unwrap();
            let Some(last) = page.last() else { break };
            after = Some(RowKey { store: last.store.clone(), key: last.key.clone() });
            seen.extend(page.into_iter().map(|r| r.key));
        }
        assert_eq!(seen, (0..7).map(|i| format!("k{i}")).collect::<Vec<_>>());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_stale_generation_or_another_project_writes_nothing() {
        let root = folder("stale");
        let records = Records::default();
        records.apply(&root, "p", "n", 0, &[row("kv", "a", "1")], &[]).unwrap();
        assert!(records.apply(&root, "p", "n", 0, &[row("kv", "a", "2")], &[]).unwrap_err().starts_with("conflict|"));
        assert!(records.apply(&root, "other", "n", 1, &[row("kv", "b", "2")], &[]).unwrap_err().starts_with("conflict|"));
        assert_eq!(records.index(&root).unwrap().len(), 1);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_live_process_keeps_its_lock_and_a_dead_one_does_not() {
        let root = folder("lock");
        let records = Records::default();
        std::fs::create_dir_all(root.join(".dlway")).unwrap();
        // A process that is certainly running: this test's parent, or itself under another handle.
        let mut sleeper = std::process::Command::new(if cfg!(windows) { "cmd" } else { "sleep" })
            .args(if cfg!(windows) { vec!["/c", "ping -n 20 127.0.0.1 >nul"] } else { vec!["20"] })
            .spawn()
            .unwrap();
        std::fs::write(lock_path(&root), sleeper.id().to_string()).unwrap();
        assert!(records.open(&root).unwrap().locked);
        assert!(records.apply(&root, "p", "n", 0, &[], &[]).unwrap_err().starts_with("locked|"));
        sleeper.kill().unwrap();
        sleeper.wait().unwrap();
        assert!(!records.open(&root).unwrap().locked);
        records.release(&root);
        assert!(!lock_path(&root).exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_damaged_file_is_set_aside() {
        let root = folder("broken");
        let records = Records::default();
        std::fs::create_dir_all(root.join(".dlway")).unwrap();
        std::fs::write(database_path(&root), b"not a database at all, just text that is long enough to be read").unwrap();
        assert!(!records.open(&root).unwrap().exists);
        assert!(std::fs::read_dir(root.join(".dlway")).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("project.db.broken-")));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
