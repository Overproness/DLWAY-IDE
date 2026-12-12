//! The Studio's query engine: DuckDB running natively, behind the same interface the web's
//! DuckDB-WASM engine has (docs/mvs/decisions.md D-11). No `tauri::` imports here.
//!
//! The SQL it runs includes what a person types, what a pipeline file holds and what an AI proposes, and
//! the WebAssembly engine it replaces could not touch the disk. So the database is locked to a folder of
//! its own (`allowed_directories` + `enable_external_access = false`, enforced by DuckDB itself and not
//! reversible). Files are copied into that folder under the name the Studio registers them with, and
//! those names are rewritten to their full path in the SQL, as DuckDB refuses relative ones when locked.

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use arrow::ipc::writer::StreamWriter;
use duckdb::Connection;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A path as DuckDB is given it: forward slashes.
fn slashed(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// A single-quoted SQL literal.
fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

pub struct Engine {
    /// Where each run of the app keeps its engine folder.
    home: PathBuf,
    /// Where DuckDB keeps downloaded extensions; `None` leaves time zone support out.
    extensions: Option<PathBuf>,
    database: Mutex<Option<Arc<Database>>>,
    sessions: Mutex<HashMap<u64, Arc<Mutex<Connection>>>>,
    /// How to stop what a connection is running, without waiting for its lock.
    interrupts: Mutex<HashMap<u64, Arc<duckdb::InterruptHandle>>>,
    next: AtomicU64,
}

/// A column to profile: its name, and whether the page treats it as a number (by its Arrow type).
#[derive(Debug, Clone, serde::Deserialize)]
pub struct ProfileColumn {
    pub name: String,
    pub numeric: bool,
}

/// A DuckDB value as a number, as the page's `Number(value)` reads it; None for NULL and what is not a number.
fn number(value: &duckdb::types::Value) -> Option<f64> {
    use duckdb::types::Value as V;
    Some(match value {
        V::Boolean(b) => f64::from(u8::from(*b)),
        V::TinyInt(n) => *n as f64,
        V::SmallInt(n) => *n as f64,
        V::Int(n) => *n as f64,
        V::BigInt(n) => *n as f64,
        V::HugeInt(n) => *n as f64,
        V::UTinyInt(n) => *n as f64,
        V::USmallInt(n) => *n as f64,
        V::UInt(n) => *n as f64,
        V::UBigInt(n) => *n as f64,
        V::Float(f) => *f as f64,
        V::Double(f) => *f,
        V::Decimal(d) => d.to_string().parse().ok()?,
        V::Text(t) => t.trim().parse().ok()?,
        _ => return None,
    })
    .filter(|n| n.is_finite())
}

/// A number written into SQL as the page writes it (`${n}` in JavaScript): no exponent for the usual magnitudes.
fn js_number(n: f64) -> String {
    if n == 0.0 {
        return "0".to_string();
    }
    format!("{n}")
}

struct Database {
    root: Mutex<Connection>,
    files: PathBuf,
    /// Registered name -> file inside `files`.
    names: Mutex<HashMap<String, PathBuf>>,
    /// Repeatable samples need a single thread, which is a setting of the whole database.
    sampling: RwLock<()>,
    aliases: AtomicU64,
}

impl Engine {
    pub fn new(home: PathBuf, extensions: Option<PathBuf>) -> Self {
        Engine { home, extensions, database: Mutex::new(None), sessions: Mutex::new(HashMap::new()), interrupts: Mutex::new(HashMap::new()), next: AtomicU64::new(1) }
    }

    fn database(&self) -> Result<Arc<Database>, String> {
        let mut slot = lock(&self.database);
        if let Some(database) = slot.as_ref() {
            return Ok(database.clone());
        }
        let database = Arc::new(Database::open(&self.home, self.extensions.as_deref())?);
        *slot = Some(database.clone());
        Ok(database)
    }

    /// A new connection to the app's one database, like a DuckDB-WASM connection.
    pub fn open_session(&self) -> Result<u64, String> {
        let database = self.database()?;
        let connection = lock(&database.root).try_clone().map_err(|e| e.to_string())?;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        lock(&self.interrupts).insert(id, connection.interrupt_handle());
        lock(&self.sessions).insert(id, Arc::new(Mutex::new(connection)));
        Ok(id)
    }

    pub fn close_session(&self, id: u64) {
        lock(&self.interrupts).remove(&id);
        lock(&self.sessions).remove(&id);
    }

    /// Runs `sql` (one statement or several; the last one's result is returned) and gives the result as an
    /// Arrow IPC stream, the form DuckDB-WASM hands its results to JavaScript in.
    pub fn query(&self, id: u64, sql: &str) -> Result<Vec<u8>, String> {
        let database = self.database()?;
        let session = lock(&self.sessions).get(&id).cloned().ok_or("That connection to the data engine is closed.")?;
        let rewritten = database.rewrite(sql);
        let connection = lock(&session);
        let outcome = if sql.to_ascii_uppercase().contains("REPEATABLE") {
            let _alone = database.sampling.write().unwrap_or_else(|p| p.into_inner());
            connection.execute_batch("SET threads = 1").map_err(|e| e.to_string())?;
            let outcome = run(&connection, &rewritten);
            let _ = connection.execute_batch("RESET threads");
            outcome
        } else {
            let _shared = database.sampling.read().unwrap_or_else(|p| p.into_inner());
            run(&connection, &rewritten)
        };
        outcome.map_err(|error| database.hide_paths(&error, rewritten != sql))
    }

    /// Runs `work` on a session's connection in Rust, with the function that turns the Studio's registered file
    /// names into their paths: for work on the engine's data that is not one SQL statement, such as scoring rows
    /// with a model (domain/infer). Errors have the engine folder's paths hidden, as `query`'s do.
    pub fn with_session<R>(&self, id: u64, work: impl FnOnce(&Connection, &dyn Fn(&str) -> String) -> Result<R, String>) -> Result<R, String> {
        let database = self.database()?;
        let session = lock(&self.sessions).get(&id).cloned().ok_or("That connection to the data engine is closed.")?;
        let connection = lock(&session);
        let _shared = database.sampling.read().unwrap_or_else(|p| p.into_inner());
        let rewrite = |sql: &str| database.rewrite(sql);
        work(&connection, &rewrite).map_err(|error| database.hide_paths(&error, true))
    }

    /// The Data Hub's column profile in one call (docs/native-port/03 step 5): the same SQL as
    /// `lib/dataHub/engine/profile.ts` (one aggregate for every column, then a histogram or the top values per
    /// column), run here instead of one round trip per query. Returns raw numbers; the page builds its labels.
    pub fn profile(&self, id: u64, table_sql: &str, columns: &[ProfileColumn]) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let database = self.database()?;
        let session = lock(&self.sessions).get(&id).cloned().ok_or("That connection to the data engine is closed.")?;
        let _shared = database.sampling.read().unwrap_or_else(|p| p.into_inner());
        let connection = lock(&session);
        let table = database.rewrite(table_sql);
        let ident = |name: &str| format!("\"{}\"", name.replace('"', "\"\""));
        let fail = |e: duckdb::Error| database.hide_paths(&e.to_string(), true);
        if columns.is_empty() {
            return Ok(json!({ "total": 0, "columns": [] }));
        }
        let mut exprs = Vec::new();
        for (i, column) in columns.iter().enumerate() {
            let q = ident(&column.name);
            let mut expr = format!("count({q}) AS \"n{i}\", count(DISTINCT {q}) AS \"d{i}\"");
            if column.numeric {
                expr.push_str(&format!(", min({q}) AS \"lo{i}\", max({q}) AS \"hi{i}\", avg({q}) AS \"mean{i}\", stddev_pop({q}) AS \"std{i}\", quantile_cont({q}, 0.5) AS \"median{i}\", skewness({q}) AS \"skew{i}\", kurtosis({q}) AS \"kurt{i}\""));
            }
            exprs.push(expr);
        }
        let sql = format!("SELECT count(*) AS \"total\", {} FROM {table}", exprs.join(", "));
        let mut statement = connection.prepare(&sql).map_err(fail)?;
        let row: Vec<duckdb::types::Value> = statement
            .query_row([], |row| {
                let width = row.as_ref().column_count();
                (0..width).map(|i| row.get::<_, duckdb::types::Value>(i)).collect()
            })
            .map_err(fail)?;
        drop(statement);
        let total = number(&row[0]).unwrap_or(0.0);
        let mut offset = 1usize;
        let mut out = Vec::new();
        for column in columns {
            let non_null = number(&row[offset]).unwrap_or(0.0);
            let distinct = number(&row[offset + 1]).unwrap_or(0.0);
            let q = ident(&column.name);
            let mut entry = json!({ "nonNull": non_null, "distinct": distinct });
            if column.numeric {
                let stats: Vec<Option<f64>> = row[offset + 2..offset + 9].iter().map(number).collect();
                entry["stats"] = json!(stats);
                offset += 9;
                if non_null > 0.0 {
                    let lo = stats[0].unwrap_or(0.0);
                    let hi = stats[1].unwrap_or(0.0);
                    if lo != hi {
                        let width = (hi - lo) / 8.0;
                        let buckets_sql = format!(
                            "SELECT LEAST(7, CAST(FLOOR(({q} - {}) / {}) AS INTEGER)) AS bucket, count(*) AS n FROM {table} WHERE {q} IS NOT NULL GROUP BY bucket ORDER BY bucket",
                            js_number(lo),
                            js_number(width)
                        );
                        let mut buckets = [0f64; 8];
                        let mut statement = connection.prepare(&buckets_sql).map_err(fail)?;
                        let found = statement
                            .query_map([], |r| Ok((r.get::<_, duckdb::types::Value>(0)?, r.get::<_, duckdb::types::Value>(1)?)))
                            .map_err(fail)?;
                        for item in found {
                            let (bucket, n) = item.map_err(fail)?;
                            let index = number(&bucket).unwrap_or(0.0).clamp(0.0, 7.0) as usize;
                            buckets[index] += number(&n).unwrap_or(0.0);
                        }
                        entry["buckets"] = json!(buckets);
                    }
                }
            } else {
                offset += 2;
                if non_null > 0.0 {
                    // The web's query, with ties broken by the value: its own order among equal counts changes from run to run.
                    let top_sql = format!("SELECT CAST({q} AS VARCHAR) AS v, count(*) AS n FROM {table} WHERE {q} IS NOT NULL GROUP BY v ORDER BY n DESC, v LIMIT 6");
                    let mut statement = connection.prepare(&top_sql).map_err(fail)?;
                    let found = statement.query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, duckdb::types::Value>(1)?))).map_err(fail)?;
                    let mut top = Vec::new();
                    for item in found {
                        let (value, n) = item.map_err(fail)?;
                        top.push(json!([value.unwrap_or_default(), number(&n).unwrap_or(0.0)]));
                    }
                    entry["top"] = json!(top);
                }
            }
            out.push(entry);
        }
        Ok(json!({ "total": total, "columns": out }))
    }

    /// Stops the query running on a connection (docs/native-port/03 step 8). It fails with DuckDB's
    /// "Interrupted" error, and the connection stays usable.
    pub fn interrupt(&self, id: u64) {
        if let Some(session) = lock(&self.sessions).get(&id).cloned() {
            if let Ok(connection) = session.try_lock() {
                // Not running: nothing to stop.
                drop(connection);
                return;
            }
            if let Some(handle) = lock(&self.interrupts).get(&id) {
                handle.interrupt();
            }
        }
    }

    /// Reserves `name` and returns the file to write its content to.
    pub fn register(&self, name: &str) -> Result<PathBuf, String> {
        self.database()?.register(name)
    }

    /// Registers a copy of a file on disk under `name`. A copy, not a link: SQL that writes to a registered
    /// name must never reach the original.
    pub fn copy_in(&self, name: &str, source: &Path) -> Result<(), String> {
        let target = self.register(name)?;
        std::fs::copy(source, &target).map(|_| ()).map_err(|e| format!("Could not read {name}: {e}"))
    }

    pub fn drop_file(&self, name: &str) -> Result<(), String> {
        let database = self.database()?;
        let removed = lock(&database.names).remove(name);
        if let Some(path) = removed {
            let _ = std::fs::remove_file(path);
        }
        Ok(())
    }

    /// Where a registered file, or one the SQL wrote with `COPY ... TO`, is on disk. For a copy made by this process (`engine_store_file`): the bytes of a large result do not pass through the page.
    pub fn file_path(&self, name: &str) -> Result<PathBuf, String> {
        let database = self.database()?;
        let path = lock(&database.names).get(name).cloned();
        path.ok_or_else(|| format!("{name} is not a file of the data engine."))
    }

    /// Reads back a registered file, or one the SQL wrote with `COPY ... TO`.
    pub fn read_file(&self, name: &str) -> Result<Vec<u8>, String> {
        let database = self.database()?;
        let path = lock(&database.names).get(name).cloned().ok_or_else(|| format!("{name} is not a file of the data engine."))?;
        std::fs::read(path).map_err(|e| format!("Could not read {name}: {e}"))
    }
}

fn run(connection: &Connection, sql: &str) -> Result<Vec<u8>, String> {
    // The crate panics, rather than erring, on a few column types it cannot convert.
    catch_unwind(AssertUnwindSafe(|| {
        let mut statement = connection.prepare(sql).map_err(|e| e.to_string())?;
        let result = statement.query_arrow([]).map_err(|e| e.to_string())?;
        let schema = result.get_schema();
        let mut bytes = Vec::new();
        {
            let mut writer = StreamWriter::try_new(&mut bytes, &schema).map_err(|e| e.to_string())?;
            for batch in result {
                writer.write(&batch).map_err(|e| e.to_string())?;
            }
            writer.finish().map_err(|e| e.to_string())?;
        }
        Ok(bytes)
    }))
    .unwrap_or_else(|_| Err("The data engine could not return this result. Cast unusual column types to text and try again.".into()))
}

impl Database {
    fn open(home: &Path, extensions: Option<&Path>) -> Result<Database, String> {
        let describe = |e: std::io::Error| format!("The data engine could not make its folder: {e}");
        std::fs::create_dir_all(home).map_err(describe)?;
        remove_abandoned(home);
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
        let own = home.join(format!("{}-{stamp}", std::process::id()));
        let files = own.join("files");
        let spill = own.join("spill");
        std::fs::create_dir_all(&files).map_err(describe)?;
        std::fs::create_dir_all(&spill).map_err(describe)?;

        let connection = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let mut system = sysinfo::System::new();
        system.refresh_memory();
        // Half the machine: training and the editor need the rest. Larger work spills to `spill`.
        let memory = (system.total_memory() / 2 / 1_048_576).max(1024);
        connection
            .execute_batch(&format!("SET temp_directory = {}; SET memory_limit = '{memory}MiB';", literal(&slashed(&spill))))
            .map_err(|e| e.to_string())?;
        if let Some(folder) = extensions {
            load_time_zones(&connection, folder);
        }
        connection
            .execute_batch(&format!(
                "SET allowed_directories = [{}, {}]; SET enable_external_access = false;",
                literal(&slashed(&files)),
                literal(&slashed(&spill)),
            ))
            .map_err(|e| format!("The data engine could not be locked to its folder: {e}"))?;
        Ok(Database { root: Mutex::new(connection), files, names: Mutex::new(HashMap::new()), sampling: RwLock::new(()), aliases: AtomicU64::new(1) })
    }

    fn register(&self, name: &str) -> Result<PathBuf, String> {
        if name.is_empty() {
            return Err("A file needs a name.".into());
        }
        let mut names = lock(&self.names);
        let path = match names.get(name) {
            Some(path) => path.clone(),
            None => {
                let wanted = plain_relative(name).map(|relative| self.files.join(relative));
                // A name the file system cannot hold, or one differing only in case from another, gets an alias.
                let taken = |path: &Path| names.values().any(|p| slashed(p).eq_ignore_ascii_case(&slashed(path)));
                match wanted.filter(|path| !taken(path)) {
                    Some(path) => path,
                    None => self.files.join(format!("_{}{}", self.aliases.fetch_add(1, Ordering::Relaxed), extension_of(name))),
                }
            }
        };
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let _ = std::fs::remove_file(&path);
        names.insert(name.to_string(), path.clone());
        Ok(path)
    }

    /// Replaces registered names in the SQL with their full path, and sends a relative `COPY ... TO` target
    /// into the engine's folder (registered, so `read_file` finds it).
    fn rewrite(&self, sql: &str) -> String {
        let mut out = String::with_capacity(sql.len());
        let mut statement_start: Option<String> = None;
        let mut previous_word = String::new();
        let mut depth = 0usize;
        for token in tokens(sql) {
            match token {
                Token::Word(word) => {
                    let upper = word.to_ascii_uppercase();
                    statement_start.get_or_insert_with(|| upper.clone());
                    previous_word = upper;
                    out.push_str(word);
                }
                Token::Text { raw, value } => {
                    let copy_target = depth == 0 && previous_word == "TO" && statement_start.as_deref() == Some("COPY");
                    let registered = lock(&self.names).get(&value).cloned();
                    let path = match registered {
                        Some(path) => Some(path),
                        None if copy_target && is_relative(&value) => self.register(&value).ok(),
                        None => None,
                    };
                    match path {
                        Some(path) => out.push_str(&literal(&slashed(&path))),
                        None => out.push_str(raw),
                    }
                    previous_word.clear();
                }
                Token::Identifier { raw, value } => {
                    // `FROM "file.parquet"` reads the file of that name.
                    let registered = matches!(previous_word.as_str(), "FROM" | "JOIN").then(|| lock(&self.names).get(&value).cloned()).flatten();
                    match registered {
                        Some(path) => out.push_str(&literal(&slashed(&path))),
                        None => out.push_str(raw),
                    }
                    previous_word.clear();
                }
                Token::Symbol(symbol) => {
                    match symbol {
                        '(' => depth += 1,
                        ')' => depth = depth.saturating_sub(1),
                        ';' => {
                            statement_start = None;
                            depth = 0;
                        }
                        _ => {}
                    }
                    if !symbol.is_whitespace() {
                        previous_word.clear();
                    }
                    out.push(symbol);
                }
                Token::Comment(comment) => out.push_str(comment),
            }
        }
        out
    }

    /// Error messages name files as the Studio does, not by where the engine keeps them.
    fn hide_paths(&self, message: &str, rewritten: bool) -> String {
        // DuckDB quotes the failing SQL under "LINE n:", cut to length. After a rewrite that is not what the person
        // wrote, and the cut can leave part of an engine path that the replacements below no longer match.
        let mut message = match message.find("\nLINE ") {
            Some(at) if rewritten => message[..at].trim_end().to_string(),
            _ => message.to_string(),
        };
        for (name, path) in lock(&self.names).iter() {
            message = message.replace(&slashed(path), name);
        }
        message.replace(&format!("{}/", slashed(&self.files)), "")
    }
}

/// Loads DuckDB's time zone extension while the database may still do so. It is downloaded the first time
/// only; without a network the engine works, minus named time zones.
fn load_time_zones(connection: &Connection, folder: &Path) {
    if std::fs::create_dir_all(folder).is_err() {
        return;
    }
    if connection.execute_batch(&format!("SET extension_directory = {};", literal(&slashed(folder)))).is_err() {
        return;
    }
    if connection.execute_batch("LOAD icu;").is_err() && connection.execute_batch("INSTALL icu; LOAD icu;").is_err() {
        return;
    }
    // The WebAssembly engine works in UTC, whatever this computer's zone is.
    let _ = connection.execute_batch("SET GLOBAL TimeZone = 'UTC';");
}

/// Engine folders of app runs that have ended.
fn remove_abandoned(home: &Path) {
    let Ok(entries) = std::fs::read_dir(home) else { return };
    let mut system = sysinfo::System::new();
    system.refresh_processes();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(pid) = name.split('-').next().and_then(|p| p.parse::<u32>().ok()) else { continue };
        if pid != std::process::id() && system.process(sysinfo::Pid::from_u32(pid)).is_none() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

fn is_relative(name: &str) -> bool {
    !name.contains("://") && !name.starts_with('/') && !name.starts_with('\\') && !name.starts_with('~') && name.as_bytes().get(1) != Some(&b':')
}

/// `name` as a path inside the engine folder, if the file system can hold it as it is.
fn plain_relative(name: &str) -> Option<PathBuf> {
    let reserved = |part: &str| {
        let stem = part.split('.').next().unwrap_or_default().to_ascii_uppercase();
        matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit())
    };
    let mut path = PathBuf::new();
    for part in name.split('/') {
        let bad = part.is_empty()
            || part == "."
            || part == ".."
            || part.len() > 120
            || part.ends_with('.')
            || part.ends_with(' ')
            || part.chars().any(|c| c.is_control() || "\\:*?\"<>|".contains(c))
            || reserved(part);
        if bad {
            return None;
        }
        path.push(part);
    }
    Some(path)
}

/// `.parquet` and the like, which DuckDB reads the format from.
fn extension_of(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((_, ext)) if !ext.is_empty() && ext.len() <= 10 && ext.chars().all(|c| c.is_ascii_alphanumeric()) => format!(".{ext}"),
        _ => String::new(),
    }
}

enum Token<'a> {
    Word(&'a str),
    /// A string literal: as written, and what it means.
    Text { raw: &'a str, value: String },
    Identifier { raw: &'a str, value: String },
    Comment(&'a str),
    Symbol(char),
}

/// Just enough of SQL's lexical rules to tell strings, quoted names and comments from everything else.
fn tokens(sql: &str) -> Vec<Token<'_>> {
    let bytes = sql.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    // The index just past a quoted run starting at `start`, where a doubled quote is the quote itself.
    let quoted = |start: usize, quote: u8, backslash: bool| -> Option<usize> {
        let mut j = start + 1;
        while j < bytes.len() {
            if backslash && bytes[j] == b'\\' {
                j += 2;
                continue;
            }
            if bytes[j] == quote {
                if bytes.get(j + 1) == Some(&quote) {
                    j += 2;
                    continue;
                }
                return Some(j + 1);
            }
            j += 1;
        }
        None
    };
    while i < bytes.len() {
        let c = bytes[i];
        if c == b'-' && bytes.get(i + 1) == Some(&b'-') {
            let end = sql[i..].find('\n').map_or(sql.len(), |n| i + n);
            out.push(Token::Comment(&sql[i..end]));
            i = end;
        } else if c == b'/' && bytes.get(i + 1) == Some(&b'*') {
            let end = sql[i + 2..].find("*/").map_or(sql.len(), |n| i + 2 + n + 2);
            out.push(Token::Comment(&sql[i..end]));
            i = end;
        } else if c == b'\'' || c == b'"' {
            // E'...' also takes backslash escapes; the E is the word before.
            let escapes = c == b'\'' && matches!(out.last(), Some(Token::Word(w)) if w.eq_ignore_ascii_case("e"));
            match quoted(i, c, escapes) {
                Some(end) => {
                    let raw = &sql[i..end];
                    let inner = &raw[1..raw.len() - 1];
                    let value = inner.replace(if c == b'\'' { "''" } else { "\"\"" }, if c == b'\'' { "'" } else { "\"" });
                    out.push(if c == b'\'' { Token::Text { raw, value } } else { Token::Identifier { raw, value } });
                    i = end;
                }
                None => {
                    out.push(Token::Comment(&sql[i..]));
                    i = sql.len();
                }
            }
        } else if c == b'$' {
            // $$text$$ or $tag$text$tag$
            let tag_end = sql[i + 1..].find('$').map(|n| i + 1 + n);
            let tag = tag_end.filter(|&e| sql[i + 1..e].chars().all(|ch| ch.is_alphabetic() || ch == '_'));
            match tag {
                Some(e) => {
                    let marker = &sql[i..=e];
                    let end = sql[e + 1..].find(marker).map_or(sql.len(), |n| e + 1 + n + marker.len());
                    out.push(Token::Comment(&sql[i..end]));
                    i = end;
                }
                None => {
                    out.push(Token::Symbol('$'));
                    i += 1;
                }
            }
        } else {
            let ch = sql[i..].chars().next().unwrap_or(' ');
            if ch.is_alphanumeric() || ch == '_' {
                let end = sql[i..].find(|ch: char| !(ch.is_alphanumeric() || ch == '_')).map_or(sql.len(), |n| i + n);
                out.push(Token::Word(&sql[i..end]));
                i = end;
            } else {
                out.push(Token::Symbol(ch));
                i += ch.len_utf8();
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use arrow::array::{Array, Int64Array, StringArray};
    use arrow::ipc::reader::StreamReader;
    use arrow::record_batch::RecordBatch;

    struct Fixture {
        engine: Engine,
        folder: PathBuf,
        session: u64,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }

    fn fixture(tag: &str) -> Fixture {
        let folder = std::env::temp_dir().join(format!("dlway-engine-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let engine = Engine::new(folder.join("engine"), None);
        let session = engine.open_session().unwrap();
        Fixture { engine, folder, session }
    }

    impl Fixture {
        fn rows(&self, sql: &str) -> Result<Vec<RecordBatch>, String> {
            let bytes = self.engine.query(self.session, sql)?;
            Ok(StreamReader::try_new(std::io::Cursor::new(bytes), None).unwrap().map(Result::unwrap).collect())
        }
        fn first_int(&self, sql: &str) -> i64 {
            let batches = self.rows(sql).unwrap();
            batches[0].column(0).as_any().downcast_ref::<Int64Array>().expect("an integer column").value(0)
        }
        fn first_text(&self, sql: &str) -> String {
            let batches = self.rows(sql).unwrap();
            batches[0].column(0).as_any().downcast_ref::<StringArray>().expect("a text column").value(0).to_string()
        }
        fn source(&self, name: &str, content: &str) -> PathBuf {
            let path = self.folder.join(name);
            std::fs::write(&path, content).unwrap();
            path
        }
    }

    /// The statements the Model Builder's whole-table export sends (web `lib/portable/data/exportFromEngine.ts`, docs/mvs/decisions.md D-49), as `exportFromEngine` writes them for a table of
    /// four columns (captured from a run against DuckDB-WASM): the classes, the two columns the split is decided from, the check for text among the features, and the `COPY` that joins the rows to a
    /// one-column file of parts by position and writes zstd Parquet. They must do the same on the native engine, including the names it maps (`read_csv`'s file, the `COPY` target).
    #[test]
    fn whole_table_export_statements_run_natively() {
        let f = fixture("export");
        f.engine.query(f.session, "CREATE TABLE t AS SELECT (i * 1.5)::DOUBLE AS a, CAST(i % 5 AS VARCHAR) AS b, CASE WHEN i % 3 = 0 THEN 'x' ELSE 'y' END AS label, CASE WHEN i % 4 = 0 THEN 'val' ELSE 'train' END AS split FROM range(40) q(i)").unwrap();
        // the part of each row, one byte and a line break: 1 (validation) for every seventh row, 0 (train) for the others
        let parts: String = (0..40).map(|i| if i % 7 == 0 { "1\n" } else { "0\n" }).collect();
        f.engine.copy_in("export-parts.csv", &f.source("export-parts.csv", &parts)).unwrap();

        assert_eq!(f.first_int("SELECT count(*) FROM (SELECT DISTINCT COALESCE(CAST(\"label\" AS VARCHAR), 'null') FROM t LIMIT 1001) q"), 2);
        assert_eq!(f.first_int("SELECT count(*) FROM (DESCRIBE SELECT * FROM t) q"), 4);
        assert_eq!(f.first_int("SELECT count(*) FILTER (WHERE \"b\" IS NOT NULL AND trim(\"b\") <> '' AND NOT isfinite(COALESCE(TRY_CAST(\"b\" AS DOUBLE), 'NaN'::DOUBLE))) FROM t"), 0);
        let deciding = "SELECT CASE CAST(\"split\" AS VARCHAR) WHEN 'train' THEN 0 WHEN 'val' THEN 1 WHEN 'test' THEN 2 ELSE 3 END, CAST(COALESCE(list_position(['x', 'y'], COALESCE(CAST(\"label\" AS VARCHAR), 'null')), 0) - 1 AS INTEGER) FROM t";
        assert_eq!(f.first_int(&format!("SELECT CAST(sum(c0) AS BIGINT) FROM ({deciding}) q(c0, c1)")), 10, "ten rows are `val`");
        assert_eq!(f.first_int(&format!("SELECT CAST(sum(c1) AS BIGINT) FROM ({deciding}) q(c0, c1)")), 26, "26 of the 40 rows are class `y`, index 1");

        f.engine
            .query(
                f.session,
                "COPY (SELECT COALESCE(CASE WHEN isnan(CAST(\"a\" AS DOUBLE)) THEN 0.0 ELSE CAST(\"a\" AS DOUBLE) END, 0.0) AS \"a\", COALESCE(CASE WHEN isfinite(TRY_CAST(\"b\" AS DOUBLE)) THEN TRY_CAST(\"b\" AS DOUBLE) END, 0.0) AS \"b\", COALESCE(CAST(\"label\" AS VARCHAR), 'null') AS \"label\", CASE s.\"__dlway_split_code\" WHEN 0 THEN 'train' WHEN 1 THEN 'validation' WHEN 2 THEN 'test' ELSE 'excluded' END AS \"__split\" FROM t AS t POSITIONAL JOIN read_csv('export-parts.csv', header = false, auto_detect = false, columns = {'__dlway_split_code': 'TINYINT'}) AS s) TO 'export-data.parquet' (FORMAT PARQUET, COMPRESSION ZSTD)",
            )
            .unwrap();
        let written = f.engine.read_file("export-data.parquet").unwrap();
        assert!(written.starts_with(b"PAR1") && written.ends_with(b"PAR1"), "a Parquet file");
        assert_eq!(f.first_int("SELECT count(*) FROM read_parquet('export-data.parquet')"), 40);
        assert_eq!(f.first_int("SELECT count(*) FROM read_parquet('export-data.parquet') WHERE \"__split\" = 'validation'"), 6, "rows 0, 7, 14, 21, 28 and 35");
        assert_eq!(f.first_text("SELECT DISTINCT compression FROM parquet_metadata('export-data.parquet')"), "ZSTD");
        // row 3: a = 4.5, b = 3 (text read as a number), label x, part train; row 7: a validation row
        assert_eq!(f.first_int("SELECT count(*) FROM read_parquet('export-data.parquet') WHERE \"a\" = 4.5 AND \"b\" = 3.0 AND \"label\" = 'x' AND \"__split\" = 'train'"), 1);
        assert_eq!(f.first_text("SELECT CAST(typeof(\"a\") AS VARCHAR) || '/' || CAST(typeof(\"label\") AS VARCHAR) FROM read_parquet('export-data.parquet') LIMIT 1"), "DOUBLE/VARCHAR");
    }

    #[test]
    fn profiles_every_column_in_one_call_with_the_pages_sql() {
        let f = fixture("profile");
        f.engine.copy_in("p.csv", &f.source("p.csv", "x,city,empty\n1,Lahore,\n2,Karachi,\n3,Lahore,\n,Quetta,\n10,Lahore,\n")).unwrap();
        let columns = vec![
            ProfileColumn { name: "x".into(), numeric: true },
            ProfileColumn { name: "city".into(), numeric: false },
            ProfileColumn { name: "empty".into(), numeric: false },
        ];
        let profile = f.engine.profile(f.session, "read_csv_auto('p.csv')", &columns).unwrap();
        assert_eq!(profile["total"], 5.0);
        let x = &profile["columns"][0];
        assert_eq!((x["nonNull"].as_f64(), x["distinct"].as_f64()), (Some(4.0), Some(4.0)));
        assert_eq!(x["stats"][0], 1.0);
        assert_eq!(x["stats"][1], 10.0);
        assert_eq!(x["stats"][2], 4.0);
        // (10 - 1) / 8 = 1.125 per bucket: 1 and 2 in the first, 3 in the second, 10 in the last.
        assert_eq!(x["buckets"], serde_json::json!([2.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0]));
        let city = &profile["columns"][1];
        assert_eq!(city["top"][0], serde_json::json!(["Lahore", 3.0]));
        assert_eq!(profile["columns"][2]["nonNull"], 0.0);
        assert!(profile["columns"][2].get("top").is_none());
    }

    #[test]
    fn a_running_query_can_be_interrupted_and_the_connection_still_works() {
        let f = fixture("interrupt");
        let engine = std::sync::Arc::new(Engine::new(f.folder.join("engine-interrupt"), None));
        let session = engine.open_session().unwrap();
        let runner = engine.clone();
        let started = std::time::Instant::now();
        let handle = std::thread::spawn(move || runner.query(session, "SELECT count(*) FROM range(10000000000) a, range(1000) b WHERE a.range % 7 = b.range"));
        std::thread::sleep(std::time::Duration::from_millis(500));
        engine.interrupt(session);
        let result = handle.join().unwrap();
        assert!(result.is_err(), "the query was stopped");
        assert!(started.elapsed() < std::time::Duration::from_secs(20));
        assert!(engine.query(session, "SELECT 1").is_ok());
    }

    #[test]
    fn a_registered_file_is_queried_by_its_name() {
        let f = fixture("read");
        f.engine.copy_in("sales.csv", &f.source("original.csv", "city,amount\nLahore,5\nKarachi,7\n")).unwrap();
        assert_eq!(f.first_int("SELECT CAST(sum(amount) AS BIGINT) FROM read_csv_auto('sales.csv')"), 12);
        assert_eq!(f.first_int("SELECT count(*) FROM 'sales.csv'"), 2);
        assert_eq!(f.first_int("SELECT count(*) FROM \"sales.csv\""), 2);
        // A second connection sees the same files, as in DuckDB-WASM.
        let other = f.engine.open_session().unwrap();
        assert!(f.engine.query(other, "SELECT * FROM read_csv_auto('sales.csv')").is_ok());
    }

    #[test]
    fn names_are_only_replaced_where_they_name_a_file() {
        let f = fixture("literal");
        f.engine.copy_in("a.csv", &f.source("o.csv", "x\n1\n")).unwrap();
        assert_eq!(f.first_text("SELECT 'not a.csv' -- 'a.csv'\n"), "not a.csv");
        assert_eq!(f.first_text("SELECT \"a.csv\" FROM (SELECT 'column' AS \"a.csv\") t"), "column");
        assert_eq!(f.first_text("/* 'a.csv' */ SELECT $$'a.csv'$$"), "'a.csv'");
        assert_eq!(f.first_text("SELECT 'it''s'"), "it's");
    }

    #[test]
    fn names_the_file_system_cannot_hold_still_work() {
        let f = fixture("alias");
        let source = f.source("o.csv", "x\n1\n2\n");
        for name in ["hf:org/repo?.csv", "A.csv", "a.CSV", "year=2025/part.csv", "it's.csv"] {
            f.engine.copy_in(name, &source).unwrap();
            let quoted = literal(name);
            assert_eq!(f.first_int(&format!("SELECT count(*) FROM read_csv_auto({quoted})")), 2, "{name}");
            assert_eq!(f.engine.read_file(name).unwrap(), b"x\n1\n2\n", "{name}");
        }
    }

    #[test]
    fn copy_to_a_relative_name_stays_inside_and_can_be_read_back() {
        let f = fixture("copy");
        f.rows("COPY (SELECT 7 AS v) TO 'out.parquet' (FORMAT PARQUET, COMPRESSION ZSTD)").unwrap();
        let bytes = f.engine.read_file("out.parquet").unwrap();
        assert_eq!(&bytes[..4], b"PAR1");
        assert_eq!(f.first_int("SELECT CAST(v AS BIGINT) FROM read_parquet('out.parquet')"), 7);
        // A LIKE ... TO inside the copied query is not a target.
        f.rows("COPY (SELECT 'abc' SIMILAR TO 'abc' AS m) TO 'm.csv'").unwrap();
        assert!(String::from_utf8(f.engine.read_file("m.csv").unwrap()).unwrap().contains("true"));
        f.engine.drop_file("out.parquet").unwrap();
        assert!(f.engine.read_file("out.parquet").is_err());
    }

    /// A result the SQL wrote is copied into the store by Rust, hashed on the way, and is the same bytes the page would have been sent.
    #[test]
    fn a_file_the_sql_wrote_is_copied_out_by_its_path_with_the_hash_of_its_bytes() {
        let f = fixture("store");
        f.rows("COPY (SELECT range AS n FROM range(1000)) TO 'big.parquet' (FORMAT PARQUET, COMPRESSION ZSTD)").unwrap();
        let path = f.engine.file_path("big.parquet").unwrap();
        let target = f.folder.join("stored.bin");
        let (hash, size) = crate::domain::studio::fsx::copy_hashed_paths(&path, &target).unwrap();
        let bytes = f.engine.read_file("big.parquet").unwrap();
        assert_eq!(size as usize, bytes.len());
        assert_eq!(std::fs::read(&target).unwrap(), bytes);
        let again = f.folder.join("again.bin");
        std::fs::write(&again, &bytes).unwrap();
        assert_eq!(crate::domain::studio::fsx::hash_file(&again).unwrap().0, hash);
        assert!(f.engine.file_path("nope.parquet").is_err());
    }

    #[test]
    fn nothing_outside_the_engine_folder_can_be_read_or_written() {
        let f = fixture("sandbox");
        let secret = slashed(&f.source("secret.txt", "password"));
        let target = slashed(&f.folder.join("written.csv"));
        for sql in [
            format!("SELECT * FROM read_text({})", literal(&secret)),
            format!("SELECT * FROM {}", literal(&secret)),
            "SELECT * FROM read_text('../../secret.txt')".to_string(),
            format!("COPY (SELECT 1) TO {}", literal(&target)),
            format!("ATTACH {}", literal(&slashed(&f.folder.join("x.db")))),
            "SET enable_external_access = true".to_string(),
            format!("SET allowed_directories = [{}]", literal(&slashed(&f.folder))),
            "INSTALL httpfs".to_string(),
        ] {
            assert!(f.rows(&sql).is_err(), "should be refused: {sql}");
        }
        // A relative target, however it is spelled, is a file of the engine and not a path on this computer.
        f.rows("COPY (SELECT 1) TO '../../written.csv'").unwrap();
        assert!(f.engine.read_file("../../written.csv").is_ok());
        assert!(!f.folder.join("written.csv").exists());
        assert!(!f.folder.parent().unwrap().join("written.csv").exists());
    }

    #[test]
    fn writing_to_a_registered_name_leaves_the_original_alone() {
        let f = fixture("original");
        let source = f.source("mine.csv", "x\n1\n");
        f.engine.copy_in("mine.csv", &source).unwrap();
        f.rows("COPY (SELECT 99 AS x) TO 'mine.csv'").unwrap();
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "x\n1\n");
    }

    #[test]
    fn several_statements_run_and_the_last_result_is_returned() {
        let f = fixture("multi");
        assert_eq!(f.first_int("CREATE TEMP TABLE t AS SELECT 41::BIGINT AS v; UPDATE t SET v = v + 1; SELECT v FROM t"), 42);
        let empty = f.engine.query(f.session, "SELECT 1 AS a, 'x' AS b WHERE false").unwrap();
        let reader = StreamReader::try_new(std::io::Cursor::new(empty), None).unwrap();
        assert_eq!(reader.schema().fields().len(), 2, "an empty result keeps its columns");
    }

    #[test]
    fn a_repeatable_sample_repeats() {
        let f = fixture("sample");
        let sql = "SELECT string_agg(CAST(range AS VARCHAR), ',') FROM (SELECT * FROM range(500000) USING SAMPLE reservoir(20 ROWS) REPEATABLE (42))";
        let first = f.first_text(sql);
        for _ in 0..3 {
            assert_eq!(f.first_text(sql), first);
        }
        assert!(f.first_int("SELECT CAST(current_setting('threads') AS BIGINT)") >= 1);
    }

    #[test]
    fn errors_name_the_file_as_the_studio_does() {
        let f = fixture("errors");
        f.engine.copy_in("t.csv", &f.source("o.csv", "x\n1\n")).unwrap();
        let error = f.rows("SELECT missing FROM read_csv_auto('t.csv')").unwrap_err();
        assert!(error.contains("missing"), "{error}");
        assert!(!error.contains("dlway-engine-test") && !error.contains("LINE "), "{error}");
        // SQL that was not rewritten keeps DuckDB's pointer to the failing line.
        let plain = f.rows("SELECT missing FROM range(1)").unwrap_err();
        assert!(plain.contains("LINE 1"), "{plain}");
        let closed = f.engine.open_session().unwrap();
        f.engine.close_session(closed);
        assert!(f.engine.query(closed, "SELECT 1").is_err());
    }

    /// A cell as `scripts/parity/prep-sql.mjs` writes it: null, or text (numbers compared as numbers).
    fn cell(value: duckdb::types::ValueRef<'_>) -> Option<String> {
        use duckdb::types::ValueRef as V;
        Some(match value {
            V::Null => return None,
            V::Boolean(b) => b.to_string(),
            V::TinyInt(n) => n.to_string(),
            V::SmallInt(n) => n.to_string(),
            V::Int(n) => n.to_string(),
            V::BigInt(n) => n.to_string(),
            V::HugeInt(n) => n.to_string(),
            V::UTinyInt(n) => n.to_string(),
            V::USmallInt(n) => n.to_string(),
            V::UInt(n) => n.to_string(),
            V::UBigInt(n) => n.to_string(),
            V::Float(n) => n.to_string(),
            V::Double(n) => n.to_string(),
            V::Decimal(n) => n.to_string(),
            V::Text(bytes) => String::from_utf8_lossy(bytes).to_string(),
            // A date or a time as the page's table holds it (the harness prints it so): milliseconds since 1970.
            V::Date32(days) => (i64::from(days) * 86_400_000).to_string(),
            V::Timestamp(unit, value) => {
                use duckdb::types::TimeUnit as U;
                match unit {
                    U::Second => value * 1_000,
                    U::Millisecond => value,
                    U::Microsecond => value / 1_000,
                    U::Nanosecond => value / 1_000_000,
                }
                .to_string()
            }
            other => format!("{other:?}"),
        })
    }

    fn same_cell(a: &Option<String>, b: &Option<String>) -> bool {
        match (a, b) {
            (None, None) => true,
            (Some(a), Some(b)) => match (a.trim().parse::<f64>(), b.trim().parse::<f64>()) {
                (Ok(x), Ok(y)) if !a.trim().is_empty() && !b.trim().is_empty() => (x - y).abs() <= 1e-9 * 1f64.max(x.abs()).max(y.abs()),
                _ => a == b,
            },
            _ => false,
        }
    }

    /// docs/native-port/04 step 2: every PrepFlow / Transform case of `scripts/parity/prep-sql.mjs` (the step's folded
    /// SQL, with what DuckDB-WASM and the JavaScript step gave on the same table) gives the same rows on the native
    /// engine. Regenerate the file with that script after a change to the Transform folder.
    #[test]
    fn prep_steps_fold_to_the_same_rows_natively() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../../tests/fixtures/prep_sql_cases.json")).unwrap();
        let f = fixture("prep-sql");
        let csv = f.source("fixture.csv", cases["fixtureCsv"].as_str().unwrap());
        f.engine.copy_in("fixture.csv", &csv).unwrap();
        // The other tables a case can name with `fixture` (scripts/parity/prep-sql-cases.mjs), each a file of its own.
        if let Some(tables) = cases["fixtures"].as_object() {
            for (key, content) in tables {
                let name = format!("fixture-{key}.csv");
                f.engine.copy_in(&name, &f.source(&name, content.as_str().unwrap())).unwrap();
            }
        }
        let mut failures = Vec::new();
        let list = cases["cases"].as_array().unwrap();
        assert!(list.len() >= 30, "the case file has {} cases", list.len());
        for case in list {
            let name = case["name"].as_str().unwrap();
            let file = case["fixture"].as_str().map_or("fixture.csv".to_string(), |key| format!("fixture-{key}.csv"));
            let sql = case["sql"].as_str().unwrap().replace("{fixture}", &file);
            let outcome = f.engine.with_session(f.session, |connection, rewrite| {
                let mut statement = connection.prepare(&rewrite(&sql)).map_err(|e| e.to_string())?;
                let mut rows = statement.query([]).map_err(|e| e.to_string())?;
                let mut out: Vec<Vec<Option<String>>> = Vec::new();
                let mut columns: Vec<String> = Vec::new();
                while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                    let stmt = row.as_ref();
                    if columns.is_empty() {
                        columns = (0..stmt.column_count()).map(|i| stmt.column_name(i).map(|n| n.to_string()).unwrap_or_default()).collect();
                    }
                    out.push((0..stmt.column_count()).map(|i| cell(row.get_ref_unwrap(i))).collect());
                }
                if columns.is_empty() {
                    columns = statement.column_names();
                }
                Ok((columns, out))
            });
            let (columns, mut rows) = match outcome {
                Ok(result) => result,
                Err(error) => {
                    failures.push(format!("{name}: {error}"));
                    continue;
                }
            };
            let wasm = &case["wasm"];
            let want_columns: Vec<String> = wasm["columns"].as_array().unwrap().iter().map(|c| c.as_str().unwrap().to_string()).collect();
            let mut want: Vec<Vec<Option<String>>> = wasm["rows"].as_array().unwrap().iter().map(|r| r.as_array().unwrap().iter().map(|c| c.as_str().map(str::to_string)).collect()).collect();
            if columns != want_columns {
                failures.push(format!("{name}: columns {columns:?}, DuckDB-WASM {want_columns:?}"));
                continue;
            }
            if rows.len() != want.len() {
                failures.push(format!("{name}: {} rows, DuckDB-WASM {}", rows.len(), want.len()));
                continue;
            }
            if !case["ordered"].as_bool().unwrap_or(true) {
                let key = |r: &Vec<Option<String>>| format!("{r:?}");
                rows.sort_by_key(key);
                want.sort_by_key(key);
            }
            'rows: for (i, (got, expected)) in rows.iter().zip(&want).enumerate() {
                for (c, (a, b)) in got.iter().zip(expected).enumerate() {
                    if !same_cell(a, b) {
                        failures.push(format!("{name}: row {i} {}: native {a:?}, DuckDB-WASM {b:?}", columns[c]));
                        break 'rows;
                    }
                }
            }
        }
        assert!(failures.is_empty(), "native results differ:\n{}", failures.join("\n"));
    }

    #[test]
    #[ignore = "downloads DuckDB's icu extension"]
    fn named_time_zones_work_after_the_lock_down() {
        let folder = std::env::temp_dir().join(format!("dlway-engine-test-icu-{}", std::process::id()));
        let engine = Engine::new(folder.join("engine"), Some(folder.join("extensions")));
        let session = engine.open_session().unwrap();
        engine.query(session, "SELECT timezone('Asia/Karachi', TIMESTAMPTZ '2020-01-01 10:00:00+00')").unwrap();
        for session in [session, engine.open_session().unwrap()] {
            let bytes = engine.query(session, "SELECT current_setting('TimeZone')").unwrap();
            let batch = StreamReader::try_new(std::io::Cursor::new(bytes), None).unwrap().next().unwrap().unwrap();
            assert_eq!(batch.column(0).as_any().downcast_ref::<StringArray>().unwrap().value(0), "UTC");
        }
        let _ = std::fs::remove_dir_all(&folder);
    }
}
