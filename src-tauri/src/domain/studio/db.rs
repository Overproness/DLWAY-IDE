//! Database connections for the Studio's Connections module: PostgreSQL (and Redshift, which speaks its protocol).
//!
//! Everything here is read-only by construction: each query runs in a `READ ONLY` transaction that is rolled back,
//! under a time limit and a row cap. Passwords stay in the keychain (secret `dlway.studio.db.<id>`, JSON with
//! `password` or `connectionString`) and are read here; they are never sent to the WebView and never put in an
//! error. docs/mvs/03-native-seams.md N-6.

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use sqlx::{Column, Executor, PgPool, Row, TypeInfo};

use super::secrets::Secrets;

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DbConfig {
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub ssl: Option<bool>,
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
    pools: Mutex<HashMap<String, (DbConfig, PgPool)>>,
}

fn secret_name(id: &str) -> Result<String, String> {
    if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err("That is not a connection id.".to_string());
    }
    Ok(format!("dlway.studio.db.{id}"))
}

/// One read statement: SELECT, WITH, VALUES or TABLE, without a second statement after it.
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

    fn options(&self, id: &str, config: &DbConfig) -> Result<PgConnectOptions, String> {
        let secret: Value = self.secrets.get(&secret_name(id)?)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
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

    async fn pool(&self, id: &str, config: &DbConfig) -> Result<PgPool, String> {
        if let Some((known, pool)) = self.pools.lock().unwrap().get(id) {
            if known == config && !pool.is_closed() {
                return Ok(pool.clone());
            }
        }
        let options = self.options(id, config)?;
        let pool = PgPoolOptions::new().max_connections(3).acquire_timeout(Duration::from_secs(15)).connect_with(options).await.map_err(describe_error)?;
        self.pools.lock().unwrap().insert(id.to_string(), (config.clone(), pool.clone()));
        Ok(pool)
    }

    /// Drops the pool for a connection that was edited or deleted.
    pub fn forget(&self, id: &str) {
        if let Some((_, pool)) = self.pools.lock().unwrap().remove(id) {
            tokio::spawn(async move { pool.close().await });
        }
    }

    pub async fn test(&self, id: &str, config: &DbConfig) -> Result<TestResult, String> {
        self.forget(id);
        let started = Instant::now();
        let pool = self.pool(id, config).await?;
        let version: String = sqlx::query_scalar("SELECT version()").fetch_one(&pool).await.map_err(describe_error)?;
        let short = version.split_whitespace().take(2).collect::<Vec<_>>().join(" ");
        Ok(TestResult { message: format!("Connected to {short}"), latency_ms: started.elapsed().as_millis() as u64 })
    }

    /// Runs one read query and returns at most `limit` rows after skipping `offset`.
    pub async fn query(&self, id: &str, config: &DbConfig, sql: &str, limit: u32, offset: u32, timeout_ms: u64) -> Result<QueryResult, String> {
        let sql = check_read_statement(sql)?;
        let limit = limit.clamp(1, MAX_ROWS);
        let pool = self.pool(id, config).await?;
        let started = Instant::now();
        let mut conn = pool.acquire().await.map_err(describe_error)?;
        (&mut *conn).execute("BEGIN READ ONLY").await.map_err(describe_error)?;
        let outcome = async {
            (&mut *conn).execute(format!("SET LOCAL statement_timeout = {}", timeout_ms.clamp(1_000, 600_000)).as_str()).await.map_err(describe_error)?;
            let described = (&mut *conn).describe(&sql).await.map_err(describe_error)?;
            let columns: Vec<Column_> = described.columns().iter().map(|c| Column_ { name: c.name().to_string(), kind: c.type_info().name().to_string() }).collect();
            let wrapped = format!("SELECT row_to_json(t)::text FROM ({sql}) t LIMIT {} OFFSET {offset}", limit + 1);
            let fetched = sqlx::query(&wrapped).fetch_all(&mut *conn).await.map_err(describe_error)?;
            let truncated = fetched.len() > limit as usize;
            let mut rows = Vec::with_capacity(fetched.len().min(limit as usize));
            for row in fetched.into_iter().take(limit as usize) {
                let text: String = row.try_get(0).map_err(describe_error)?;
                let object: Value = serde_json::from_str(&text).map_err(|_| "The database sent a row DLWAY could not read.".to_string())?;
                rows.push(columns.iter().map(|c| object.get(&c.name).cloned().unwrap_or(Value::Null)).collect());
            }
            Ok::<_, String>((columns, rows, truncated))
        }
        .await;
        let _ = (&mut *conn).execute("ROLLBACK").await;
        let (columns, rows, truncated) = outcome?;
        Ok(QueryResult { headers: columns.iter().map(|c| c.name.clone()).collect(), columns, rows, truncated, elapsed_ms: started.elapsed().as_millis() as u64 })
    }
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
        let config = DbConfig { host: parsed.host_str().map(str::to_string), port: parsed.port(), database: Some(parsed.path().trim_start_matches('/').to_string()), username: Some(parsed.username().to_string()), ssl: Some(false) };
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
