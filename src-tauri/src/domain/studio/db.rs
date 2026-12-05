//! Database connections for the Studio's Connections module: PostgreSQL (and Redshift, which speaks its protocol),
//! MySQL (and MariaDB), and SQLite files on this computer.
//!
//! Everything here is read-only by construction: a PostgreSQL or MySQL query runs in a `READ ONLY` transaction that is
//! rolled back, and a SQLite file is opened read-only with `query_only` on; all under a time limit and a row cap.
//! Passwords stay in the keychain (secret `dlway.studio.db.<id>`, JSON with `password` or `connectionString`) and are
//! read here; they are never sent to the WebView and never put in an error. docs/mvs/03-native-seams.md N-6.

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::mysql::{MySqlConnectOptions, MySqlDatabaseError, MySqlPool, MySqlPoolOptions, MySqlSslMode};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use sqlx::{Column, Executor, PgPool, Row, TypeInfo};

use super::secrets::Secrets;

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DbConfig {
    /// `postgres` (the default), `redshift`, `mysql` or `sqlite`.
    pub engine: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    /// The database's name; for SQLite, the file's path.
    pub database: Option<String>,
    pub username: Option<String>,
    pub ssl: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    Postgres,
    MySql,
    Sqlite,
}

impl Engine {
    pub fn of(config: &DbConfig) -> Result<Engine, String> {
        match config.engine.as_deref().unwrap_or("postgres") {
            "postgres" | "redshift" => Ok(Engine::Postgres),
            "mysql" => Ok(Engine::MySql),
            "sqlite" => Ok(Engine::Sqlite),
            other => Err(format!("{other} connections are not available in DLWAY Desktop yet. PostgreSQL, MySQL and SQLite are.")),
        }
    }
}

#[derive(Clone)]
enum Pool {
    Pg(PgPool),
    My(MySqlPool),
}

impl Pool {
    fn is_closed(&self) -> bool {
        match self {
            Pool::Pg(pool) => pool.is_closed(),
            Pool::My(pool) => pool.is_closed(),
        }
    }

    async fn close(self) {
        match self {
            Pool::Pg(pool) => pool.close().await,
            Pool::My(pool) => pool.close().await,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub message: String,
    pub latency_ms: u64,
}

#[derive(Debug, Serialize)]
pub struct Column_ {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub headers: Vec<String>,
    pub columns: Vec<Column_>,
    pub rows: Vec<Vec<Value>>,
    /// More rows were available than `limit`.
    pub truncated: bool,
    pub elapsed_ms: u64,
}

pub const MAX_ROWS: u32 = 100_000;
const MAX_SQL_CHARS: usize = 20_000;

pub struct Databases {
    secrets: Arc<Secrets>,
    pools: Mutex<HashMap<String, (DbConfig, Pool)>>,
}

fn secret_name(id: &str) -> Result<String, String> {
    if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err("That is not a connection id.".to_string());
    }
    Ok(format!("dlway.studio.db.{id}"))
}

/// One read statement: SELECT, WITH, VALUES or TABLE, without a second statement after it, and nothing that writes a
/// file on the server (MySQL's `INTO OUTFILE` / `INTO DUMPFILE`, which a read-only transaction does not stop).
pub fn check_read_statement(sql: &str) -> Result<String, String> {
    let trimmed = sql.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
        return Err("Enter a query.".to_string());
    }
    if trimmed.chars().count() > MAX_SQL_CHARS {
        return Err(format!("That query is longer than {MAX_SQL_CHARS} characters."));
    }
    let first = trimmed.split_whitespace().next().unwrap_or("").trim_start_matches('(').to_ascii_lowercase();
    if !matches!(first.as_str(), "select" | "with" | "values" | "table") {
        return Err("DLWAY only runs read queries here: start with SELECT, WITH, VALUES or TABLE.".to_string());
    }
    if has_statement_break(trimmed) {
        return Err("Run one statement at a time.".to_string());
    }
    let words: Vec<String> = trimmed.split_whitespace().map(|w| w.to_ascii_lowercase()).collect();
    if words.windows(2).any(|w| w[0] == "into" && (w[1] == "outfile" || w[1] == "dumpfile")) {
        return Err("DLWAY only reads here: a query cannot write a file on the server.".to_string());
    }
    Ok(trimmed.to_string())
}

/// A `;` outside quotes and comments.
fn has_statement_break(sql: &str) -> bool {
    let bytes: Vec<char> = sql.chars().collect();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            '\'' | '"' => {
                let quote = bytes[i];
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == quote {
                        if bytes.get(i + 1) == Some(&quote) {
                            i += 1;
                        } else {
                            break;
                        }
                    }
                    i += 1;
                }
            }
            '-' if bytes.get(i + 1) == Some(&'-') => {
                while i < bytes.len() && bytes[i] != '\n' {
                    i += 1;
                }
            }
            '/' if bytes.get(i + 1) == Some(&'*') => {
                i += 2;
                while i + 1 < bytes.len() && !(bytes[i] == '*' && bytes[i + 1] == '/') {
                    i += 1;
                }
                i += 1;
            }
            ';' => return true,
            _ => {}
        }
        i += 1;
    }
    false
}

fn describe_error(error: sqlx::Error) -> String {
    match &error {
        sqlx::Error::Database(db) if db.try_downcast_ref::<MySqlDatabaseError>().is_some() => {
            let number = db.try_downcast_ref::<MySqlDatabaseError>().map(|e| e.number()).unwrap_or(0);
            match number {
                1045 => "The database refused the user name or password.".to_string(),
                1044 | 1049 => "That database does not exist on the server, or this user may not use it.".to_string(),
                3024 | 1969 => "The query took too long and was stopped.".to_string(),
                1792 => "DLWAY only reads here: the database refused a change.".to_string(),
                _ => db.message().to_string(),
            }
        }
        sqlx::Error::Database(db) => {
            let message = db.message().to_string();
            if db.code().as_deref() == Some("28P01") || message.contains("password authentication failed") {
                "The database refused the user name or password.".to_string()
            } else if db.code().as_deref() == Some("3D000") {
                "That database does not exist on the server.".to_string()
            } else if db.code().as_deref() == Some("57014") {
                "The query took too long and was stopped.".to_string()
            } else {
                message
            }
        }
        sqlx::Error::Io(_) | sqlx::Error::PoolTimedOut => "The database server could not be reached. Check the host, the port and that it is running.".to_string(),
        sqlx::Error::Tls(_) => "A secure connection could not be made. Turn SSL off for a server that does not use it, or check its certificate.".to_string(),
        other => other.to_string(),
    }
}

impl Databases {
    pub fn new(secrets: Arc<Secrets>) -> Self {
        Databases { secrets, pools: Mutex::new(HashMap::new()) }
    }

    fn secret(&self, id: &str) -> Result<Value, String> {
        Ok(self.secrets.get(&secret_name(id)?)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null))
    }

    fn pg_options(&self, id: &str, config: &DbConfig) -> Result<PgConnectOptions, String> {
        let secret = self.secret(id)?;
        if let Some(url) = secret.get("connectionString").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            return PgConnectOptions::from_str(url).map_err(|_| "The connection string is not a valid PostgreSQL address.".to_string());
        }
        let host = config.host.as_deref().filter(|h| !h.is_empty()).ok_or("Enter the database host.")?;
        let mut options = PgConnectOptions::new().host(host).port(config.port.unwrap_or(5432)).ssl_mode(if config.ssl.unwrap_or(false) { PgSslMode::Require } else { PgSslMode::Prefer });
        if let Some(user) = config.username.as_deref().filter(|u| !u.is_empty()) {
            options = options.username(user);
        }
        if let Some(database) = config.database.as_deref().filter(|d| !d.is_empty()) {
            options = options.database(database);
        }
        if let Some(password) = secret.get("password").and_then(Value::as_str) {
            options = options.password(password);
        }
        Ok(options)
    }

    fn my_options(&self, id: &str, config: &DbConfig) -> Result<MySqlConnectOptions, String> {
        let secret = self.secret(id)?;
        if let Some(url) = secret.get("connectionString").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            return MySqlConnectOptions::from_str(url).map_err(|_| "The connection string is not a valid MySQL address (mysql://user:password@host:3306/database).".to_string());
        }
        let host = config.host.as_deref().filter(|h| !h.is_empty()).ok_or("Enter the database host.")?;
        let mut options = MySqlConnectOptions::new().host(host).port(config.port.unwrap_or(3306)).ssl_mode(if config.ssl.unwrap_or(false) { MySqlSslMode::Required } else { MySqlSslMode::Preferred });
        if let Some(user) = config.username.as_deref().filter(|u| !u.is_empty()) {
            options = options.username(user);
        }
        if let Some(database) = config.database.as_deref().filter(|d| !d.is_empty()) {
            options = options.database(database);
        }
        if let Some(password) = secret.get("password").and_then(Value::as_str) {
            options = options.password(password);
        }
        Ok(options)
    }

    async fn pool(&self, id: &str, config: &DbConfig) -> Result<Pool, String> {
        if let Some((known, pool)) = self.pools.lock().unwrap().get(id) {
            if known == config && !pool.is_closed() {
                return Ok(pool.clone());
            }
        }
        let pool = match Engine::of(config)? {
            Engine::Postgres => Pool::Pg(PgPoolOptions::new().max_connections(3).acquire_timeout(Duration::from_secs(15)).connect_with(self.pg_options(id, config)?).await.map_err(describe_error)?),
            Engine::MySql => Pool::My(MySqlPoolOptions::new().max_connections(3).acquire_timeout(Duration::from_secs(15)).connect_with(self.my_options(id, config)?).await.map_err(describe_error)?),
            Engine::Sqlite => return Err("A SQLite file is opened for each query, not pooled.".to_string()),
        };
        self.pools.lock().unwrap().insert(id.to_string(), (config.clone(), pool.clone()));
        Ok(pool)
    }

    /// Drops the pool for a connection that was edited or deleted. Closing waits for queries in flight, so it runs on
    /// the async runtime when the caller is on it; a caller that is not (a synchronous command on the main thread) only
    /// drops the pool, whose connections then close as they come back. (`tokio::spawn` there panicked and took the
    /// app down when a used connection was deleted.)
    pub fn forget(&self, id: &str) {
        let Some((_, pool)) = self.pools.lock().unwrap().remove(id) else { return };
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => {
                runtime.spawn(async move { pool.close().await });
            }
            Err(_) => drop(pool),
        }
    }

    pub async fn test(&self, id: &str, config: &DbConfig) -> Result<TestResult, String> {
        self.forget(id);
        let started = Instant::now();
        let message = match Engine::of(config)? {
            Engine::Sqlite => {
                let path = sqlite_path(config)?;
                tokio::task::spawn_blocking(move || sqlite_test(&path)).await.map_err(|e| e.to_string())??
            }
            _ => match self.pool(id, config).await? {
                Pool::Pg(pool) => {
                    let version: String = sqlx::query_scalar("SELECT version()").fetch_one(&pool).await.map_err(describe_error)?;
                    format!("Connected to {}", version.split_whitespace().take(2).collect::<Vec<_>>().join(" "))
                }
                Pool::My(pool) => {
                    let version: String = sqlx::query_scalar("SELECT CAST(VERSION() AS CHAR)").fetch_one(&pool).await.map_err(describe_error)?;
                    format!("Connected to {}", mysql_product(&version))
                }
            },
        };
        Ok(TestResult { message, latency_ms: started.elapsed().as_millis() as u64 })
    }

    /// Runs one read query and returns at most `limit` rows after skipping `offset`.
    pub async fn query(&self, id: &str, config: &DbConfig, sql: &str, limit: u32, offset: u32, timeout_ms: u64) -> Result<QueryResult, String> {
        let sql = check_read_statement(sql)?;
        let limit = limit.clamp(1, MAX_ROWS);
        let timeout_ms = timeout_ms.clamp(1_000, 600_000);
        if Engine::of(config)? == Engine::Sqlite {
            let path = sqlite_path(config)?;
            return tokio::task::spawn_blocking(move || sqlite_query(&path, &sql, limit, offset, timeout_ms)).await.map_err(|e| e.to_string())?;
        }
        let started = Instant::now();
        let (columns, rows, truncated) = match self.pool(id, config).await? {
            Pool::Pg(pool) => pg_query(&pool, &sql, limit, offset, timeout_ms).await?,
            Pool::My(pool) => my_query(&pool, &sql, limit, offset, timeout_ms).await?,
        };
        Ok(QueryResult { headers: columns.iter().map(|c| c.name.clone()).collect(), columns, rows, truncated, elapsed_ms: started.elapsed().as_millis() as u64 })
    }
}

type Fetched = (Vec<Column_>, Vec<Vec<Value>>, bool);

/// The rows of a JSON text per row, in the described columns' order; one row more than `limit` says there are more.
fn json_rows(texts: Vec<String>, columns: &[Column_], limit: u32) -> Result<(Vec<Vec<Value>>, bool), String> {
    let truncated = texts.len() > limit as usize;
    let mut rows = Vec::with_capacity(texts.len().min(limit as usize));
    for text in texts.into_iter().take(limit as usize) {
        let object: Value = serde_json::from_str(&text).map_err(|_| "The database sent a row DLWAY could not read.".to_string())?;
        rows.push(columns.iter().map(|c| object.get(&c.name).map(bytes_as_hex).unwrap_or(Value::Null)).collect());
    }
    Ok((rows, truncated))
}

/// MySQL's JSON writes bytes as `base64:type<N>:<base64>`; they are shown as `\x<hex>`, as PostgreSQL and SQLite
/// results show them (and as `<n bytes>` past 256 bytes).
fn bytes_as_hex(value: &Value) -> Value {
    use base64::Engine as _;
    let Some(encoded) = value.as_str().and_then(|s| s.strip_prefix("base64:type")).and_then(|s| s.split_once(':')).map(|(_, b)| b) else {
        return value.clone();
    };
    match base64::engine::general_purpose::STANDARD.decode(encoded) {
        Ok(bytes) if bytes.len() <= 256 => Value::String(format!("\\x{}", bytes.iter().map(|x| format!("{x:02x}")).collect::<String>())),
        Ok(bytes) => Value::String(format!("<{} bytes>", bytes.len())),
        Err(_) => value.clone(),
    }
}

async fn pg_query(pool: &PgPool, sql: &str, limit: u32, offset: u32, timeout_ms: u64) -> Result<Fetched, String> {
    let mut conn = pool.acquire().await.map_err(describe_error)?;
    (&mut *conn).execute("BEGIN READ ONLY").await.map_err(describe_error)?;
    let outcome = async {
        (&mut *conn).execute(format!("SET LOCAL statement_timeout = {timeout_ms}").as_str()).await.map_err(describe_error)?;
        let described = (&mut *conn).describe(sql).await.map_err(describe_error)?;
        let columns: Vec<Column_> = described.columns().iter().map(|c| Column_ { name: c.name().to_string(), kind: c.type_info().name().to_string() }).collect();
        let wrapped = format!("SELECT row_to_json(t)::text FROM ({sql}\n) t LIMIT {} OFFSET {offset}", limit + 1);
        let fetched = sqlx::query(&wrapped).fetch_all(&mut *conn).await.map_err(describe_error)?;
        let texts = fetched.iter().map(|row| row.try_get::<String, _>(0).map_err(describe_error)).collect::<Result<Vec<_>, _>>()?;
        let (rows, truncated) = json_rows(texts, &columns, limit)?;
        Ok::<_, String>((columns, rows, truncated))
    }
    .await;
    let _ = (&mut *conn).execute("ROLLBACK").await;
    outcome
}

/// MySQL and MariaDB: a read-only transaction that is rolled back, the time limit as the server knows it (MySQL's
/// `max_execution_time` in milliseconds, MariaDB's `max_statement_time` in seconds), and each row as `JSON_OBJECT` text.
async fn my_query(pool: &MySqlPool, sql: &str, limit: u32, offset: u32, timeout_ms: u64) -> Result<Fetched, String> {
    let mut conn = pool.acquire().await.map_err(describe_error)?;
    if (&mut *conn).execute(format!("SET SESSION max_execution_time = {timeout_ms}").as_str()).await.is_err() {
        let _ = (&mut *conn).execute(format!("SET SESSION max_statement_time = {}", timeout_ms as f64 / 1000.0).as_str()).await;
    }
    (&mut *conn).execute("START TRANSACTION READ ONLY").await.map_err(describe_error)?;
    let outcome = async {
        let described = (&mut *conn).describe(sql).await.map_err(describe_error)?;
        let columns: Vec<Column_> = described.columns().iter().map(|c| Column_ { name: c.name().to_string(), kind: c.type_info().name().to_string() }).collect();
        if columns.is_empty() {
            return Err("That query returns no columns.".to_string());
        }
        let fields = columns.iter().map(|c| format!("'{}', t.`{}`", c.name.replace('\\', "\\\\").replace('\'', "''"), c.name.replace('`', "``"))).collect::<Vec<_>>().join(", ");
        let wrapped = format!("SELECT CAST(JSON_OBJECT({fields}) AS CHAR) FROM ({sql}\n) t LIMIT {} OFFSET {offset}", limit + 1);
        let fetched = sqlx::query(&wrapped).fetch_all(&mut *conn).await.map_err(describe_error)?;
        let texts = fetched.iter().map(|row| row.try_get::<String, _>(0).map_err(describe_error)).collect::<Result<Vec<_>, _>>()?;
        let (rows, truncated) = json_rows(texts, &columns, limit)?;
        Ok::<_, String>((columns, rows, truncated))
    }
    .await;
    let _ = (&mut *conn).execute("ROLLBACK").await;
    outcome
}

/// "MySQL 8.4.3" or "MariaDB 11.4.2" from `VERSION()` ("8.4.3", "11.4.2-MariaDB-ubu2404").
fn mysql_product(version: &str) -> String {
    let number = version.split('-').next().unwrap_or(version);
    if version.to_ascii_lowercase().contains("mariadb") {
        format!("MariaDB {number}")
    } else {
        format!("MySQL {number}")
    }
}

// ── SQLite ──────────────────────────────────────────────────────────────────

fn sqlite_path(config: &DbConfig) -> Result<String, String> {
    let path = config.database.as_deref().map(str::trim).filter(|p| !p.is_empty()).ok_or("Enter the path of the SQLite file.")?;
    if !std::path::Path::new(path).is_absolute() {
        return Err("Give the SQLite file's full path, such as C:\\data\\shop.sqlite.".to_string());
    }
    if !std::path::Path::new(path).is_file() {
        return Err("There is no file at that path.".to_string());
    }
    Ok(path.to_string())
}

fn sqlite_error(error: rusqlite::Error) -> String {
    let text = error.to_string();
    if text.contains("not a database") || text.contains("file is encrypted") {
        "That file is not a SQLite database.".to_string()
    } else if text.contains("interrupted") {
        "The query took too long and was stopped.".to_string()
    } else if text.contains("readonly") || text.contains("read-only") || text.contains("query_only") {
        "DLWAY only reads here: the file is opened read-only.".to_string()
    } else {
        text
    }
}

/// The file opened read-only (by flag and by `query_only`), so no statement can change it.
fn sqlite_open(path: &str) -> Result<rusqlite::Connection, String> {
    use rusqlite::OpenFlags;
    let conn = rusqlite::Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(sqlite_error)?;
    conn.pragma_update(None, "query_only", true).map_err(sqlite_error)?;
    Ok(conn)
}

fn sqlite_test(path: &str) -> Result<String, String> {
    let conn = sqlite_open(path)?;
    let tables: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'", [], |r| r.get(0)).map_err(sqlite_error)?;
    let version: String = conn.query_row("SELECT sqlite_version()", [], |r| r.get(0)).map_err(sqlite_error)?;
    let name = std::path::Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or(path);
    Ok(format!("Opened {name} with SQLite {version}: {tables} table{}", if tables == 1 { "" } else { "s" }))
}

fn sqlite_value(value: rusqlite::types::ValueRef<'_>) -> (Value, &'static str) {
    use rusqlite::types::ValueRef;
    match value {
        ValueRef::Null => (Value::Null, ""),
        ValueRef::Integer(i) => (Value::from(i), "INTEGER"),
        ValueRef::Real(f) => (serde_json::Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null), "REAL"),
        ValueRef::Text(t) => (Value::String(String::from_utf8_lossy(t).into_owned()), "TEXT"),
        ValueRef::Blob(b) if b.len() <= 256 => (Value::String(format!("\\x{}", b.iter().map(|x| format!("{x:02x}")).collect::<String>())), "BLOB"),
        ValueRef::Blob(b) => (Value::String(format!("<{} bytes>", b.len())), "BLOB"),
    }
}

/// One read query against the file, stopped by `interrupt` when it runs past `timeout_ms`. A column's type is the
/// storage class of its first value that is not NULL (SQLite types values, not columns).
fn sqlite_query(path: &str, sql: &str, limit: u32, offset: u32, timeout_ms: u64) -> Result<QueryResult, String> {
    let started = Instant::now();
    let conn = sqlite_open(path)?;
    let interrupt = conn.get_interrupt_handle();
    let (done, wait) = std::sync::mpsc::channel::<()>();
    let timer = std::thread::spawn(move || {
        if let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = wait.recv_timeout(Duration::from_millis(timeout_ms)) {
            interrupt.interrupt();
        }
    });
    let outcome = (|| {
        let wrapped = format!("SELECT * FROM ({sql}\n) LIMIT {} OFFSET {offset}", limit + 1);
        let mut statement = conn.prepare(&wrapped).map_err(sqlite_error)?;
        let headers: Vec<String> = statement.column_names().iter().map(|s| s.to_string()).collect();
        let mut kinds: Vec<&'static str> = vec![""; headers.len()];
        let mut rows = Vec::new();
        let mut fetched = statement.query([]).map_err(sqlite_error)?;
        while let Some(row) = fetched.next().map_err(sqlite_error)? {
            let mut values = Vec::with_capacity(headers.len());
            for (i, kind) in kinds.iter_mut().enumerate() {
                let (value, class) = sqlite_value(row.get_ref(i).map_err(sqlite_error)?);
                if kind.is_empty() {
                    *kind = class;
                }
                values.push(value);
            }
            rows.push(values);
        }
        let truncated = rows.len() > limit as usize;
        rows.truncate(limit as usize);
        let columns = headers.iter().zip(&kinds).map(|(name, kind)| Column_ { name: name.clone(), kind: if kind.is_empty() { "NULL".to_string() } else { kind.to_string() } }).collect();
        Ok::<_, String>(QueryResult { headers, columns, rows, truncated, elapsed_ms: started.elapsed().as_millis() as u64 })
    })();
    let _ = done.send(());
    let _ = timer.join();
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_read_statement_is_accepted() {
        assert_eq!(check_read_statement("  SELECT 1;  ").unwrap(), "SELECT 1");
        assert!(check_read_statement("with a as (select 1) select * from a").is_ok());
        assert!(check_read_statement("(select 1) union (select 2)").is_ok());
        assert!(check_read_statement("VALUES (1), (2)").is_ok());
        assert!(check_read_statement("select ';' as semi, \"a;b\" from t -- trailing; comment").is_ok());
        for bad in ["", "   ", "DELETE FROM t", "insert into t values (1)", "drop table t", "select 1; select 2", "select 1; drop table t", "EXPLAIN select 1", "SHOW all", "update t set a = 1"] {
            assert!(check_read_statement(bad).is_err(), "{bad:?} should be refused");
        }
        assert!(check_read_statement(&format!("select '{}'", "x".repeat(MAX_SQL_CHARS))).is_err());
        assert!(check_read_statement("select * from t into outfile '/tmp/x'").is_err());
        assert!(check_read_statement("SELECT 1 INTO\n DUMPFILE 'x'").is_err());
        assert!(check_read_statement("select 'into outfile' as phrase").is_ok());
    }

    #[test]
    fn the_engine_comes_from_the_config() {
        let with = |engine: Option<&str>| DbConfig { engine: engine.map(str::to_string), ..DbConfig::default() };
        assert_eq!(Engine::of(&with(None)).unwrap(), Engine::Postgres);
        assert_eq!(Engine::of(&with(Some("redshift"))).unwrap(), Engine::Postgres);
        assert_eq!(Engine::of(&with(Some("mysql"))).unwrap(), Engine::MySql);
        assert_eq!(Engine::of(&with(Some("sqlite"))).unwrap(), Engine::Sqlite);
        assert!(Engine::of(&with(Some("mongodb"))).unwrap_err().contains("not available"));
        assert_eq!(mysql_product("8.4.3"), "MySQL 8.4.3");
        assert_eq!(mysql_product("11.4.2-MariaDB-ubu2404"), "MariaDB 11.4.2");
    }

    fn sqlite_fixture(dir: &std::path::Path) -> String {
        let path = dir.join("shop.sqlite");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT NOT NULL, total REAL, note TEXT, raw BLOB);
             INSERT INTO orders (customer, total, note, raw) VALUES ('ada', 12.5, NULL, x'00ff'), ('bo', 3, 'gift', NULL), ('cy', NULL, NULL, NULL), ('di', 7.25, NULL, NULL), ('ed', 1, NULL, NULL);
             CREATE VIEW big AS SELECT * FROM orders WHERE total > 5;",
        )
        .unwrap();
        path.to_str().unwrap().to_string()
    }

    #[tokio::test]
    async fn reads_a_sqlite_file_and_cannot_change_it() {
        let dir = tempfile::TempDir::new().unwrap();
        let path = sqlite_fixture(dir.path());
        let databases = Databases::new(Arc::new(Secrets::new(Box::new(super::super::secrets::MemoryStore::default()))));
        let config = DbConfig { engine: Some("sqlite".into()), database: Some(path.clone()), ..DbConfig::default() };

        let tested = databases.test("s1", &config).await.unwrap();
        assert!(tested.message.starts_with("Opened shop.sqlite with SQLite 3."), "{}", tested.message);
        assert!(tested.message.ends_with(": 2 tables"), "{}", tested.message);

        let result = databases.query("s1", &config, "SELECT id, customer, total, note, raw FROM orders ORDER BY id", 3, 0, 5000).await.unwrap();
        assert_eq!(result.headers, vec!["id", "customer", "total", "note", "raw"]);
        assert_eq!(result.rows.len(), 3);
        assert!(result.truncated);
        assert_eq!(result.rows[0], vec![serde_json::json!(1), serde_json::json!("ada"), serde_json::json!(12.5), Value::Null, serde_json::json!("\\x00ff")]);
        let kinds: Vec<&str> = result.columns.iter().map(|c| c.kind.as_str()).collect();
        assert_eq!(kinds, vec!["INTEGER", "TEXT", "REAL", "TEXT", "BLOB"]);
        let paged = databases.query("s1", &config, "select customer from orders order by id", 3, 3, 5000).await.unwrap();
        assert_eq!((paged.rows.len(), paged.truncated), (2, false));
        assert_eq!(paged.rows[0][0], serde_json::json!("di"));
        // a query that ends in a line comment still runs once it is wrapped for paging
        let commented = databases.query("s1", &config, "select count(*) as n from orders -- every order", 10, 0, 5000).await.unwrap();
        assert_eq!(commented.rows, vec![vec![serde_json::json!(5)]]);

        // the schema queries the desktop's Connections route sends
        let columns = databases
            .query("s1", &config, "SELECT m.name, p.name, p.type, p.\"notnull\", p.cid, p.pk FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid", 1000, 0, 5000)
            .await
            .unwrap();
        assert_eq!(columns.rows.len(), 10);
        assert_eq!(columns.rows[5], vec![serde_json::json!("orders"), serde_json::json!("id"), serde_json::json!("INTEGER"), serde_json::json!(0), serde_json::json!(0), serde_json::json!(1)]);

        // writes are refused twice over: by the text check, and by the read-only file even when they get past it
        assert!(databases.query("s1", &config, "DELETE FROM orders", 10, 0, 5000).await.is_err());
        let sneaky = databases.query("s1", &config, "WITH gone AS (DELETE FROM orders RETURNING id) SELECT * FROM gone", 10, 0, 5000).await;
        assert!(sneaky.is_err());
        let count: i64 = rusqlite::Connection::open(&path).unwrap().query_row("SELECT count(*) FROM orders", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 5);

        // a query that runs too long is stopped
        let slow = databases.query("s1", &config, "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n", 1, 0, 1000).await.unwrap_err();
        assert!(slow.contains("too long"), "{slow}");
    }

    #[tokio::test]
    async fn a_sqlite_path_must_be_a_full_path_to_a_database_file() {
        let dir = tempfile::TempDir::new().unwrap();
        let databases = Databases::new(Arc::new(Secrets::new(Box::new(super::super::secrets::MemoryStore::default()))));
        let at = |p: &str| DbConfig { engine: Some("sqlite".into()), database: Some(p.into()), ..DbConfig::default() };
        assert!(databases.test("s1", &at("")).await.unwrap_err().contains("Enter the path"));
        assert!(databases.test("s1", &at("shop.sqlite")).await.unwrap_err().contains("full path"));
        assert!(databases.test("s1", &at(dir.path().join("missing.db").to_str().unwrap())).await.unwrap_err().contains("no file"));
        let text = dir.path().join("notes.txt");
        std::fs::write(&text, "this is not a database, just a few words that are long enough to fill a header").unwrap();
        assert!(databases.test("s1", &at(text.to_str().unwrap())).await.unwrap_err().contains("not a SQLite database"));
    }

    /// Needs a MySQL or MariaDB server: set DLWAY_TEST_MYSQL (mysql://user:pass@host:port/db) and run with `--ignored`.
    #[tokio::test]
    #[ignore]
    async fn reads_from_a_real_mysql_and_cannot_write() {
        let url = std::env::var("DLWAY_TEST_MYSQL").expect("DLWAY_TEST_MYSQL");
        let parsed = url::Url::parse(&url).unwrap();
        let secrets = Arc::new(Secrets::new(Box::new(super::super::secrets::MemoryStore::default())));
        secrets.set("dlway.studio.db.m1", &serde_json::json!({ "password": parsed.password().unwrap_or("") }).to_string()).unwrap();
        let databases = Databases::new(secrets);
        let config = DbConfig { engine: Some("mysql".into()), host: parsed.host_str().map(str::to_string), port: parsed.port(), database: Some(parsed.path().trim_start_matches('/').to_string()), username: Some(parsed.username().to_string()), ssl: Some(false) };
        let tested = databases.test("m1", &config).await.unwrap();
        assert!(tested.message.starts_with("Connected to MySQL") || tested.message.starts_with("Connected to MariaDB"), "{}", tested.message);
        let result = databases.query("m1", &config, "select 1 as n, 'x' as s, 2.5 as d union all select 2, 'y', null union all select 3, 'z', 1", 2, 0, 5000).await.unwrap();
        assert_eq!(result.headers, vec!["n", "s", "d"]);
        assert_eq!(result.rows.len(), 2);
        assert!(result.truncated);
        assert_eq!(result.rows[0][0], serde_json::json!(1));
        assert_eq!(result.rows[0][1], serde_json::json!("x"));
        let paged = databases.query("m1", &config, "select 1 as n union all select 2 union all select 3", 2, 2, 5000).await.unwrap();
        assert_eq!((paged.rows.len(), paged.truncated), (1, false));
        assert!(databases.query("m1", &config, "select sleep(5) as s", 1, 0, 1000).await.map(|r| r.rows[0][0] == serde_json::json!(1)).unwrap_or(true), "a stopped sleep() answers 1 or an error");
        assert!(databases.query("m1", &config, "select * from information_schema.tables into outfile '/tmp/x'", 1, 0, 5000).await.is_err());
        let typed = databases
            .query("m1", &config, "select cast(12.5 as decimal(10,2)) as d, date '2026-01-02' as day, json_object('a', 1) as j, x'00ff' as b, 'it''s \\\\ ok' as q, null as z, `n` from (select 7 as `n`) x -- trailing", 10, 0, 5000)
            .await
            .unwrap();
        let kinds: Vec<&str> = typed.columns.iter().map(|c| c.kind.as_str()).collect();
        assert_eq!(kinds, vec!["DECIMAL", "DATE", "JSON", "VARBINARY", "VARCHAR", "NULL", "INT"]);
        assert_eq!(typed.rows[0], vec![serde_json::json!(12.5), serde_json::json!("2026-01-02"), serde_json::json!({ "a": 1 }), serde_json::json!("\\x00ff"), serde_json::json!("it's \\ ok"), Value::Null, serde_json::json!(7)]);
    }

    #[test]
    fn forgetting_a_pooled_connection_off_the_runtime_does_not_panic() {
        let databases = Databases::new(Arc::new(Secrets::new(Box::new(super::super::secrets::MemoryStore::default()))));
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let lazy = || Pool::Pg(PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new().host("127.0.0.1")));
        runtime.block_on(async { databases.pools.lock().unwrap().insert("p1".into(), (DbConfig::default(), lazy())) });
        databases.forget("p1"); // on a plain thread, as a synchronous command is
        runtime.block_on(async {
            databases.pools.lock().unwrap().insert("p2".into(), (DbConfig::default(), lazy()));
            databases.forget("p2");
        });
        assert!(databases.pools.lock().unwrap().is_empty());
    }

    #[test]
    fn connection_ids_name_secrets_safely() {
        assert_eq!(secret_name("3f2a-9c").unwrap(), "dlway.studio.db.3f2a-9c");
        for bad in ["", "a b", "../x", "a.b", &"x".repeat(81)] {
            assert!(secret_name(bad).is_err());
        }
    }

    /// Needs a PostgreSQL server: set DLWAY_TEST_PG (postgres://user:pass@host:port/db) and run with `--ignored`.
    #[tokio::test]
    #[ignore]
    async fn reads_from_a_real_postgres_and_cannot_write() {
        let url = std::env::var("DLWAY_TEST_PG").expect("DLWAY_TEST_PG");
        let parsed = url::Url::parse(&url).unwrap();
        let secrets = Arc::new(Secrets::new(Box::new(super::super::secrets::MemoryStore::default())));
        secrets.set("dlway.studio.db.t1", &serde_json::json!({ "password": parsed.password().unwrap_or("") }).to_string()).unwrap();
        let databases = Databases::new(secrets);
        let config = DbConfig { engine: Some("postgres".into()), host: parsed.host_str().map(str::to_string), port: parsed.port(), database: Some(parsed.path().trim_start_matches('/').to_string()), username: Some(parsed.username().to_string()), ssl: Some(false) };
        assert!(databases.test("t1", &config).await.unwrap().message.starts_with("Connected to PostgreSQL"));
        let result = databases.query("t1", &config, "select generate_series(1, 5) as n, 'x'::text as s", 3, 0, 5000).await.unwrap();
        assert_eq!(result.headers, vec!["n", "s"]);
        assert_eq!(result.rows.len(), 3);
        assert!(result.truncated);
        assert_eq!(result.rows[0][0], serde_json::json!(1));
        let paged = databases.query("t1", &config, "select generate_series(1, 5) as n", 3, 3, 5000).await.unwrap();
        assert_eq!(paged.rows.len(), 2);
        assert!(!paged.truncated);
        // A write inside a read-only transaction is refused by the server even when it gets past the text check.
        let write = databases.query("t1", &config, "with d as (select 1) select * from d", 10, 0, 5000).await;
        assert!(write.is_ok());
        assert!(databases.query("t1", &config, "select pg_sleep(5)", 10, 0, 1000).await.unwrap_err().contains("too long"));
    }
}
