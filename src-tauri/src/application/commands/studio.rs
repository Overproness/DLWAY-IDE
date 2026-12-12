//! Commands the Studio modules call: project files (`fsx_*`), secrets (`secret_*`) and network access
//! (`egress_*`). The logic is in `domain/studio`; see docs/mvs/03-native-seams.md.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use tauri::State;

use crate::domain::studio::egress::{Head, Request as EgressRequest};
use crate::domain::studio::fsx::{Entry, Stat};
use crate::domain::studio::records::{Opened, Row, RowKey};
use crate::domain::studio::StudioHost;

// ── Files ───────────────────────────────────────────────────────────────────

/// Adds a folder the IDE opened (or the person picked) to the folders the Studio may read and write.
#[tauri::command]
pub fn fsx_allow(app: tauri::AppHandle, host: State<'_, StudioHost>, root: String) -> Result<(), String> {
    host.fsx.allow(&root)?;
    // The page may also read the folder's files through the asset protocol, as a Blob the browser keeps rather than
    // bytes copied into the page (docs/native-port/03 step 2). Nothing beyond what fsx already allows.
    if let Ok(full) = host.fsx.resolve(&root) {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_directory(full, true);
    }
    Ok(())
}

/// Adds one file the person picked in an Open or Save dialog.
#[tauri::command]
pub fn fsx_allow_file(app: tauri::AppHandle, host: State<'_, StudioHost>, path: String) -> Result<(), String> {
    host.fsx.allow_file(&path)?;
    if let Ok(full) = host.fsx.resolve(&path) {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(full);
    }
    Ok(())
}

#[tauri::command]
pub fn fsx_stat(host: State<'_, StudioHost>, path: String) -> Result<Stat, String> {
    host.fsx.stat(&path)
}

#[tauri::command]
pub fn fsx_list(host: State<'_, StudioHost>, path: String) -> Result<Vec<Entry>, String> {
    host.fsx.list(&path)
}

/// The bytes go back raw, not as a JSON array.
#[tauri::command]
pub fn fsx_read(host: State<'_, StudioHost>, path: String, offset: Option<u64>, length: Option<u64>) -> Result<Response, String> {
    host.fsx.read(&path, offset.unwrap_or(0), length).map(Response::new)
}

#[tauri::command]
pub fn fsx_mkdir(host: State<'_, StudioHost>, path: String) -> Result<(), String> {
    host.fsx.mkdir(&path)
}

#[tauri::command]
pub fn fsx_remove(host: State<'_, StudioHost>, path: String, recursive: Option<bool>) -> Result<(), String> {
    host.fsx.remove(&path, recursive.unwrap_or(false))
}

#[tauri::command]
pub fn fsx_write_open(host: State<'_, StudioHost>, path: String, keep_existing: Option<bool>) -> Result<u64, String> {
    host.fsx.write_open(&path, keep_existing.unwrap_or(false))
}

/// The body is the bytes; headers carry `x-session` and, optionally, `x-position`.
#[tauri::command]
pub fn fsx_write(host: State<'_, StudioHost>, request: Request<'_>) -> Result<(), String> {
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let session: u64 = header("x-session").and_then(|v| v.parse().ok()).ok_or_else(|| "InvalidStateError|The write has no session.".to_string())?;
    let position: Option<u64> = header("x-position").and_then(|v| v.parse().ok());
    match request.body() {
        InvokeBody::Raw(bytes) => host.fsx.write(session, position, bytes),
        InvokeBody::Json(_) => Err("TypeError|A write must send raw bytes.".to_string()),
    }
}

#[tauri::command]
pub fn fsx_write_truncate(host: State<'_, StudioHost>, session: u64, size: u64) -> Result<(), String> {
    host.fsx.write_truncate(session, size)
}

#[tauri::command]
pub fn fsx_write_close(host: State<'_, StudioHost>, session: u64) -> Result<(), String> {
    host.fsx.write_close(session)
}

#[tauri::command]
pub fn fsx_write_abort(host: State<'_, StudioHost>, session: u64) -> Result<(), String> {
    host.fsx.write_abort(session)
}

/// The Data Hub's content hash of a file (docs/native-port/03 step 9).
#[tauri::command]
pub async fn fsx_hash(host: State<'_, StudioHost>, path: String) -> Result<(String, u64), String> {
    let full = host.fsx.resolve(&path)?;
    tauri::async_runtime::spawn_blocking(move || crate::domain::studio::fsx::hash_file(&full)).await.map_err(|e| e.to_string())?
}

/// Copies a file into the store, hashing it on the way (docs/native-port/03 steps 2 and 9).
#[tauri::command]
pub async fn fsx_copy_hashed(host: State<'_, StudioHost>, from: String, to: String) -> Result<(String, u64), String> {
    let (source, target) = (host.fsx.resolve(&from)?, host.fsx.resolve(&to)?);
    tauri::async_runtime::spawn_blocking(move || crate::domain::studio::fsx::copy_hashed_paths(&source, &target)).await.map_err(|e| e.to_string())?
}

/// What the page needs to know of each picture the store holds, without reading it: size, SHA-256, and what kind of picture it is (docs/mvs/decisions.md D-33).
#[tauri::command]
pub async fn fsx_probe_images(host: State<'_, StudioHost>, paths: Vec<String>) -> Result<Vec<Option<crate::domain::studio::sync::ImageFact>>, String> {
    use crate::domain::studio::sync;
    // The paths are checked here (once for each folder); the hashing runs on its own threads.
    let resolved = sync::resolve_paths(&host.fsx, &paths);
    tauri::async_runtime::spawn_blocking(move || sync::probe_images(resolved)).await.map_err(|e| e.to_string())
}

/// What writing a portable project's files would do to its folder, and the copying of the pictures that come from the store (docs/mvs/decisions.md D-33).
#[tauri::command]
pub async fn fsx_sync_files(
    host: State<'_, StudioHost>,
    root: String,
    entries: Vec<crate::domain::studio::sync::SyncEntry>,
    recorded: HashMap<String, String>,
) -> Result<Vec<crate::domain::studio::sync::SyncOutcome>, String> {
    use crate::domain::studio::sync;
    let prepared = sync::prepare_sync(&host.fsx, &root, &entries)?;
    tauri::async_runtime::spawn_blocking(move || sync::sync_files(&prepared, &entries, &recorded)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn fsx_disk_free(host: State<'_, StudioHost>, path: String) -> Result<u64, String> {
    host.fsx.disk_free(&path)
}

// ── Secrets ─────────────────────────────────────────────────────────────────

/// Where secrets are kept on this computer: "keychain", or "file" on Linux without a Secret Service.
#[tauri::command]
pub fn secret_backend() -> &'static str {
    crate::domain::studio::secrets::SystemStore::new().backend()
}

#[tauri::command]
pub fn secret_set(host: State<'_, StudioHost>, name: String, value: String) -> Result<(), String> {
    host.secrets.set(&name, &value)
}

#[tauri::command]
pub fn secret_has(host: State<'_, StudioHost>, name: String) -> Result<bool, String> {
    host.secrets.has(&name)
}

#[tauri::command]
pub fn secret_delete(host: State<'_, StudioHost>, name: String) -> Result<(), String> {
    host.secrets.delete(&name)
}

// ── Network ─────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchArgs {
    pub method: Option<String>,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    /// The body as text; `body_base64` for bytes.
    pub body: Option<String>,
    pub body_base64: Option<String>,
    #[serde(default)]
    pub secret_headers: Vec<(String, String)>,
    #[serde(default)]
    pub local: bool,
    #[serde(default)]
    pub public_web: bool,
    pub max_bytes: Option<u64>,
    pub timeout_secs: Option<u64>,
}

impl FetchArgs {
    fn into_request(self) -> Result<EgressRequest, String> {
        use base64::Engine;
        let body = match (self.body, self.body_base64) {
            (Some(text), _) => Some(text.into_bytes()),
            (None, Some(b64)) => Some(base64::engine::general_purpose::STANDARD.decode(b64).map_err(|_| "The request body is not valid base64.".to_string())?),
            (None, None) => None,
        };
        Ok(EgressRequest {
            method: self.method.unwrap_or_else(|| "GET".to_string()),
            url: self.url,
            headers: self.headers,
            body,
            secret_headers: self.secret_headers,
            local: self.local,
            public_web: self.public_web,
            max_bytes: self.max_bytes,
            timeout_secs: self.timeout_secs,
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadOut {
    pub status: u16,
    pub status_text: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
}

impl From<&Head> for HeadOut {
    fn from(head: &Head) -> Self {
        HeadOut { status: head.status, status_text: head.status_text.clone(), url: head.url.clone(), headers: head.headers.clone() }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResult {
    #[serde(flatten)]
    pub head: HeadOut,
    /// The body, base64.
    pub body_base64: String,
}

/// A whole answer (JSON, text) in memory. Secrets named in `secretHeaders` are added here, never in the page.
#[tauri::command]
pub async fn egress_fetch(host: State<'_, StudioHost>, args: FetchArgs) -> Result<FetchResult, String> {
    use base64::Engine;
    let request = args.into_request()?;
    let (head, body) = host.egress.fetch_all(&request).await?;
    Ok(FetchResult { head: HeadOut::from(&head), body_base64: base64::engine::general_purpose::STANDARD.encode(body) })
}

/// A streamed answer: the head as a JSON message, each chunk of the body as a raw message, then `{"done":true}`.
#[tauri::command]
pub async fn egress_stream(host: State<'_, StudioHost>, args: FetchArgs, channel: Channel<InvokeResponseBody>) -> Result<(), String> {
    let request = args.into_request()?;
    host.egress
        .fetch(
            &request,
            |head| {
                let _ = channel.send(InvokeResponseBody::Json(serde_json::to_string(&HeadOut::from(head)).unwrap_or_default()));
            },
            |chunk| channel.send(InvokeResponseBody::Raw(chunk.to_vec())).is_ok(),
        )
        .await?;
    let _ = channel.send(InvokeResponseBody::Json("{\"done\":true}".to_string()));
    Ok(())
}

/// Adds a host the person configured (for example their AI provider's address) to the ones requests may reach.
#[tauri::command]
pub fn egress_allow_host(host: State<'_, StudioHost>, name: String) {
    host.egress.allow_host(&name);
}

fn downloads() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static DOWNLOADS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    DOWNLOADS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadResult {
    pub sha256: String,
    pub size: u64,
}

/// Downloads to a file inside an allowed folder. Progress is sent as `{"done":n,"total":n|null}` on the channel.
#[tauri::command]
pub async fn egress_download(
    host: State<'_, StudioHost>,
    id: String,
    args: FetchArgs,
    dest: String,
    resume: Option<bool>,
    progress: Channel<InvokeResponseBody>,
) -> Result<DownloadResult, String> {
    let request = args.into_request()?;
    let dest = host.fsx.resolve(&dest)?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("The download folder could not be made: {e}"))?;
    }
    let cancel = Arc::new(AtomicBool::new(false));
    downloads().lock().unwrap().insert(id.clone(), cancel.clone());
    let result = host
        .egress
        .download(
            &request,
            &dest,
            resume.unwrap_or(false),
            |done, total| {
                let total = total.map(|t| t.to_string()).unwrap_or_else(|| "null".to_string());
                let _ = progress.send(InvokeResponseBody::Json(format!("{{\"done\":{done},\"total\":{total}}}")));
            },
            &cancel,
        )
        .await;
    downloads().lock().unwrap().remove(&id);
    result.map(|d| DownloadResult { sha256: d.sha256, size: d.size })
}

#[tauri::command]
pub fn egress_cancel(id: String) {
    if let Some(flag) = downloads().lock().unwrap().get(&id) {
        flag.store(true, Ordering::Relaxed);
    }
}

// ── Databases ───────────────────────────────────────────────────────────────

#[cfg(feature = "module-db-optimizer")]
use crate::domain::studio::db::{DbConfig, QueryResult, TestResult};

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub async fn db_test(host: State<'_, StudioHost>, id: String, config: DbConfig) -> Result<TestResult, String> {
    host.databases.test(&id, &config).await
}

/// One read query (SELECT, WITH, VALUES, TABLE) in a read-only transaction, with a row cap and a time limit.
#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub async fn db_query(host: State<'_, StudioHost>, id: String, config: DbConfig, sql: String, limit: Option<u32>, offset: Option<u32>, timeout_ms: Option<u64>) -> Result<QueryResult, String> {
    host.databases.query(&id, &config, &sql, limit.unwrap_or(1000), offset.unwrap_or(0), timeout_ms.unwrap_or(30_000)).await
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub async fn db_forget(host: State<'_, StudioHost>, id: String) -> Result<(), String> {
    host.databases.forget(&id);
    Ok(())
}

#[cfg(not(feature = "module-db-optimizer"))]
const DATABASES_OFF: &str = "This build of DLWAY does not include database connections.";

#[cfg(not(feature = "module-db-optimizer"))]
#[tauri::command]
pub async fn db_test(_id: String, _config: serde_json::Value) -> Result<serde_json::Value, String> {
    Err(DATABASES_OFF.to_string())
}

#[cfg(not(feature = "module-db-optimizer"))]
#[tauri::command]
pub async fn db_query(_id: String, _config: serde_json::Value, _sql: String, _limit: Option<u32>, _offset: Option<u32>, _timeout_ms: Option<u64>) -> Result<serde_json::Value, String> {
    Err(DATABASES_OFF.to_string())
}

#[cfg(not(feature = "module-db-optimizer"))]
#[tauri::command]
pub fn db_forget(_id: String) {}

// ── Query engine ────────────────────────────────────────────────────────────

fn file_name(path: &std::path::Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// 1234567 → "1,234,567".
fn thousands(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

async fn on_a_worker<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn engine_open(host: State<'_, StudioHost>) -> Result<u64, String> {
    let engine = host.engine.clone();
    on_a_worker(move || engine.open_session()).await
}

/// The result goes back as raw Arrow IPC bytes.
#[tauri::command]
pub async fn engine_query(host: State<'_, StudioHost>, session: u64, sql: String) -> Result<Response, String> {
    let engine = host.engine.clone();
    on_a_worker(move || engine.query(session, &sql)).await.map(Response::new)
}

/// The Data Hub's column profile in one call (docs/native-port/03 step 5).
#[tauri::command]
pub async fn engine_profile(host: State<'_, StudioHost>, session: u64, table_sql: String, columns: Vec<crate::domain::studio::engine::ProfileColumn>) -> Result<serde_json::Value, String> {
    let engine = host.engine.clone();
    on_a_worker(move || engine.profile(session, &table_sql, &columns)).await
}

/// Stops what a connection is running (docs/native-port/03 step 8).
#[tauri::command]
pub fn engine_cancel(host: State<'_, StudioHost>, session: u64) {
    host.engine.interrupt(session)
}

#[tauri::command]
pub fn engine_close(host: State<'_, StudioHost>, session: u64) {
    host.engine.close_session(session)
}

/// Registers a name and returns the file the Studio writes its content to (with the `fsx_write_*` commands).
#[tauri::command]
pub async fn engine_register(host: State<'_, StudioHost>, name: String) -> Result<String, String> {
    let engine = host.engine.clone();
    on_a_worker(move || engine.register(&name).map(|path| path.to_string_lossy().into_owned())).await
}

/// Registers a copy of a file, which must be one the Studio may read.
/// A large CSV, TSV or JSON-lines file turned into Parquet before the Data Hub imports it (domain/studio/convert.rs).
/// The Parquet file is made readable by the page like a file the person picked.
#[tauri::command]
pub async fn engine_convert_parquet(
    app: tauri::AppHandle,
    host: State<'_, StudioHost>,
    jobs: State<'_, std::sync::Arc<crate::domain::jobs::Jobs>>,
    source: String,
    kind: String,
) -> Result<crate::domain::studio::convert::Converted, String> {
    let source = host.fsx.resolve(&source)?;
    let imports = crate::domain::studio::dlway_home().join("cache").join("imports");
    let jobs = jobs.inner().clone();
    let title = format!("Converting {} to Parquet", file_name(&source));
    // A native job (docs/mvs/decisions.md D-26): shown in the Jobs panel, stopped by interrupting DuckDB.
    let converted = on_a_worker(move || {
        jobs.run("convert-table", &title, None, move |ctx| {
            ctx.progress(None, "Converting…");
            let outcome = crate::domain::studio::convert::to_parquet_with(&source, &kind, &imports, &mut |interrupt| ctx.on_cancel(move || interrupt.interrupt()));
            outcome.map_err(|e| if ctx.cancelled() { crate::domain::jobs::STOPPED.to_string() } else { e })
        })
    })
    .await?;
    host.fsx.allow_file(&converted.path)?;
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(&converted.path);
    }
    Ok(converted)
}

/// A workbook, SQLite table, Arrow file or NumPy array converted to Parquet natively (docs/mvs/decisions.md D-25): the
/// web parser's table, with no page limit.
#[tauri::command]
pub async fn formats_convert(
    app: tauri::AppHandle,
    host: State<'_, StudioHost>,
    jobs: State<'_, std::sync::Arc<crate::domain::jobs::Jobs>>,
    source: String,
    request: Option<crate::domain::studio::formats::Request>,
) -> Result<crate::domain::studio::formats::Converted, String> {
    use crate::domain::studio::formats;
    let source = host.fsx.resolve(&source)?;
    let imports = crate::domain::studio::dlway_home().join("cache").join("imports");
    let request = request.unwrap_or_default();
    let jobs = jobs.inner().clone();
    let title = format!("Reading {}", request.file_name.as_deref().filter(|n| !n.is_empty() && *n != "value.npy").map(str::to_string).unwrap_or_else(|| file_name(&source)));
    // A native job (docs/mvs/decisions.md D-26): its rows as it reads, stopped between two batches of rows.
    let converted = on_a_worker(move || {
        jobs.run("convert-file", &title, None, move |ctx| {
            ctx.progress(None, "Opening…");
            let expected = formats::expected_rows(&source, &request).filter(|rows| *rows > 0);
            let mut tick = |rows: u64| {
                ctx.check()?;
                ctx.progress(expected.map(|total| rows as f64 * 100.0 / total as f64), format!("{} rows read", thousands(rows)));
                Ok(())
            };
            let outcome = formats::convert_with(&source, &request, &imports, &mut tick);
            outcome.map_err(|e| if ctx.cancelled() { crate::domain::jobs::STOPPED.to_string() } else { e })
        })
    })
    .await?;
    host.fsx.allow_file(&converted.path)?;
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(&converted.path);
    }
    Ok(converted)
}

/// The sheets of a workbook or the tables of a SQLite database, for a picker.
#[tauri::command]
pub async fn formats_tables(host: State<'_, StudioHost>, source: String) -> Result<Vec<crate::domain::studio::formats::spreadsheet::SheetInfo>, String> {
    let source = host.fsx.resolve(&source)?;
    on_a_worker(move || crate::domain::studio::formats::tables(&source)).await
}

#[tauri::command]
pub async fn engine_copy_in(host: State<'_, StudioHost>, name: String, source: String) -> Result<(), String> {
    let source = host.fsx.resolve(&source)?;
    let engine = host.engine.clone();
    on_a_worker(move || engine.copy_in(&name, &source)).await
}

#[tauri::command]
pub async fn engine_drop(host: State<'_, StudioHost>, name: String) -> Result<(), String> {
    let engine = host.engine.clone();
    on_a_worker(move || engine.drop_file(&name)).await
}

/// Copies a file the data engine wrote (a `COPY ... TO` result) into the store, hashing it on the way: the bytes of a large result are not sent to the page and back
/// (docs/native-port/19, "The saved file"). `name` is the engine's own name for the file, which only the engine's files have; `to` is checked as every other path is.
#[tauri::command]
pub async fn engine_store_file(host: State<'_, StudioHost>, name: String, to: String) -> Result<(String, u64), String> {
    let source = host.engine.file_path(&name)?;
    let target = host.fsx.resolve(&to)?;
    tauri::async_runtime::spawn_blocking(move || crate::domain::studio::fsx::copy_hashed_paths(&source, &target)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn engine_read(host: State<'_, StudioHost>, name: String) -> Result<Response, String> {
    let engine = host.engine.clone();
    on_a_worker(move || engine.read_file(&name)).await.map(Response::new)
}

// ── Project records (<project>/.dlway/project.db) ───────────────────────────

/// `root` must be a folder the Studio may use; the records live inside it.
fn records_root(host: &StudioHost, root: &str) -> Result<std::path::PathBuf, String> {
    host.fsx.resolve(root)
}

#[tauri::command]
pub async fn records_open(host: State<'_, StudioHost>, root: String) -> Result<Opened, String> {
    let root = records_root(&host, &root)?;
    let records = host.records.clone();
    on_a_worker(move || records.open(&root)).await
}

#[tauri::command]
pub async fn records_index(host: State<'_, StudioHost>, root: String) -> Result<Vec<Row>, String> {
    let root = records_root(&host, &root)?;
    let records = host.records.clone();
    on_a_worker(move || records.index(&root)).await
}

#[tauri::command]
pub async fn records_read(host: State<'_, StudioHost>, root: String, after: Option<RowKey>, limit: u32) -> Result<Vec<Row>, String> {
    let root = records_root(&host, &root)?;
    let records = host.records.clone();
    on_a_worker(move || records.read(&root, after, limit)).await
}

#[tauri::command]
pub async fn records_apply(
    host: State<'_, StudioHost>,
    root: String,
    project_id: String,
    project_name: String,
    base: u64,
    upserts: Vec<Row>,
    deletes: Vec<RowKey>,
) -> Result<u64, String> {
    let root = records_root(&host, &root)?;
    let records = host.records.clone();
    on_a_worker(move || records.apply(&root, &project_id, &project_name, base, &upserts, &deletes)).await
}

#[tauri::command]
pub fn records_release(host: State<'_, StudioHost>, root: String) -> Result<(), String> {
    host.records.release(&records_root(&host, &root)?);
    Ok(())
}
