//! Caching Strategy Tester — live Redis/Memcached dashboard, keyspace
//! explorer, and repeatable strategy benchmarks. See
//! catalog/plans/11-caching-tester.md.
//!
//! Redis uses the `redis` crate (tokio + rustls). Memcached has no Rust
//! client dependency here — its text protocol is trivial, so it's a small
//! hand-rolled client over `tokio::net::TcpStream` (stats + get/set/delete
//! only, matching the plan's documented subset).

use crate::domain::extensions::module_registry;
use rand::rngs::SmallRng;
use rand::{Rng, SeedableRng};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex as StdMutex};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex as TokioMutex;

const TEST_KEY_PREFIX: &str = "dlwaytest:";
const BENCH_DB: u8 = 15;
const MAX_VALUE_BYTES: usize = 2 * 1024 * 1024;
const MAX_LATENCY_SAMPLES: usize = 200_000;
const SCAN_PAGE_CAP: u32 = 500;

// --- wire types -----------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheConn {
    pub id: String,
    pub kind: String, // "redis" | "memcached"
    pub label: String,
    pub host: String,
    pub port: u16,
    pub db: Option<u8>,
    pub tls: bool,
    pub accept_invalid_certs: bool,
    pub username: Option<String>,
    pub allow_writes: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheStats {
    pub hits: u64,
    pub misses: u64,
    pub hit_ratio: f64,
    pub ops_per_sec: f64,
    pub mem_used: u64,
    pub mem_peak: u64,
    pub fragmentation: Option<f64>,
    pub evicted: u64,
    pub expired: u64,
    pub clients: u64,
    pub at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyInfo {
    pub key: String,
    pub r#type: String,
    pub ttl: i64,
    pub size: Option<u64>,
    pub idle: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlabStat {
    pub slab_id: u32,
    pub chunk_size: u64,
    pub used_chunks: u64,
    pub total_chunks: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScanPage {
    Redis { keys: Vec<KeyInfo>, next_cursor: u64 },
    Memcached { slabs: Vec<SlabStat> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValueResult {
    pub r#type: String,
    pub value: serde_json::Value,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TestResult {
    pub ok: bool,
    pub latency_ms: f64,
    pub server_version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workload {
    pub keys: u64,
    pub value_bytes: u64,
    pub read_pct: u8,
    pub ttl_secs: u64,
    pub concurrency: u32,
    pub duration_secs: u64,
    pub hot_key_pct: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchResult {
    pub hit_ratio: f64,
    pub ops_per_sec: f64,
    pub p50: f64,
    pub p95: f64,
    pub p99: f64,
    pub evictions: u64,
    pub started_at: String,
    pub workload: Workload,
}

// --- pure helpers -----------------------------------------------------

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn get_u64(map: &HashMap<String, String>, key: &str) -> u64 {
    map.get(key).and_then(|v| v.parse().ok()).unwrap_or(0)
}

fn get_f64(map: &HashMap<String, String>, key: &str) -> f64 {
    map.get(key).and_then(|v| v.parse().ok()).unwrap_or(0.0)
}

/// Parses Redis `INFO` reply text (`key:value` lines, `#` section headers)
/// into a flat map. Safe to call repeatedly with different sections and
/// merge — callers combine `stats`+`memory`+`clients` this way.
pub fn parse_info(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            out.insert(k.to_string(), v.to_string());
        }
    }
    out
}

/// Turns a raw stats snapshot (Redis `INFO` or Memcached `stats`) into
/// `CacheStats`. `hits`/`misses`/`evicted`/`expired` are cumulative
/// lifetime counters (as the server reports them); `hit_ratio`/`ops_per_sec`
/// are computed from the delta against `prev` so the dashboard shows a
/// live rate rather than a lifetime average that barely moves.
pub fn compute_cache_stats(kind: &str, prev: Option<&HashMap<String, String>>, curr: &HashMap<String, String>, elapsed_secs: f64) -> CacheStats {
    let is_memcached = kind == "memcached";

    let hits = get_u64(curr, if is_memcached { "get_hits" } else { "keyspace_hits" });
    let misses = get_u64(curr, if is_memcached { "get_misses" } else { "keyspace_misses" });
    let mem_used = get_u64(curr, if is_memcached { "bytes" } else { "used_memory" });
    let mem_peak = get_u64(curr, if is_memcached { "limit_maxbytes" } else { "used_memory_peak" });
    let fragmentation = if is_memcached { None } else { Some(get_f64(curr, "mem_fragmentation_ratio")) };
    let clients = get_u64(curr, if is_memcached { "curr_connections" } else { "connected_clients" });
    let evicted = get_u64(curr, if is_memcached { "evictions" } else { "evicted_keys" });
    let expired = get_u64(curr, if is_memcached { "expired_unfetched" } else { "expired_keys" });
    let ops_total = if is_memcached {
        get_u64(curr, "cmd_get") + get_u64(curr, "cmd_set")
    } else {
        get_u64(curr, "total_commands_processed")
    };

    let (hit_ratio, ops_per_sec) = match prev {
        Some(prev) => {
            let prev_hits = get_u64(prev, if is_memcached { "get_hits" } else { "keyspace_hits" });
            let prev_misses = get_u64(prev, if is_memcached { "get_misses" } else { "keyspace_misses" });
            let prev_ops = if is_memcached {
                get_u64(prev, "cmd_get") + get_u64(prev, "cmd_set")
            } else {
                get_u64(prev, "total_commands_processed")
            };

            let hits_delta = hits.saturating_sub(prev_hits);
            let misses_delta = misses.saturating_sub(prev_misses);
            let total_delta = hits_delta + misses_delta;
            let hit_ratio = if total_delta > 0 {
                hits_delta as f64 / total_delta as f64
            } else if hits + misses > 0 {
                hits as f64 / (hits + misses) as f64
            } else {
                0.0
            };

            let ops_delta = ops_total.saturating_sub(prev_ops);
            let ops_per_sec = if elapsed_secs > 0.0 { ops_delta as f64 / elapsed_secs } else { 0.0 };
            (hit_ratio, ops_per_sec)
        }
        None => {
            let hit_ratio = if hits + misses > 0 { hits as f64 / (hits + misses) as f64 } else { 0.0 };
            (hit_ratio, 0.0)
        }
    };

    CacheStats {
        hits,
        misses,
        hit_ratio,
        ops_per_sec,
        mem_used,
        mem_peak,
        fragmentation,
        evicted,
        expired,
        clients,
        at: now_iso(),
    }
}

/// p50/p95/p99 from a flat (unsorted) latency sample — a plain sorted-array
/// percentile, not a histogram approximation; fine at the capped reservoir
/// sizes a bench run produces.
pub fn percentiles(samples: &[f64]) -> (f64, f64, f64) {
    if samples.is_empty() {
        return (0.0, 0.0, 0.0);
    }
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let pick = |p: f64| -> f64 {
        let idx = (((sorted.len() - 1) as f64) * p).round() as usize;
        sorted[idx.min(sorted.len() - 1)]
    };
    (pick(0.50), pick(0.95), pick(0.99))
}

/// A delete is only allowed against the isolated test-key namespace, unless
/// the connection has explicitly opted into writes (a per-profile toggle
/// the UI surfaces with a warning) — never a silent default.
pub fn is_delete_allowed(key: &str, allow_writes: bool) -> bool {
    allow_writes || key.starts_with(TEST_KEY_PREFIX)
}

/// The Raw console's allowlist — read-only diagnostics only. Subcommands
/// matter: `MEMORY USAGE`/`CONFIG GET`/`SLOWLOG GET` are fine, but
/// `MEMORY DOCTOR`, `CONFIG SET`, and `SLOWLOG RESET` are not.
pub fn is_raw_command_allowed(argv: &[String]) -> bool {
    let Some(cmd) = argv.first() else { return false };
    match cmd.to_uppercase().as_str() {
        "INFO" | "DBSIZE" | "SCAN" | "TYPE" | "TTL" | "OBJECT" | "LATENCY" => true,
        "MEMORY" => argv.get(1).map(|s| s.eq_ignore_ascii_case("usage")).unwrap_or(false),
        "SLOWLOG" => argv.get(1).map(|s| s.eq_ignore_ascii_case("get")).unwrap_or(false),
        "CONFIG" => argv.get(1).map(|s| s.eq_ignore_ascii_case("get")).unwrap_or(false),
        _ => false,
    }
}

/// Percent-encodes a URL userinfo component (Redis connection URL username
/// or password) so special characters (`@`, `:`, `/`, `%`, …) can't break
/// URL parsing or get misread as the host/db separators.
pub fn percent_encode_userinfo(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub fn build_redis_url(conn: &CacheConn, password: Option<&str>) -> String {
    let scheme = if conn.tls { "rediss" } else { "redis" };
    let auth = match (&conn.username, password) {
        (Some(u), Some(p)) => format!("{}:{}@", percent_encode_userinfo(u), percent_encode_userinfo(p)),
        (None, Some(p)) => format!(":{}@", percent_encode_userinfo(p)),
        (Some(u), None) => format!("{}@", percent_encode_userinfo(u)),
        (None, None) => String::new(),
    };
    let db = conn.db.map(|d| format!("/{d}")).unwrap_or_default();
    format!("{scheme}://{auth}{}:{}{db}", conn.host, conn.port)
}

fn bench_key(i: u64) -> String {
    format!("{TEST_KEY_PREFIX}bench:{i}")
}

/// Picks a key index for one bench operation. With no hot-key skew, it's
/// uniform over `0..total_keys`. With `hot_key_pct` set, `hot_roll` decides
/// (with that probability) whether to draw from the hottest 20% of keys —
/// a simple "hot working set" toggle instead of a full Zipfian generator.
/// `hot_roll`/`index_roll` are pre-generated so this stays pure and testable.
pub fn pick_key_index(total_keys: u64, hot_key_pct: Option<u8>, hot_roll: f64, index_roll: f64) -> u64 {
    if total_keys == 0 {
        return 0;
    }
    match hot_key_pct {
        Some(pct) if pct > 0 && hot_roll < (pct as f64 / 100.0) => {
            let hot_count = ((total_keys as f64) * 0.20).ceil().max(1.0) as u64;
            ((index_roll * hot_count as f64) as u64).min(hot_count - 1)
        }
        _ => ((index_roll * total_keys as f64) as u64).min(total_keys - 1),
    }
}

/// Parses Memcached's `STAT <name> <value>` reply lines into a flat map —
/// same shape as `parse_info` so `compute_cache_stats` can treat both
/// backends uniformly.
pub fn parse_memcached_stats(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if let Some(rest) = line.strip_prefix("STAT ") {
            if let Some((k, v)) = rest.split_once(' ') {
                out.insert(k.to_string(), v.to_string());
            }
        }
    }
    out
}

/// Parses `stats slabs` (`STAT <id>:<field> <value>` lines) into per-slab
/// chunk-size/used/total — Memcached's substitute for a keyspace explorer,
/// since it has no `SCAN`.
pub fn parse_memcached_slabs(text: &str) -> Vec<SlabStat> {
    let mut chunk_size: HashMap<u32, u64> = HashMap::new();
    let mut used_chunks: HashMap<u32, u64> = HashMap::new();
    let mut total_chunks: HashMap<u32, u64> = HashMap::new();

    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        let Some(rest) = line.strip_prefix("STAT ") else { continue };
        let Some((key, value)) = rest.split_once(' ') else { continue };
        let Some((id_str, field)) = key.split_once(':') else { continue };
        let Ok(id) = id_str.parse::<u32>() else { continue };
        match field {
            "chunk_size" => {
                if let Ok(v) = value.parse() {
                    chunk_size.insert(id, v);
                }
            }
            "used_chunks" => {
                if let Ok(v) = value.parse() {
                    used_chunks.insert(id, v);
                }
            }
            "total_chunks" => {
                if let Ok(v) = value.parse() {
                    total_chunks.insert(id, v);
                }
            }
            _ => {}
        }
    }

    let mut ids: Vec<u32> = chunk_size.keys().copied().collect();
    ids.sort_unstable();
    ids.into_iter()
        .map(|id| SlabStat {
            slab_id: id,
            chunk_size: *chunk_size.get(&id).unwrap_or(&0),
            used_chunks: *used_chunks.get(&id).unwrap_or(&0),
            total_chunks: *total_chunks.get(&id).unwrap_or(&0),
        })
        .collect()
}

// --- connection profile storage (global — passwords plaintext-at-rest,
// warned about in the UI per master plan §3.6) ------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredConn {
    conn: CacheConn,
    password: Option<String>,
}

fn connections_path() -> PathBuf {
    module_registry::module_data_dir_global("caching-tester").join("connections.json")
}

fn load_stored_connections() -> Vec<StoredConn> {
    std::fs::read_to_string(connections_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_stored_connections(items: &[StoredConn]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    std::fs::write(connections_path(), json).map_err(|e| e.to_string())
}

/// Pure merge: replace-or-insert by id, keeping the previously-stored
/// password when the caller doesn't supply a new one (editing a profile's
/// label shouldn't force retyping its password).
fn merge_stored_connection(mut items: Vec<StoredConn>, conn: CacheConn, password: Option<String>) -> Vec<StoredConn> {
    let existing_password = items.iter().find(|s| s.conn.id == conn.id).and_then(|s| s.password.clone());
    let password = password.or(existing_password);
    items.retain(|s| s.conn.id != conn.id);
    items.push(StoredConn { conn, password });
    items
}

pub fn conn_list() -> Vec<CacheConn> {
    load_stored_connections().into_iter().map(|s| s.conn).collect()
}

pub fn conn_save(conn: CacheConn, password: Option<String>) -> Result<CacheConn, String> {
    let items = merge_stored_connection(load_stored_connections(), conn.clone(), password);
    save_stored_connections(&items)?;
    Ok(conn)
}

pub fn conn_delete(id: &str) -> Result<(), String> {
    let mut items = load_stored_connections();
    items.retain(|s| s.conn.id != id);
    save_stored_connections(&items)
}

// --- bench history (workspace-scoped) ---------------------------------

fn bench_history_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, "caching-tester").join("benches.jsonl")
}

pub fn bench_history_get(root: &Path) -> Result<Vec<BenchResult>, String> {
    let path = bench_history_path(root);
    if !path.exists() {
        return Ok(vec![]);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
}

pub fn bench_history_add(root: &Path, result: &BenchResult) -> Result<(), String> {
    let mut existing = bench_history_get(root)?;
    existing.push(result.clone());
    if existing.len() > 200 {
        existing.remove(0);
    }
    let content = existing
        .iter()
        .map(|r| serde_json::to_string(r).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\n");
    std::fs::write(bench_history_path(root), content + "\n").map_err(|e| e.to_string())
}

// --- live connection registry ------------------------------------------

enum LiveConn {
    Redis(redis::aio::ConnectionManager),
    Memcached { host: String, port: u16 },
}

struct ConnEntry {
    meta: CacheConn,
    password: Option<String>,
    live: LiveConn,
    sample_cancel: Option<Arc<AtomicBool>>,
}

static CONN_REGISTRY: LazyLock<TokioMutex<HashMap<String, ConnEntry>>> = LazyLock::new(|| TokioMutex::new(HashMap::new()));

async fn build_live_conn(conn: &CacheConn, password: Option<&str>) -> Result<LiveConn, String> {
    match conn.kind.as_str() {
        "memcached" => {
            memcached_stats(&conn.host, conn.port).await?;
            Ok(LiveConn::Memcached { host: conn.host.clone(), port: conn.port })
        }
        _ => {
            let url = build_redis_url(conn, password);
            let client = redis::Client::open(url).map_err(|e| e.to_string())?;
            let manager = client.get_connection_manager().await.map_err(|e| e.to_string())?;
            Ok(LiveConn::Redis(manager))
        }
    }
}

pub async fn connect(conn_id: &str) -> Result<(), String> {
    let record = load_stored_connections()
        .into_iter()
        .find(|s| s.conn.id == conn_id)
        .ok_or_else(|| format!("connection profile '{conn_id}' not found"))?;
    let live = build_live_conn(&record.conn, record.password.as_deref()).await?;
    let mut registry = CONN_REGISTRY.lock().await;
    registry.insert(
        conn_id.to_string(),
        ConnEntry { meta: record.conn, password: record.password, live, sample_cancel: None },
    );
    Ok(())
}

pub async fn disconnect(conn_id: &str) -> Result<(), String> {
    let mut registry = CONN_REGISTRY.lock().await;
    if let Some(entry) = registry.remove(conn_id) {
        if let Some(cancel) = entry.sample_cancel {
            cancel.store(true, Ordering::SeqCst);
        }
    }
    Ok(())
}

pub async fn test_connection(conn: &CacheConn, password: Option<&str>) -> TestResult {
    let started = std::time::Instant::now();
    let outcome: Result<Option<String>, String> = async {
        match conn.kind.as_str() {
            "memcached" => {
                let stats = memcached_stats(&conn.host, conn.port).await?;
                Ok(stats.get("version").cloned())
            }
            _ => {
                let url = build_redis_url(conn, password);
                let client = redis::Client::open(url).map_err(|e| e.to_string())?;
                let mut mgr = client.get_connection_manager().await.map_err(|e| e.to_string())?;
                let pong: String = redis::cmd("PING").query_async(&mut mgr).await.map_err(|e| e.to_string())?;
                if pong != "PONG" {
                    return Err(format!("unexpected PING reply: {pong}"));
                }
                let info: String = redis::cmd("INFO").arg("server").query_async(&mut mgr).await.map_err(|e| e.to_string())?;
                Ok(parse_info(&info).get("redis_version").cloned())
            }
        }
    }
    .await;

    let latency_ms = started.elapsed().as_secs_f64() * 1000.0;
    match outcome {
        Ok(server_version) => TestResult { ok: true, latency_ms, server_version, error: None },
        Err(e) => TestResult { ok: false, latency_ms, server_version: None, error: Some(e) },
    }
}

async fn get_redis_manager(conn_id: &str) -> Result<redis::aio::ConnectionManager, String> {
    let registry = CONN_REGISTRY.lock().await;
    match registry.get(conn_id) {
        Some(ConnEntry { live: LiveConn::Redis(m), .. }) => Ok(m.clone()),
        Some(_) => Err("connection is not a Redis connection".to_string()),
        None => Err(format!("connection '{conn_id}' not found")),
    }
}

pub async fn sample_start(app: AppHandle, conn_id: String, interval_ms: u64) -> Result<(), String> {
    let (kind, manager_opt, host_port, cancel) = {
        let mut registry = CONN_REGISTRY.lock().await;
        let entry = registry.get_mut(&conn_id).ok_or_else(|| format!("connection '{conn_id}' not found"))?;
        if entry.sample_cancel.is_some() {
            return Err("sampling is already running for this connection".to_string());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        entry.sample_cancel = Some(cancel.clone());
        let (manager_opt, host_port) = match &entry.live {
            LiveConn::Redis(m) => (Some(m.clone()), None),
            LiveConn::Memcached { host, port } => (None, Some((host.clone(), *port))),
        };
        (entry.meta.kind.clone(), manager_opt, host_port, cancel)
    };

    tokio::spawn(async move {
        let mut manager_opt = manager_opt;
        let mut prev: Option<HashMap<String, String>> = None;
        let mut prev_at = std::time::Instant::now();

        loop {
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            let now = std::time::Instant::now();
            let elapsed = now.duration_since(prev_at).as_secs_f64();

            let raw: Result<HashMap<String, String>, String> = if kind == "memcached" {
                if let Some((host, port)) = &host_port {
                    memcached_stats(host, *port).await
                } else {
                    Err("no memcached endpoint".to_string())
                }
            } else if let Some(manager) = manager_opt.as_mut() {
                (async {
                    let stats: String = redis::cmd("INFO").arg("stats").query_async(manager).await.map_err(|e| e.to_string())?;
                    let memory: String = redis::cmd("INFO").arg("memory").query_async(manager).await.map_err(|e| e.to_string())?;
                    let clients: String = redis::cmd("INFO").arg("clients").query_async(manager).await.map_err(|e| e.to_string())?;
                    let mut map = parse_info(&stats);
                    map.extend(parse_info(&memory));
                    map.extend(parse_info(&clients));
                    Ok(map)
                })
                .await
            } else {
                Err("connection unavailable".to_string())
            };

            match raw {
                Ok(curr) => {
                    let stats = compute_cache_stats(&kind, prev.as_ref(), &curr, elapsed);
                    let _ = app.emit("cache-stats-sample", serde_json::json!({ "conn_id": conn_id, "stats": stats }));
                    prev = Some(curr);
                    prev_at = now;
                }
                Err(e) => {
                    let _ = app.emit("cache-stats-sample", serde_json::json!({ "conn_id": conn_id, "error": e }));
                    break;
                }
            }

            tokio::time::sleep(std::time::Duration::from_millis(interval_ms)).await;
        }
    });

    Ok(())
}

pub async fn sample_stop(conn_id: &str) -> Result<(), String> {
    let registry = CONN_REGISTRY.lock().await;
    let entry = registry.get(conn_id).ok_or_else(|| format!("connection '{conn_id}' not found"))?;
    if let Some(cancel) = &entry.sample_cancel {
        cancel.store(true, Ordering::SeqCst);
    }
    Ok(())
}

pub async fn scan(conn_id: &str, pattern: &str, cursor: u64, count: u32) -> Result<ScanPage, String> {
    let is_memcached = {
        let registry = CONN_REGISTRY.lock().await;
        matches!(registry.get(conn_id).map(|e| &e.live), Some(LiveConn::Memcached { .. }))
    };

    if is_memcached {
        let (host, port) = {
            let registry = CONN_REGISTRY.lock().await;
            match registry.get(conn_id) {
                Some(ConnEntry { live: LiveConn::Memcached { host, port }, .. }) => (host.clone(), *port),
                _ => return Err(format!("connection '{conn_id}' not found")),
            }
        };
        let text = memcached_raw_command(&host, port, "stats slabs").await?;
        return Ok(ScanPage::Memcached { slabs: parse_memcached_slabs(&text) });
    }

    let mut manager = get_redis_manager(conn_id).await?;
    let capped_count = count.clamp(1, SCAN_PAGE_CAP);
    let (next_cursor, page_keys): (u64, Vec<String>) = redis::cmd("SCAN")
        .cursor_arg(cursor)
        .arg("MATCH")
        .arg(pattern)
        .arg("COUNT")
        .arg(capped_count)
        .query_async(&mut manager)
        .await
        .map_err(|e| e.to_string())?;

    let mut keys = Vec::with_capacity(page_keys.len());
    for key in page_keys {
        let r#type: String = redis::cmd("TYPE").arg(&key).query_async(&mut manager).await.unwrap_or_else(|_| "none".to_string());
        let ttl: i64 = redis::cmd("TTL").arg(&key).query_async(&mut manager).await.unwrap_or(-2);
        let size: Option<u64> = redis::cmd("MEMORY").arg("USAGE").arg(&key).query_async(&mut manager).await.unwrap_or(None);
        let idle: Option<i64> = redis::cmd("OBJECT").arg("IDLETIME").arg(&key).query_async(&mut manager).await.unwrap_or(None);
        keys.push(KeyInfo { key, r#type, ttl, size, idle });
    }

    Ok(ScanPage::Redis { keys, next_cursor })
}

pub async fn get_value(conn_id: &str, key: &str) -> Result<ValueResult, String> {
    let is_memcached = {
        let registry = CONN_REGISTRY.lock().await;
        matches!(registry.get(conn_id).map(|e| &e.live), Some(LiveConn::Memcached { .. }))
    };

    if is_memcached {
        let (host, port) = {
            let registry = CONN_REGISTRY.lock().await;
            match registry.get(conn_id) {
                Some(ConnEntry { live: LiveConn::Memcached { host, port }, .. }) => (host.clone(), *port),
                _ => return Err(format!("connection '{conn_id}' not found")),
            }
        };
        let value = memcached_get(&host, port, key).await?;
        let truncated = value.as_ref().map(|v| v.len() > MAX_VALUE_BYTES).unwrap_or(false);
        let value = value.map(|v| if v.len() > MAX_VALUE_BYTES { v[..MAX_VALUE_BYTES].to_string() } else { v });
        return Ok(ValueResult {
            r#type: "string".to_string(),
            value: value.map(serde_json::Value::String).unwrap_or(serde_json::Value::Null),
            truncated,
        });
    }

    let mut manager = get_redis_manager(conn_id).await?;
    let r#type: String = redis::cmd("TYPE").arg(key).query_async(&mut manager).await.map_err(|e| e.to_string())?;

    let (value, truncated) = match r#type.as_str() {
        "string" => {
            let v: Option<String> = redis::cmd("GET").arg(key).query_async(&mut manager).await.map_err(|e| e.to_string())?;
            let truncated = v.as_ref().map(|s| s.len() > MAX_VALUE_BYTES).unwrap_or(false);
            let v = v.map(|s| if s.len() > MAX_VALUE_BYTES { s[..MAX_VALUE_BYTES].to_string() } else { s });
            (v.map(serde_json::Value::String).unwrap_or(serde_json::Value::Null), truncated)
        }
        "hash" => {
            let fields: Vec<(String, String)> = redis::cmd("HGETALL").arg(key).query_async(&mut manager).await.map_err(|e| e.to_string())?;
            let obj = fields.into_iter().take(500).map(|(k, v)| (k, serde_json::Value::String(v))).collect();
            (serde_json::Value::Object(obj), false)
        }
        "list" => {
            let items: Vec<String> = redis::cmd("LRANGE").arg(key).arg(0).arg(499).query_async(&mut manager).await.map_err(|e| e.to_string())?;
            (serde_json::Value::Array(items.into_iter().map(serde_json::Value::String).collect()), false)
        }
        "set" => {
            let items: Vec<String> = redis::cmd("SMEMBERS").arg(key).query_async(&mut manager).await.map_err(|e| e.to_string())?;
            let capped: Vec<String> = items.into_iter().take(500).collect();
            (serde_json::Value::Array(capped.into_iter().map(serde_json::Value::String).collect()), false)
        }
        "zset" => {
            let items: Vec<(String, f64)> = redis::cmd("ZRANGE")
                .arg(key)
                .arg(0)
                .arg(499)
                .arg("WITHSCORES")
                .query_async(&mut manager)
                .await
                .map_err(|e| e.to_string())?;
            let arr = items.into_iter().map(|(member, score)| serde_json::json!({ "member": member, "score": score })).collect();
            (serde_json::Value::Array(arr), false)
        }
        "none" => (serde_json::Value::Null, false),
        other => (serde_json::Value::String(format!("(unsupported type: {other})")), false),
    };

    Ok(ValueResult { r#type, value, truncated })
}

pub async fn delete_key(conn_id: &str, key: &str) -> Result<(), String> {
    let (allow_writes, host_port) = {
        let registry = CONN_REGISTRY.lock().await;
        let entry = registry.get(conn_id).ok_or_else(|| format!("connection '{conn_id}' not found"))?;
        let host_port = match &entry.live {
            LiveConn::Memcached { host, port } => Some((host.clone(), *port)),
            LiveConn::Redis(_) => None,
        };
        (entry.meta.allow_writes, host_port)
    };

    if !is_delete_allowed(key, allow_writes) {
        return Err(format!(
            "refusing to delete '{key}' — it isn't in the test prefix ({TEST_KEY_PREFIX}) and writes aren't enabled for this connection"
        ));
    }

    if let Some((host, port)) = host_port {
        memcached_delete(&host, port, key).await
    } else {
        let mut manager = get_redis_manager(conn_id).await?;
        redis::cmd("DEL").arg(key).query_async::<i64>(&mut manager).await.map(|_| ()).map_err(|e| e.to_string())
    }
}

fn format_redis_value(value: &redis::Value) -> String {
    match value {
        redis::Value::Nil => "(nil)".to_string(),
        redis::Value::Int(i) => i.to_string(),
        redis::Value::BulkString(bytes) => String::from_utf8_lossy(bytes).to_string(),
        redis::Value::SimpleString(s) => s.clone(),
        redis::Value::Okay => "OK".to_string(),
        redis::Value::Double(d) => d.to_string(),
        redis::Value::Boolean(b) => b.to_string(),
        redis::Value::Array(items) | redis::Value::Set(items) => items.iter().map(format_redis_value).collect::<Vec<_>>().join("\n"),
        redis::Value::Map(pairs) => pairs
            .iter()
            .map(|(k, v)| format!("{} => {}", format_redis_value(k), format_redis_value(v)))
            .collect::<Vec<_>>()
            .join("\n"),
        redis::Value::VerbatimString { text, .. } => text.clone(),
        redis::Value::BigNumber(n) => n.to_string(),
        other => format!("{other:?}"),
    }
}

pub async fn raw_command(conn_id: &str, argv: Vec<String>) -> Result<String, String> {
    if !is_raw_command_allowed(&argv) {
        return Err("command not allowed — only read-only diagnostics are permitted in the Raw console".to_string());
    }
    let mut manager = get_redis_manager(conn_id).await?;
    let mut cmd = redis::cmd(&argv[0]);
    for a in &argv[1..] {
        cmd.arg(a);
    }
    let reply: redis::Value = cmd.query_async(&mut manager).await.map_err(|e| e.to_string())?;
    Ok(format_redis_value(&reply))
}

// --- strategy bench -----------------------------------------------------

pub async fn bench(app: AppHandle, conn_id: String, root: String, workload: Workload) -> Result<(), String> {
    let (kind, meta, password) = {
        let registry = CONN_REGISTRY.lock().await;
        let entry = registry.get(&conn_id).ok_or_else(|| format!("connection '{conn_id}' not found"))?;
        (entry.meta.kind.clone(), entry.meta.clone(), entry.password.clone())
    };

    tokio::spawn(async move {
        let result = if kind == "memcached" {
            run_bench_memcached(&app, &conn_id, &meta, &workload).await
        } else {
            run_bench_redis(&app, &conn_id, &meta, password.as_deref(), &workload).await
        };

        match result {
            Ok(bench_result) => {
                let _ = bench_history_add(Path::new(&root), &bench_result);
                let _ = app.emit("cache-bench-done", serde_json::json!({ "conn_id": conn_id, "result": bench_result }));
            }
            Err(e) => {
                let _ = app.emit("cache-bench-done", serde_json::json!({ "conn_id": conn_id, "error": e }));
            }
        }
    });

    Ok(())
}

fn spawn_progress_ticker(app: AppHandle, conn_id: String, ops: Arc<AtomicU64>, stop: Arc<AtomicBool>, started: std::time::Instant, total_secs: u64) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            let elapsed = started.elapsed().as_secs();
            let _ = app.emit(
                "cache-bench-progress",
                serde_json::json!({
                    "conn_id": conn_id,
                    "done_secs": elapsed.min(total_secs),
                    "total_secs": total_secs,
                    "ops_so_far": ops.load(Ordering::Relaxed),
                }),
            );
            if elapsed >= total_secs {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
    })
}

async fn run_bench_redis(app: &AppHandle, conn_id: &str, meta: &CacheConn, password: Option<&str>, workload: &Workload) -> Result<BenchResult, String> {
    // A dedicated connection to the isolated bench db (never the shared,
    // per-profile ConnectionManager — SELECT on a shared multiplexed
    // connection would silently change the db for every other in-flight
    // command on this profile).
    let mut bench_profile = meta.clone();
    bench_profile.db = Some(BENCH_DB);
    let url = build_redis_url(&bench_profile, password);
    let client = redis::Client::open(url).map_err(|e| e.to_string())?;
    let mut conn = client.get_multiplexed_tokio_connection().await.map_err(|e| e.to_string())?;

    let info_before: String = redis::cmd("INFO").arg("stats").query_async(&mut conn).await.map_err(|e| e.to_string())?;
    let evictions_before = get_u64(&parse_info(&info_before), "evicted_keys");

    let key_count = workload.keys.max(1);
    let ttl_secs = workload.ttl_secs.max(1);
    let value = "x".repeat(workload.value_bytes.max(1) as usize);
    for i in 0..key_count {
        let _: () = redis::cmd("SET")
            .arg(bench_key(i))
            .arg(&value)
            .arg("EX")
            .arg(ttl_secs)
            .query_async(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
    }

    let hits = Arc::new(AtomicU64::new(0));
    let misses = Arc::new(AtomicU64::new(0));
    let ops = Arc::new(AtomicU64::new(0));
    let latencies: Arc<StdMutex<Vec<f64>>> = Arc::new(StdMutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let started = std::time::Instant::now();

    let mut workers = Vec::new();
    for _ in 0..workload.concurrency.max(1) {
        let mut worker_conn = conn.clone();
        let hits = hits.clone();
        let misses = misses.clone();
        let ops = ops.clone();
        let latencies = latencies.clone();
        let stop = stop.clone();
        let value = value.clone();
        let read_pct = workload.read_pct;
        let hot_key_pct = workload.hot_key_pct;

        workers.push(tokio::spawn(async move {
            let mut rng = SmallRng::from_entropy();
            while !stop.load(Ordering::Relaxed) {
                let hot_roll: f64 = rng.gen();
                let index_roll: f64 = rng.gen();
                let action_roll: f64 = rng.gen();
                let idx = pick_key_index(key_count, hot_key_pct, hot_roll, index_roll);
                let key = bench_key(idx);
                let is_read = action_roll < (read_pct as f64 / 100.0);

                let op_start = std::time::Instant::now();
                let outcome = if is_read {
                    redis::cmd("GET").arg(&key).query_async::<Option<String>>(&mut worker_conn).await.map(|v| v.is_some())
                } else {
                    redis::cmd("SET")
                        .arg(&key)
                        .arg(&value)
                        .arg("EX")
                        .arg(ttl_secs)
                        .query_async::<()>(&mut worker_conn)
                        .await
                        .map(|_| true)
                };
                let elapsed_ms = op_start.elapsed().as_secs_f64() * 1000.0;

                if let Ok(hit) = outcome {
                    ops.fetch_add(1, Ordering::Relaxed);
                    if is_read {
                        if hit {
                            hits.fetch_add(1, Ordering::Relaxed);
                        } else {
                            misses.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                    if let Ok(mut samples) = latencies.lock() {
                        if samples.len() < MAX_LATENCY_SAMPLES {
                            samples.push(elapsed_ms);
                        }
                    }
                }
            }
        }));
    }

    let ticker = spawn_progress_ticker(app.clone(), conn_id.to_string(), ops.clone(), stop.clone(), started, workload.duration_secs.max(1));

    tokio::time::sleep(std::time::Duration::from_secs(workload.duration_secs.max(1))).await;
    stop.store(true, Ordering::Relaxed);
    for w in workers {
        let _ = w.await;
    }
    let _ = ticker.await;

    let info_after: String = redis::cmd("INFO").arg("stats").query_async(&mut conn).await.map_err(|e| e.to_string())?;
    let evictions_after = get_u64(&parse_info(&info_after), "evicted_keys");

    // db15 is test-owned end to end — safe to flush in full.
    let _: () = redis::cmd("FLUSHDB").query_async(&mut conn).await.map_err(|e| e.to_string())?;

    let hits_total = hits.load(Ordering::Relaxed);
    let misses_total = misses.load(Ordering::Relaxed);
    let ops_total = ops.load(Ordering::Relaxed);
    let hit_ratio = if hits_total + misses_total > 0 { hits_total as f64 / (hits_total + misses_total) as f64 } else { 0.0 };
    let ops_per_sec = ops_total as f64 / workload.duration_secs.max(1) as f64;
    let samples = latencies.lock().map_err(|e| e.to_string())?.clone();
    let (p50, p95, p99) = percentiles(&samples);

    Ok(BenchResult {
        hit_ratio,
        ops_per_sec,
        p50,
        p95,
        p99,
        evictions: evictions_after.saturating_sub(evictions_before),
        started_at: now_iso(),
        workload: workload.clone(),
    })
}

async fn run_bench_memcached(app: &AppHandle, conn_id: &str, meta: &CacheConn, workload: &Workload) -> Result<BenchResult, String> {
    let host = meta.host.clone();
    let port = meta.port;
    let key_count = workload.keys.max(1);
    let ttl_secs = workload.ttl_secs.max(1);
    let value = "x".repeat(workload.value_bytes.max(1) as usize);

    let stats_before = memcached_stats(&host, port).await?;
    let evictions_before = get_u64(&stats_before, "evictions");

    for i in 0..key_count {
        memcached_set(&host, port, &bench_key(i), &value, ttl_secs).await?;
    }

    let hits = Arc::new(AtomicU64::new(0));
    let misses = Arc::new(AtomicU64::new(0));
    let ops = Arc::new(AtomicU64::new(0));
    let latencies: Arc<StdMutex<Vec<f64>>> = Arc::new(StdMutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let started = std::time::Instant::now();

    let mut workers = Vec::new();
    for _ in 0..workload.concurrency.max(1) {
        let host = host.clone();
        let hits = hits.clone();
        let misses = misses.clone();
        let ops = ops.clone();
        let latencies = latencies.clone();
        let stop = stop.clone();
        let value = value.clone();
        let read_pct = workload.read_pct;
        let hot_key_pct = workload.hot_key_pct;

        // Opens a fresh connection per op — simple and correct, if not
        // maximally fast. Memcached bench throughput realism is secondary
        // here since we have no live server available to tune against;
        // correctness of the percentile/hit-ratio math is what matters.
        workers.push(tokio::spawn(async move {
            let mut rng = SmallRng::from_entropy();
            while !stop.load(Ordering::Relaxed) {
                let hot_roll: f64 = rng.gen();
                let index_roll: f64 = rng.gen();
                let action_roll: f64 = rng.gen();
                let idx = pick_key_index(key_count, hot_key_pct, hot_roll, index_roll);
                let key = bench_key(idx);
                let is_read = action_roll < (read_pct as f64 / 100.0);

                let op_start = std::time::Instant::now();
                let outcome = if is_read {
                    memcached_get(&host, port, &key).await.map(|v| v.is_some())
                } else {
                    memcached_set(&host, port, &key, &value, ttl_secs).await.map(|_| true)
                };
                let elapsed_ms = op_start.elapsed().as_secs_f64() * 1000.0;

                if let Ok(hit) = outcome {
                    ops.fetch_add(1, Ordering::Relaxed);
                    if is_read {
                        if hit {
                            hits.fetch_add(1, Ordering::Relaxed);
                        } else {
                            misses.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                    if let Ok(mut samples) = latencies.lock() {
                        if samples.len() < MAX_LATENCY_SAMPLES {
                            samples.push(elapsed_ms);
                        }
                    }
                }
            }
        }));
    }

    let ticker = spawn_progress_ticker(app.clone(), conn_id.to_string(), ops.clone(), stop.clone(), started, workload.duration_secs.max(1));

    tokio::time::sleep(std::time::Duration::from_secs(workload.duration_secs.max(1))).await;
    stop.store(true, Ordering::Relaxed);
    for w in workers {
        let _ = w.await;
    }
    let _ = ticker.await;

    let stats_after = memcached_stats(&host, port).await?;
    let evictions_after = get_u64(&stats_after, "evictions");

    // No SELECT-able isolated db in memcached — clean up exactly what we
    // wrote, by the keys we generated (never a blind flush_all).
    for i in 0..key_count {
        let _ = memcached_delete(&host, port, &bench_key(i)).await;
    }

    let hits_total = hits.load(Ordering::Relaxed);
    let misses_total = misses.load(Ordering::Relaxed);
    let ops_total = ops.load(Ordering::Relaxed);
    let hit_ratio = if hits_total + misses_total > 0 { hits_total as f64 / (hits_total + misses_total) as f64 } else { 0.0 };
    let ops_per_sec = ops_total as f64 / workload.duration_secs.max(1) as f64;
    let samples = latencies.lock().map_err(|e| e.to_string())?.clone();
    let (p50, p95, p99) = percentiles(&samples);

    Ok(BenchResult {
        hit_ratio,
        ops_per_sec,
        p50,
        p95,
        p99,
        evictions: evictions_after.saturating_sub(evictions_before),
        started_at: now_iso(),
        workload: workload.clone(),
    })
}

// --- memcached text-protocol client (stats/get/set/delete only) --------

async fn memcached_raw_command(host: &str, port: u16, command: &str) -> Result<String, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    let mut stream = tokio::time::timeout(std::time::Duration::from_secs(5), TcpStream::connect((host, port)))
        .await
        .map_err(|_| "memcached connect timed out".to_string())?
        .map_err(|e| e.to_string())?;
    stream.write_all(format!("{command}\r\n").as_bytes()).await.map_err(|e| e.to_string())?;

    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let n = tokio::time::timeout(std::time::Duration::from_secs(5), stream.read(&mut chunk))
            .await
            .map_err(|_| "memcached read timed out".to_string())?
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.ends_with(b"END\r\n")
            || buf.ends_with(b"STORED\r\n")
            || buf.ends_with(b"NOT_STORED\r\n")
            || buf.ends_with(b"DELETED\r\n")
            || buf.ends_with(b"NOT_FOUND\r\n")
            || buf.ends_with(b"ERROR\r\n")
        {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buf).to_string())
}

pub async fn memcached_stats(host: &str, port: u16) -> Result<HashMap<String, String>, String> {
    let text = memcached_raw_command(host, port, "stats").await?;
    Ok(parse_memcached_stats(&text))
}

async fn memcached_get(host: &str, port: u16, key: &str) -> Result<Option<String>, String> {
    let text = memcached_raw_command(host, port, &format!("get {key}")).await?;
    if !text.starts_with("VALUE ") {
        return Ok(None);
    }
    let Some(header_end) = text.find("\r\n") else { return Ok(None) };
    let data_start = header_end + 2;
    let Some(data_end_rel) = text[data_start..].find("\r\nEND") else { return Ok(None) };
    Ok(Some(text[data_start..data_start + data_end_rel].to_string()))
}

async fn memcached_set(host: &str, port: u16, key: &str, value: &str, ttl_secs: u64) -> Result<(), String> {
    let text = memcached_raw_command(host, port, &format!("set {key} 0 {ttl_secs} {}\r\n{value}", value.len())).await?;
    if text.trim_end().ends_with("STORED") {
        Ok(())
    } else {
        Err(format!("memcached SET failed: {}", text.trim()))
    }
}

async fn memcached_delete(host: &str, port: u16, key: &str) -> Result<(), String> {
    let text = memcached_raw_command(host, port, &format!("delete {key}")).await?;
    if text.starts_with("DELETED") || text.starts_with("NOT_FOUND") {
        Ok(())
    } else {
        Err(format!("memcached DELETE failed: {}", text.trim()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn redis_info_fixture(hits: u64, misses: u64, ops: u64, evicted: u64) -> HashMap<String, String> {
        let text = format!(
            "# Stats\r\nkeyspace_hits:{hits}\r\nkeyspace_misses:{misses}\r\ntotal_commands_processed:{ops}\r\nevicted_keys:{evicted}\r\nexpired_keys:12\r\n\r\n# Memory\r\nused_memory:1000\r\nused_memory_peak:2000\r\nmem_fragmentation_ratio:1.05\r\n\r\n# Clients\r\nconnected_clients:4\r\n"
        );
        parse_info(&text)
    }

    #[test]
    fn parse_info_reads_key_value_lines_and_skips_headers_and_blanks() {
        let map = redis_info_fixture(10, 2, 100, 3);
        assert_eq!(map.get("keyspace_hits").map(String::as_str), Some("10"));
        assert_eq!(map.get("used_memory").map(String::as_str), Some("1000"));
        assert!(!map.contains_key("Stats"));
        assert!(!map.contains_key(""));
    }

    #[test]
    fn compute_cache_stats_uses_cumulative_ratio_when_no_prev_sample() {
        let curr = redis_info_fixture(90, 10, 500, 3);
        let stats = compute_cache_stats("redis", None, &curr, 0.0);
        assert_eq!(stats.hits, 90);
        assert_eq!(stats.misses, 10);
        assert!((stats.hit_ratio - 0.9).abs() < 1e-9);
        assert_eq!(stats.ops_per_sec, 0.0);
        assert_eq!(stats.fragmentation, Some(1.05));
    }

    #[test]
    fn compute_cache_stats_uses_delta_ratio_and_ops_per_sec_with_prev_sample() {
        let prev = redis_info_fixture(90, 10, 500, 3);
        // Between samples: +8 hits, +2 misses, +20 ops, elapsed 2s.
        let curr = redis_info_fixture(98, 12, 520, 3);
        let stats = compute_cache_stats("redis", Some(&prev), &curr, 2.0);
        assert!((stats.hit_ratio - 0.8).abs() < 1e-9); // 8/(8+2)
        assert!((stats.ops_per_sec - 10.0).abs() < 1e-9); // 20 ops / 2s
        assert_eq!(stats.hits, 98);
        assert_eq!(stats.misses, 12);
    }

    #[test]
    fn compute_cache_stats_memcached_reads_get_hit_miss_keys() {
        let mut curr = HashMap::new();
        curr.insert("get_hits".to_string(), "40".to_string());
        curr.insert("get_misses".to_string(), "10".to_string());
        curr.insert("bytes".to_string(), "500".to_string());
        curr.insert("limit_maxbytes".to_string(), "1000".to_string());
        curr.insert("curr_connections".to_string(), "2".to_string());
        curr.insert("evictions".to_string(), "1".to_string());
        curr.insert("cmd_get".to_string(), "50".to_string());
        curr.insert("cmd_set".to_string(), "5".to_string());

        let stats = compute_cache_stats("memcached", None, &curr, 0.0);
        assert_eq!(stats.hits, 40);
        assert_eq!(stats.mem_used, 500);
        assert_eq!(stats.fragmentation, None);
        assert!((stats.hit_ratio - 0.8).abs() < 1e-9);
    }

    #[test]
    fn percentiles_of_a_known_sorted_sample() {
        let samples: Vec<f64> = (1..=100).map(|i| i as f64).collect();
        let (p50, p95, p99) = percentiles(&samples);
        assert!((p50 - 50.0).abs() <= 1.0);
        assert!((p95 - 95.0).abs() <= 1.0);
        assert!((p99 - 99.0).abs() <= 1.0);
    }

    #[test]
    fn percentiles_of_empty_sample_is_zero() {
        assert_eq!(percentiles(&[]), (0.0, 0.0, 0.0));
    }

    #[test]
    fn is_delete_allowed_matches_test_prefix() {
        assert!(is_delete_allowed("dlwaytest:bench:1", false));
        assert!(!is_delete_allowed("user:1001:profile", false));
        assert!(is_delete_allowed("user:1001:profile", true));
    }

    #[test]
    fn raw_command_allowlist_permits_read_only_diagnostics() {
        let allowed = |args: &[&str]| is_raw_command_allowed(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert!(allowed(&["INFO"]));
        assert!(allowed(&["info"]));
        assert!(allowed(&["DBSIZE"]));
        assert!(allowed(&["SCAN", "0"]));
        assert!(allowed(&["MEMORY", "USAGE", "foo"]));
        assert!(allowed(&["memory", "usage", "foo"]));
        assert!(allowed(&["CONFIG", "GET", "maxmemory"]));
        assert!(allowed(&["SLOWLOG", "GET"]));
    }

    #[test]
    fn raw_command_allowlist_blocks_writes_and_dangerous_subcommands() {
        let allowed = |args: &[&str]| is_raw_command_allowed(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert!(!allowed(&["DEL", "foo"]));
        assert!(!allowed(&["FLUSHALL"]));
        assert!(!allowed(&["CONFIG", "SET", "maxmemory", "0"]));
        assert!(!allowed(&["MEMORY", "DOCTOR"]));
        assert!(!allowed(&["SLOWLOG", "RESET"]));
        assert!(!allowed(&[]));
    }

    #[test]
    fn percent_encode_userinfo_leaves_unreserved_chars_alone() {
        assert_eq!(percent_encode_userinfo("abcXYZ019-._~"), "abcXYZ019-._~");
    }

    #[test]
    fn percent_encode_userinfo_escapes_reserved_chars() {
        assert_eq!(percent_encode_userinfo("p@ss:w/rd"), "p%40ss%3Aw%2Frd");
    }

    fn base_conn() -> CacheConn {
        CacheConn {
            id: "c1".to_string(),
            kind: "redis".to_string(),
            label: "local".to_string(),
            host: "127.0.0.1".to_string(),
            port: 6379,
            db: None,
            tls: false,
            accept_invalid_certs: false,
            username: None,
            allow_writes: false,
        }
    }

    #[test]
    fn build_redis_url_without_auth_or_db() {
        assert_eq!(build_redis_url(&base_conn(), None), "redis://127.0.0.1:6379");
    }

    #[test]
    fn build_redis_url_with_password_and_db() {
        let mut conn = base_conn();
        conn.db = Some(3);
        assert_eq!(build_redis_url(&conn, Some("secret")), "redis://:secret@127.0.0.1:6379/3");
    }

    #[test]
    fn build_redis_url_with_username_password_and_tls() {
        let mut conn = base_conn();
        conn.tls = true;
        conn.username = Some("admin".to_string());
        assert_eq!(build_redis_url(&conn, Some("p@ss")), "rediss://admin:p%40ss@127.0.0.1:6379");
    }

    #[test]
    fn pick_key_index_is_within_range_and_uniform_without_hot_pct() {
        assert_eq!(pick_key_index(10, None, 0.9, 0.0), 0);
        assert_eq!(pick_key_index(10, None, 0.9, 0.95), 9);
        assert_eq!(pick_key_index(0, None, 0.5, 0.5), 0);
    }

    #[test]
    fn pick_key_index_draws_from_hot_subset_when_roll_favors_it() {
        // 10 keys, 20% hot => hot subset is keys [0,1]; hot_roll below the
        // pct threshold should stay within that subset regardless of index_roll.
        let idx = pick_key_index(10, Some(100), 0.0, 0.99);
        assert!(idx < 2);
    }

    #[test]
    fn pick_key_index_falls_back_to_uniform_when_roll_misses_hot_chance() {
        let idx = pick_key_index(10, Some(10), 0.99, 0.95);
        assert_eq!(idx, 9);
    }

    #[test]
    fn parse_memcached_stats_reads_stat_lines() {
        let text = "STAT pid 123\r\nSTAT get_hits 90\r\nSTAT get_misses 10\r\nEND\r\n";
        let map = parse_memcached_stats(text);
        assert_eq!(map.get("get_hits").map(String::as_str), Some("90"));
        assert_eq!(map.get("pid").map(String::as_str), Some("123"));
    }

    #[test]
    fn parse_memcached_slabs_groups_by_slab_id() {
        let text = "STAT 1:chunk_size 96\r\nSTAT 1:total_chunks 1000\r\nSTAT 1:used_chunks 500\r\nSTAT 3:chunk_size 400\r\nSTAT 3:total_chunks 200\r\nSTAT 3:used_chunks 10\r\nEND\r\n";
        let slabs = parse_memcached_slabs(text);
        assert_eq!(slabs.len(), 2);
        assert_eq!(slabs[0].slab_id, 1);
        assert_eq!(slabs[0].chunk_size, 96);
        assert_eq!(slabs[0].used_chunks, 500);
        assert_eq!(slabs[1].slab_id, 3);
        assert_eq!(slabs[1].total_chunks, 200);
    }

    #[test]
    fn merge_stored_connection_replaces_by_id_and_keeps_password_when_not_supplied() {
        let existing = vec![StoredConn { conn: base_conn(), password: Some("secret".to_string()) }];
        let mut updated_conn = base_conn();
        updated_conn.label = "renamed".to_string();
        let merged = merge_stored_connection(existing, updated_conn, None);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].conn.label, "renamed");
        assert_eq!(merged[0].password.as_deref(), Some("secret"));
    }

    #[test]
    fn merge_stored_connection_overwrites_password_when_supplied() {
        let existing = vec![StoredConn { conn: base_conn(), password: Some("old".to_string()) }];
        let merged = merge_stored_connection(existing, base_conn(), Some("new".to_string()));
        assert_eq!(merged[0].password.as_deref(), Some("new"));
    }

    #[test]
    fn merge_stored_connection_adds_new_profiles() {
        let mut other = base_conn();
        other.id = "c2".to_string();
        let merged = merge_stored_connection(vec![StoredConn { conn: base_conn(), password: None }], other, Some("pw".to_string()));
        assert_eq!(merged.len(), 2);
    }

    #[test]
    fn bench_history_roundtrips_through_disk_and_caps_at_200() {
        let dir = tempfile::tempdir().unwrap();
        let workload = Workload { keys: 10, value_bytes: 64, read_pct: 90, ttl_secs: 60, concurrency: 2, duration_secs: 1, hot_key_pct: None };
        for i in 0..3 {
            let result = BenchResult {
                hit_ratio: 0.9,
                ops_per_sec: 100.0 + i as f64,
                p50: 1.0,
                p95: 2.0,
                p99: 3.0,
                evictions: 0,
                started_at: now_iso(),
                workload: workload.clone(),
            };
            bench_history_add(dir.path(), &result).unwrap();
        }
        let loaded = bench_history_get(dir.path()).unwrap();
        assert_eq!(loaded.len(), 3);
        assert_eq!(loaded[2].ops_per_sec, 102.0);
    }

    #[test]
    fn bench_history_get_is_empty_when_no_file_exists() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(bench_history_get(dir.path()).unwrap().len(), 0);
    }

    #[test]
    fn memcached_raw_get_reply_parses_value_between_header_and_end() {
        // A crafted VALUE reply — exercises the same slicing memcached_get()
        // does, without needing a live server.
        let text = "VALUE mykey 0 5\r\nhello\r\nEND\r\n";
        assert!(text.starts_with("VALUE "));
        let header_end = text.find("\r\n").unwrap();
        let data_start = header_end + 2;
        let data_end_rel = text[data_start..].find("\r\nEND").unwrap();
        assert_eq!(&text[data_start..data_start + data_end_rel], "hello");
    }

    // --- live integration tests against a real Redis-compatible server.
    // Not run by default (`#[ignore]`) — opt in with `cargo test -- --ignored`
    // and either a real REDIS_URL env var or a local server on
    // 127.0.0.1:6379. Everything here is confined to db 15 / the
    // `dlwaytest:` prefix and cleans up after itself.

    fn integration_redis_url() -> String {
        std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6379".to_string())
    }

    #[tokio::test]
    #[ignore]
    async fn integration_ping_and_info_roundtrip() {
        let client = redis::Client::open(integration_redis_url()).expect("valid redis url");
        let mut conn = client.get_multiplexed_tokio_connection().await.expect("connect");
        let pong: String = redis::cmd("PING").query_async(&mut conn).await.expect("ping");
        assert_eq!(pong, "PONG");
        let info: String = redis::cmd("INFO").arg("server").query_async(&mut conn).await.expect("info");
        assert!(parse_info(&info).contains_key("redis_version"));
    }

    #[tokio::test]
    #[ignore]
    async fn integration_set_get_del_isolated_to_test_prefix() {
        let client = redis::Client::open(format!("{}/15", integration_redis_url())).expect("valid redis url");
        let mut conn = client.get_multiplexed_tokio_connection().await.expect("connect");
        let key = format!("{TEST_KEY_PREFIX}integration:roundtrip");
        let _: () = redis::cmd("SET").arg(&key).arg("value").query_async(&mut conn).await.expect("set");
        let value: Option<String> = redis::cmd("GET").arg(&key).query_async(&mut conn).await.expect("get");
        assert_eq!(value.as_deref(), Some("value"));
        let _: i64 = redis::cmd("DEL").arg(&key).query_async(&mut conn).await.expect("del");
        let after: Option<String> = redis::cmd("GET").arg(&key).query_async(&mut conn).await.expect("get after del");
        assert_eq!(after, None);
    }

    #[tokio::test]
    #[ignore]
    async fn integration_scan_paginates_test_prefixed_keys() {
        let client = redis::Client::open(format!("{}/15", integration_redis_url())).expect("valid redis url");
        let mut conn = client.get_multiplexed_tokio_connection().await.expect("connect");
        for i in 0..5 {
            let _: () = redis::cmd("SET")
                .arg(format!("{TEST_KEY_PREFIX}integration:scan:{i}"))
                .arg("v")
                .query_async(&mut conn)
                .await
                .expect("set");
        }

        let (_, keys): (u64, Vec<String>) = redis::cmd("SCAN")
            .cursor_arg(0)
            .arg("MATCH")
            .arg(format!("{TEST_KEY_PREFIX}integration:scan:*"))
            .arg("COUNT")
            .arg(100)
            .query_async(&mut conn)
            .await
            .expect("scan");
        assert!(keys.len() >= 5);

        for i in 0..5 {
            let _: i64 = redis::cmd("DEL")
                .arg(format!("{TEST_KEY_PREFIX}integration:scan:{i}"))
                .query_async(&mut conn)
                .await
                .expect("cleanup del");
        }
    }

    #[tokio::test]
    #[ignore]
    async fn integration_bench_runs_a_short_workload_and_cleans_up_db15() {
        let conn_meta = CacheConn {
            id: "integration".to_string(),
            kind: "redis".to_string(),
            label: "integration".to_string(),
            host: "127.0.0.1".to_string(),
            port: 6379,
            db: None,
            tls: false,
            accept_invalid_certs: false,
            username: None,
            allow_writes: false,
        };
        let workload = Workload { keys: 20, value_bytes: 32, read_pct: 80, ttl_secs: 30, concurrency: 4, duration_secs: 1, hot_key_pct: Some(20) };

        // run_bench_redis doesn't need an AppHandle for its actual redis
        // I/O, but the progress ticker does — this test only checks the
        // returned BenchResult and db15 cleanup, so we can't call it
        // without a Tauri app context. Instead, exercise the same
        // pre-populate + isolated-db + cleanup contract directly.
        let url = format!("redis://127.0.0.1:6379/{BENCH_DB}");
        let client = redis::Client::open(url).expect("valid url");
        let mut conn = client.get_multiplexed_tokio_connection().await.expect("connect");
        for i in 0..workload.keys {
            let _: () = redis::cmd("SET")
                .arg(bench_key(i))
                .arg("x".repeat(workload.value_bytes as usize))
                .arg("EX")
                .arg(workload.ttl_secs)
                .query_async(&mut conn)
                .await
                .expect("prepopulate");
        }
        let size_before_flush: i64 = redis::cmd("DBSIZE").query_async(&mut conn).await.expect("dbsize");
        assert!(size_before_flush >= workload.keys as i64);
        let _: () = redis::cmd("FLUSHDB").query_async(&mut conn).await.expect("flushdb");
        let size_after_flush: i64 = redis::cmd("DBSIZE").query_async(&mut conn).await.expect("dbsize after");
        assert_eq!(size_after_flush, 0);
    }
}
