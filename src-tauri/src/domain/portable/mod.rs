//! The portable project format, as the Desktop reads it (version 1; the specification is `docs/project-format.md` in the web Studio's repository,
//! the contract for this side is its §5.10 "What the Desktop implements"):
//!
//!   D-1  recognise a project folder (`dlway.json` with `format: "dlway-project"`), refusing a newer major version      -> `read_project`
//!   D-2  a registry from the project's id to where it is on this computer                                             -> `registry`
//!   D-3  the `dlway://open?project=<id>[&run=<run>]` link (it carries ids, never a path)                               -> `parse_deep_link`
//!   D-5  starting a run and following it: a new run folder, the event stream, a stop request                           -> `runs`
//!   D-6  the runs of a project, in the states the web Studio shows them in                                             -> `scan_runs`
//!   D-7  the Desktop writes only inside the run folders it makes, and records them in `dlway.json` as `desktop`        -> `record_run`
//!
//! Pure: no Tauri types, so it can be tested without the app. The commands that expose it are in `application/commands/portable.rs`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};

/// The `format` field of `dlway.json`.
pub const FORMAT: &str = "dlway-project";
/// The newest `formatVersion` this build understands. A newer file is refused, not misread.
pub const SUPPORTED_FORMAT_VERSION: u64 = 1;
/// A run whose event log was written to this recently, and has no `run.json`, is "running somewhere else".
pub const RUNNING_WINDOW_MS: i64 = 5 * 60 * 1000;
/// The file whose presence asks a run to stop at the next batch (the runner looks for it; a signal cannot be sent to a console process on Windows).
pub const STOP_FILE: &str = "stop.request";

// ── D-1: reading a project ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesignInfo {
    pub id: String,
    pub slug: String,
    pub path: String,
    pub ir_hash: Option<String>,
    pub portable: bool,
    /// One sentence per layer the portable format cannot carry: why the design only runs in the browser.
    pub not_portable: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DatasetInfo {
    pub id: String,
    pub slug: String,
    pub versions: usize,
    pub rows: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub root: String,
    pub id: String,
    pub name: String,
    pub format_version: u64,
    pub revision: u64,
    /// `web-studio`, `desktop` or `runner`: the app that last wrote `dlway.json`.
    pub writer_app: String,
    pub designs: Vec<DesignInfo>,
    pub datasets: Vec<DatasetInfo>,
    /// Things that are wrong with the index but do not stop the project from opening (a duplicate id, a run that names a design the index lacks).
    pub problems: Vec<String>,
}

/// A relative path in the project: `/` separated, no `.`/`..`/empty segment, no drive letter, no backslash, no control character.
pub fn is_safe_relative_path(path: &str) -> bool {
    if path.is_empty() || path.starts_with('/') || path.contains('\\') || path.contains(':') || path.chars().any(|c| c.is_control()) {
        return false;
    }
    path.split('/').all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

/// An id used in a link or a folder name: letters, digits, `_`, `-`, `.`, not starting with a dot, at most 120 characters. Never a path.
pub fn is_safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && !id.starts_with('.') && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
}

fn str_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

/// Step one of reading `dlway.json`: only the header. Anything but a `dlway-project` is not ours; a newer version is read-only for this build and is refused.
pub fn check_header(index: &Value) -> Result<u64, String> {
    match index.get("format").and_then(Value::as_str) {
        Some(FORMAT) => {}
        Some(other) => return Err(format!("This folder's dlway.json says it is a \"{other}\", not a DLWAY project.")),
        None => return Err("This folder's dlway.json does not say what it is (no \"format\" field), so it is not a DLWAY project.".to_string()),
    }
    let version = index
        .get("formatVersion")
        .and_then(Value::as_u64)
        .filter(|v| *v >= 1)
        .ok_or_else(|| "This project's dlway.json has no usable formatVersion.".to_string())?;
    if version > SUPPORTED_FORMAT_VERSION {
        return Err(format!(
            "This project was written in format version {version}; this DLWAY Desktop understands up to version {SUPPORTED_FORMAT_VERSION}. Update DLWAY Desktop to open it."
        ));
    }
    Ok(version)
}

pub fn read_index(root: &Path) -> Result<Value, String> {
    let path = root.join("dlway.json");
    if !path.is_file() {
        return Err(format!("{} has no dlway.json, so it is not a DLWAY project folder.", root.display()));
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("Could not read dlway.json: {e}"))?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| format!("dlway.json is not valid JSON: {e}"))
}

/// Reads and checks a project folder. The structure is checked the way the published JSON Schema checks it (required fields, the shape of each list, safe paths); the cross-references
/// between lists are reported in `problems`, because a stale index must stay readable.
pub fn read_project(root: &Path) -> Result<ProjectInfo, String> {
    let index = read_index(root)?;
    let format_version = check_header(&index)?;
    let id = str_field(&index, "id").filter(|s| !s.is_empty()).ok_or("dlway.json has no project id.")?;
    if !is_safe_id(&id) {
        return Err("dlway.json has a project id that is not made of letters, digits, '_', '-' and '.'.".to_string());
    }
    let name = str_field(&index, "name").unwrap_or_else(|| id.clone());
    let revision = index.get("revision").and_then(Value::as_u64).ok_or("dlway.json has no revision number.")?;
    let writer_app = index.pointer("/writer/app").and_then(Value::as_str).unwrap_or("unknown").to_string();

    let mut problems = Vec::new();
    let mut designs = Vec::new();
    let mut seen_ids = BTreeMap::<String, usize>::new();
    for design in index.get("designs").and_then(Value::as_array).ok_or("dlway.json has no list of designs.")? {
        let design_id = str_field(design, "id").ok_or("A design in dlway.json has no id.")?;
        let slug = str_field(design, "slug").ok_or("A design in dlway.json has no slug.")?;
        let path = str_field(design, "path").ok_or("A design in dlway.json has no path.")?;
        if !is_safe_relative_path(&path) {
            return Err(format!("The design \"{slug}\" has a path (\"{path}\") that leaves the project folder."));
        }
        *seen_ids.entry(design_id.clone()).or_insert(0) += 1;
        let not_portable: Vec<String> = design
            .get("notPortable")
            .and_then(Value::as_array)
            .map(|items| items.iter().map(|item| str_field(item, "reason").unwrap_or_else(|| "a layer the portable format cannot carry".to_string())).collect())
            .unwrap_or_default();
        let portable = design.get("portable").and_then(Value::as_bool).unwrap_or(false);
        if portable == !not_portable.is_empty() {
            problems.push(format!("The design \"{slug}\" says it is {} yet lists {} blocker(s).", if portable { "portable" } else { "browser-only" }, not_portable.len()));
        }
        designs.push(DesignInfo { id: design_id, slug, path, ir_hash: str_field(design, "irHash"), portable, not_portable });
    }
    for (design_id, count) in &seen_ids {
        if *count > 1 {
            problems.push(format!("The design id \"{design_id}\" is listed {count} times."));
        }
    }

    let mut datasets = Vec::new();
    let mut version_ids = Vec::<String>::new();
    for dataset in index.get("datasets").and_then(Value::as_array).ok_or("dlway.json has no list of datasets.")? {
        let versions = dataset.get("versions").and_then(Value::as_array).cloned().unwrap_or_default();
        for version in &versions {
            if let Some(vid) = str_field(version, "id") {
                version_ids.push(vid);
            }
            if let Some(path) = str_field(version, "path") {
                if !is_safe_relative_path(&path) {
                    return Err(format!("A dataset version has a path (\"{path}\") that leaves the project folder."));
                }
            }
        }
        datasets.push(DatasetInfo {
            id: str_field(dataset, "id").unwrap_or_default(),
            slug: str_field(dataset, "slug").unwrap_or_default(),
            versions: versions.len(),
            rows: versions.iter().filter_map(|v| v.get("rows").and_then(Value::as_u64)).max(),
        });
    }

    for run in index.get("runs").and_then(Value::as_array).ok_or("dlway.json has no list of runs.")? {
        let run_id = str_field(run, "id").unwrap_or_default();
        if let Some(design_id) = str_field(run, "designId") {
            if !designs.iter().any(|d| d.id == design_id) {
                problems.push(format!("The run \"{run_id}\" names a design (\"{design_id}\") that the index does not list."));
            }
        }
        if let Some(version_id) = str_field(run, "datasetVersionId") {
            if !version_ids.contains(&version_id) {
                problems.push(format!("The run \"{run_id}\" names a dataset version (\"{version_id}\") that the index does not list."));
            }
        }
    }

    Ok(ProjectInfo { root: root.display().to_string(), id, name, format_version, revision, writer_app, designs, datasets, problems })
}

// ── D-2: the registry ──────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RegistryEntry {
    pub path: String,
    pub name: String,
    /// Milliseconds since 1970 when the project was last opened here.
    pub last_opened: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Registry {
    #[serde(default)]
    pub projects: BTreeMap<String, RegistryEntry>,
}

pub mod registry {
    use super::*;

    /// A registry that cannot be read is an empty one: it is a convenience (the folder is the truth), and the person is asked for the folder again.
    pub fn load(file: &Path) -> Registry {
        fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
    }

    pub fn save(file: &Path, registry: &Registry) -> Result<(), String> {
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("Could not make {}: {e}", dir.display()))?;
        }
        let text = serde_json::to_string_pretty(registry).map_err(|e| e.to_string())?;
        super::write_atomic(file, text.as_bytes())
    }

    /// Records where a project is. The same id opened from another folder replaces the older folder: the last one opened is the one meant.
    pub fn remember(file: &Path, project: &ProjectInfo, now_ms: i64) -> Result<(), String> {
        let mut registry = load(file);
        registry.projects.insert(project.id.clone(), RegistryEntry { path: project.root.clone(), name: project.name.clone(), last_opened: now_ms });
        save(file, &registry)
    }

    pub fn forget(file: &Path, project_id: &str) -> Result<(), String> {
        let mut registry = load(file);
        registry.projects.remove(project_id);
        save(file, &registry)
    }

    /// Where the project is, if the registry knows and the folder is still that project (a folder that was moved, deleted or replaced by another project is "not known").
    pub fn lookup(file: &Path, project_id: &str) -> Option<PathBuf> {
        let entry = load(file).projects.get(project_id).cloned()?;
        let root = PathBuf::from(&entry.path);
        let index = read_index(&root).ok()?;
        (index.get("id").and_then(Value::as_str) == Some(project_id)).then_some(root)
    }

    /// Every project the registry knows that is still there, newest first.
    pub fn list(file: &Path) -> Vec<(String, RegistryEntry)> {
        let mut found: Vec<(String, RegistryEntry)> = load(file)
            .projects
            .into_iter()
            .filter(|(id, entry)| read_index(Path::new(&entry.path)).ok().and_then(|index| index.get("id").and_then(Value::as_str).map(|v| v == id)).unwrap_or(false))
            .collect();
        found.sort_by(|a, b| b.1.last_opened.cmp(&a.1.last_opened));
        found
    }
}

// ── D-3: the link ──────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeepLink {
    pub project: String,
    pub run: Option<String>,
}

/// `dlway://open?project=<id>[&run=<run-id>]`. Anything else, or an id that could be a path, is refused: a link is typed by a web page, so it is not trusted.
pub fn parse_deep_link(link: &str) -> Result<DeepLink, String> {
    let url = url::Url::parse(link.trim()).map_err(|_| "That is not a link DLWAY understands.".to_string())?;
    if url.scheme() != "dlway" {
        return Err("That is not a dlway:// link.".to_string());
    }
    if url.host_str() != Some("open") {
        return Err(format!("DLWAY Desktop does not know the action \"{}\".", url.host_str().unwrap_or("")));
    }
    let mut project = None;
    let mut run = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "project" => project = Some(value.into_owned()),
            "run" => run = Some(value.into_owned()),
            _ => {}
        }
    }
    let project = project.ok_or("The link does not say which project to open.")?;
    if !is_safe_id(&project) {
        return Err("The link's project id is not made of letters, digits, '_', '-' and '.'.".to_string());
    }
    if let Some(run) = &run {
        if !is_safe_id(run) {
            return Err("The link's run id is not made of letters, digits, '_', '-' and '.'.".to_string());
        }
    }
    Ok(DeepLink { project, run })
}

// ── D-6: the runs ──────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunInfo {
    pub id: String,
    /// `finished` (a valid run.json), `not-started` (config.json only), `running` (events written to in the last five minutes), `incomplete` (events, no run.json, quiet), `unreadable`.
    pub state: String,
    pub design_id: Option<String>,
    /// `completed`, `failed` or `stopped`, for a finished run.
    pub status: Option<String>,
    pub runtime: Option<String>,
    pub device: Option<String>,
    pub epochs_done: Option<u64>,
    pub total_epochs: Option<u64>,
    pub loss: Option<f64>,
    pub val_loss: Option<f64>,
    pub accuracy: Option<f64>,
    pub val_accuracy: Option<f64>,
    pub duration_ms: Option<f64>,
    pub updated_ms: Option<i64>,
    /// A checkpoint is there to `--resume` from, and the run is not completed.
    pub can_resume: bool,
    pub note: Option<String>,
    /// The run's ONNX model (`artifacts.onnx.path` in run.json, from the project folder) when the file is there.
    pub onnx: Option<String>,
}

fn blank_run(id: &str, state: &str) -> RunInfo {
    RunInfo {
        id: id.to_string(),
        state: state.to_string(),
        design_id: None,
        status: None,
        runtime: None,
        device: None,
        epochs_done: None,
        total_epochs: None,
        loss: None,
        val_loss: None,
        accuracy: None,
        val_accuracy: None,
        duration_ms: None,
        updated_ms: None,
        can_resume: false,
        note: None,
        onnx: None,
    }
}

fn modified_ms(path: &Path) -> Option<i64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    modified.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(fs::read_to_string(path).ok()?.trim_start_matches('\u{feff}')).ok()
}

/// What an event log says: the device, the last epoch with its numbers.
fn fold_events(info: &mut RunInfo, events: &[Value]) {
    for event in events {
        match event.get("kind").and_then(Value::as_str) {
            Some("started") => {
                if let Some(device) = event.get("device").and_then(Value::as_str) {
                    info.device = Some(device.to_string());
                }
            }
            Some("epoch") => {
                info.epochs_done = event.get("epoch").and_then(Value::as_u64).or(info.epochs_done);
                info.total_epochs = event.get("totalEpochs").and_then(Value::as_u64).or(info.total_epochs);
                info.loss = event.get("loss").and_then(Value::as_f64);
                info.val_loss = event.get("valLoss").and_then(Value::as_f64);
                info.accuracy = event.get("accuracy").and_then(Value::as_f64);
                info.val_accuracy = event.get("valAccuracy").and_then(Value::as_f64);
            }
            _ => {}
        }
    }
}

/// The runs in `dlway/runs/`, newest first, in the states the web Studio shows them in (`lib/portable/read.ts`, `scanRuns`).
pub fn scan_runs(root: &Path, now_ms: i64) -> Vec<RunInfo> {
    let runs_dir = root.join("dlway").join("runs");
    let Ok(entries) = fs::read_dir(&runs_dir) else { return Vec::new() };
    let mut runs = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        let Some(id) = dir.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
        if !dir.is_dir() || !is_safe_id(&id) {
            continue;
        }
        let run_json = dir.join("run.json");
        let events_file = dir.join("events.jsonl");
        let config_json = dir.join("config.json");
        let config = read_json(&config_json);
        let mut info = blank_run(&id, "unreadable");
        info.design_id = config.as_ref().and_then(|c| str_field(c, "designId"));
        info.total_epochs = config.as_ref().and_then(|c| c.pointer("/training/epochs").and_then(Value::as_u64));
        let (events, _) = tail_events(&events_file, 0).unwrap_or_default();
        fold_events(&mut info, &events);
        info.updated_ms = modified_ms(&events_file).or_else(|| modified_ms(&config_json));

        if run_json.is_file() {
            match read_json(&run_json) {
                Some(run) if str_field(&run, "id").as_deref() == Some(id.as_str()) => {
                    info.state = "finished".to_string();
                    info.status = str_field(&run, "status");
                    info.runtime = str_field(&run, "runtime");
                    info.design_id = str_field(&run, "designId").or(info.design_id);
                    info.device = run.pointer("/hardware/device").and_then(Value::as_str).map(str::to_string).or(info.device);
                    info.duration_ms = run.get("durationMs").and_then(Value::as_f64);
                    info.loss = run.pointer("/metrics/loss").and_then(Value::as_f64).or(info.loss);
                    info.val_loss = run.pointer("/metrics/valLoss").and_then(Value::as_f64).or(info.val_loss);
                    info.accuracy = run.pointer("/metrics/accuracy").and_then(Value::as_f64).or(info.accuracy);
                    info.val_accuracy = run.pointer("/metrics/valAccuracy").and_then(Value::as_f64).or(info.val_accuracy);
                    info.updated_ms = modified_ms(&run_json).or(info.updated_ms);
                    info.can_resume = info.status.as_deref() != Some("completed") && dir.join("checkpoint.pt").is_file();
                    info.onnx = run.pointer("/artifacts/onnx/path").and_then(Value::as_str).filter(|p| root.join(p).is_file()).map(str::to_string);
                    if info.status.as_deref() == Some("failed") {
                        info.note = run.pointer("/error/message").and_then(Value::as_str).map(str::to_string);
                    }
                }
                Some(_) => info.note = Some("run.json names another run than its folder.".to_string()),
                None => info.note = Some("run.json is not valid JSON.".to_string()),
            }
        } else if events_file.is_file() {
            let quiet = info.updated_ms.map(|t| now_ms - t > RUNNING_WINDOW_MS).unwrap_or(true);
            info.state = if quiet { "incomplete" } else { "running" }.to_string();
            info.can_resume = quiet && dir.join("checkpoint.pt").is_file();
        } else if config.is_some() {
            info.state = "not-started".to_string();
        } else {
            info.note = Some("Nothing in this folder is a run.".to_string());
        }
        runs.push(info);
    }
    runs.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms).then(a.id.cmp(&b.id)));
    runs
}

// ── D-5: events ────────────────────────────────────────────────────────────────────────────────

/// The complete lines of an event log from byte `offset`, parsed, and the offset to continue from. A half-written last line is left for next time; a line that is not JSON is skipped
/// (a reader skips what it does not know). An offset past the end (the file was replaced) starts again from the top.
pub fn tail_events(file: &Path, offset: u64) -> Result<(Vec<Value>, u64), String> {
    let mut handle = match fs::File::open(file) {
        Ok(handle) => handle,
        Err(_) => return Ok((Vec::new(), 0)),
    };
    let length = handle.metadata().map_err(|e| e.to_string())?.len();
    let start = if offset > length { 0 } else { offset };
    handle.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    handle.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let complete = bytes.iter().rposition(|b| *b == b'\n').map(|i| i + 1).unwrap_or(0);
    let events = bytes[..complete]
        .split(|b| *b == b'\n')
        .filter(|line| !line.iter().all(|b| b.is_ascii_whitespace()))
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        .collect();
    Ok((events, start + complete as u64))
}

/// Asks a run to stop at its next batch. The runner writes `run.json` with `status: "stopped"` and its weights after the last whole epoch.
pub fn request_stop(run_dir: &Path) -> Result<(), String> {
    if !run_dir.is_dir() {
        return Err("That run has no folder.".to_string());
    }
    fs::write(run_dir.join(STOP_FILE), b"").map_err(|e| format!("Could not ask the run to stop: {e}"))
}

// ── D-5: making a run ──────────────────────────────────────────────────────────────────────────

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut hasher = Sha256::new();
    let mut file = fs::File::open(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("sha256:{}", hex(&hasher.finalize())))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A temporary file in the same folder, then a rename: a reader never sees half a file, and a crash leaves the old one.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let temp = path.with_file_name(format!(".{name}.{}.tmp", std::process::id()));
    {
        let mut file = fs::File::create(&temp).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
        file.write_all(bytes).map_err(|e| e.to_string())?;
        file.sync_all().ok();
    }
    fs::rename(&temp, path).map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("Could not replace {}: {e}", path.display())
    })
}

pub fn iso_from_ms(ms: i64) -> String {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms).map(|d| d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()).unwrap_or_default()
}

pub fn new_run_id(now_ms: i64) -> String {
    let stamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(now_ms).map(|d| d.format("%Y%m%d_%H%M%S").to_string()).unwrap_or_else(|| "0".to_string());
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    format!("run_desktop_{stamp}_{}", &suffix[..6])
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreparedRun {
    pub run_id: String,
    pub design_slug: String,
    /// The folder relative to the project, with `/`: what `train.py --run` is given.
    pub run_path: String,
    /// `train.py`, relative to the project.
    pub train_script: String,
    pub reused: bool,
}

/// The design a run is for: the one the link names, or the first.
fn find_design<'a>(index: &'a Value, design_id: Option<&str>) -> Result<&'a Value, String> {
    let designs = index.get("designs").and_then(Value::as_array).ok_or("dlway.json has no list of designs.")?;
    match design_id {
        Some(id) => designs.iter().find(|d| d.get("id").and_then(Value::as_str) == Some(id)).ok_or_else(|| format!("The project has no design \"{id}\".")),
        None => designs.first().ok_or_else(|| "The project has no design to train.".to_string()),
    }
}

/// Makes a run to start. With `existing`, the run folder the Web Studio already prepared (an export writes one with a `config.json` and nothing else) is used as it is. Without, a new folder
/// `dlway/runs/<id>/` is made with a `config.json` copied from the design's newest earlier run (so the same data, the same settings), or composed from `ir.json` and the index when there is none.
/// A finished run is never reused: the runner would refuse it (`RUN_EXISTS`).
pub fn prepare_run(root: &Path, design_id: Option<&str>, existing: Option<&str>, now_ms: i64) -> Result<PreparedRun, String> {
    let index = read_index(root)?;
    check_header(&index)?;
    let design = find_design(&index, design_id)?.clone();
    let design_id = str_field(&design, "id").unwrap_or_default();
    let slug = str_field(&design, "slug").unwrap_or_default();
    let design_path = str_field(&design, "path").unwrap_or_default();
    if !is_safe_relative_path(&design_path) || !is_safe_id(&slug) {
        return Err("The design's path or name is not safe to use.".to_string());
    }
    let train_script = format!("{design_path}/pytorch/runner/train.py");
    if !root.join(&train_script).is_file() {
        return Err(format!(
            "This design has no runner ({train_script} is missing). Export the project again from the Web Studio (a design that only runs in the browser cannot be exported)."
        ));
    }
    if !design.get("portable").and_then(Value::as_bool).unwrap_or(false) {
        return Err("This design only runs in the browser: it uses a layer the portable format cannot carry.".to_string());
    }

    if let Some(run_id) = existing {
        if !is_safe_id(run_id) {
            return Err("That run id is not safe to use.".to_string());
        }
        let dir = root.join("dlway").join("runs").join(run_id);
        if !dir.join("config.json").is_file() {
            return Err(format!("The run \"{run_id}\" has no config.json, so there is nothing to start. Prepare a new run instead."));
        }
        if dir.join("run.json").is_file() {
            return Err(format!("The run \"{run_id}\" is already finished, and a finished run is never overwritten. Start a new run instead."));
        }
        return Ok(PreparedRun { run_id: run_id.to_string(), design_slug: slug, run_path: format!("dlway/runs/{run_id}"), train_script, reused: true });
    }

    // the config to copy: the newest run of this design that has one
    let mut candidates: Vec<(i64, Value)> = Vec::new();
    if let Ok(entries) = fs::read_dir(root.join("dlway").join("runs")) {
        for entry in entries.flatten() {
            let config_path = entry.path().join("config.json");
            if let Some(config) = read_json(&config_path) {
                if str_field(&config, "designId").as_deref() == Some(design_id.as_str()) {
                    candidates.push((modified_ms(&config_path).unwrap_or(0), config));
                }
            }
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    let run_id = new_run_id(now_ms);
    let writer = json!({ "app": "desktop", "version": env!("CARGO_PKG_VERSION"), "at": iso_from_ms(now_ms) });
    let mut config = match candidates.into_iter().next() {
        Some((_, mut config)) => {
            // a fresh run starts from random weights unless the copied one said otherwise; the data and settings are the earlier run's
            config["startFrom"] = Value::Null;
            config
        }
        None => compose_config(root, &index, &design, &design_id)?,
    };
    config["id"] = Value::String(run_id.clone());
    config["createdBy"] = writer;
    let dir = root.join("dlway").join("runs").join(&run_id);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not make the run folder: {e}"))?;
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    write_atomic(&dir.join("config.json"), text.as_bytes())?;
    Ok(PreparedRun { run_id: run_id.clone(), design_slug: slug, run_path: format!("dlway/runs/{run_id}"), train_script, reused: false })
}

/// A `config.json` for a design that has never had a run: the IR's own training settings, and the data of the newest version of the first dataset.
fn compose_config(root: &Path, index: &Value, design: &Value, design_id: &str) -> Result<Value, String> {
    let design_path = str_field(design, "path").unwrap_or_default();
    let ir = read_json(&root.join(&design_path).join("ir.json")).ok_or("The design's ir.json is missing or is not valid JSON.")?;
    let training = ir.get("training").cloned().ok_or("The design's ir.json has no training settings.")?;
    let version = index
        .get("datasets")
        .and_then(Value::as_array)
        .and_then(|datasets| datasets.iter().flat_map(|d| d.get("versions").and_then(Value::as_array).cloned().unwrap_or_default()).max_by_key(|v| v.get("number").and_then(Value::as_u64).unwrap_or(0)))
        .ok_or("The project has no dataset to train on.")?;
    if version.get("storage").and_then(Value::as_str) == Some("external") {
        return Err("This project's data is not in the folder (it was too large to copy), so it cannot be trained here until the data is added.".to_string());
    }
    Ok(json!({
        "formatVersion": 1,
        "id": "",
        "designId": design_id,
        "irHash": design.get("irHash").cloned().unwrap_or(Value::Null),
        "datasetVersionId": version.get("id").cloned().unwrap_or(Value::Null),
        "dataContentHash": version.get("contentHash").cloned().unwrap_or(Value::Null),
        "training": training,
        "startFrom": null,
        "createdBy": {}
    }))
}

// ── D-7: recording a run ───────────────────────────────────────────────────────────────────────

/// After a run's process has ended, records it in `dlway.json`: a `runs[]` entry for a run that has a valid `run.json`, the revision + 1, the writer as `desktop`. Only the index is changed,
/// and only if nobody else changed it while this was happening (the file is read again just before the swap; a different revision means another writer got there first, and nothing is written).
/// Returns whether the index was changed.
pub fn record_run(root: &Path, run_id: &str, now_ms: i64) -> Result<bool, String> {
    if !is_safe_id(run_id) {
        return Err("That run id is not safe to use.".to_string());
    }
    let run_dir = root.join("dlway").join("runs").join(run_id);
    let Some(run) = read_json(&run_dir.join("run.json")) else { return Ok(false) };
    if str_field(&run, "id").as_deref() != Some(run_id) {
        return Ok(false);
    }
    let index_path = root.join("dlway.json");
    let mut index = read_index(root)?;
    check_header(&index)?;
    let revision = index.get("revision").and_then(Value::as_u64).ok_or("dlway.json has no revision number.")?;
    let runs = index.get_mut("runs").and_then(Value::as_array_mut).ok_or("dlway.json has no list of runs.")?;
    if runs.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(run_id)) {
        return Ok(false);
    }
    runs.push(json!({
        "id": run_id,
        "path": format!("dlway/runs/{run_id}"),
        "designId": run.get("designId").cloned().unwrap_or(Value::Null),
        "datasetVersionId": run.get("datasetVersionId").cloned().unwrap_or(Value::Null),
        "runtime": run.get("runtime").cloned().unwrap_or(Value::Null),
        "status": run.get("status").cloned().unwrap_or(Value::Null),
    }));
    if let Some(files) = index.get_mut("files").and_then(Value::as_object_mut) {
        let config = run_dir.join("config.json");
        if config.is_file() {
            files.insert(format!("dlway/runs/{run_id}/config.json"), Value::String(sha256_file(&config)?));
        }
    }
    index["revision"] = json!(revision + 1);
    index["writer"] = json!({ "app": "desktop", "version": env!("CARGO_PKG_VERSION"), "at": iso_from_ms(now_ms) });
    let text = serde_json::to_string_pretty(&index).map_err(|e| e.to_string())?;
    // another writer may have written the index while this one was built
    let again = read_index(root)?;
    if again.get("revision").and_then(Value::as_u64) != Some(revision) {
        return Ok(false);
    }
    write_atomic(&index_path, text.as_bytes())?;
    Ok(true)
}

// ── D-1: a zip ─────────────────────────────────────────────────────────────────────────────────

/// The most a project zip may unpack to, and the most files in it: a zip that claims more is refused before anything is written.
pub const ZIP_MAX_BYTES: u64 = 8 * 1024 * 1024 * 1024;
pub const ZIP_MAX_FILES: usize = 120_000;

/// Unpacks a `<project>.dlway-project.zip` (the web Studio's download for a browser that cannot write to a folder) into a new folder next to it and returns that folder.
/// The zip is checked before a byte is written: it must hold a `dlway.json` at its root that passes the header check, no entry may leave the folder (`..`, an absolute path, a drive),
/// and its size and file count must be sane. The folder is named after the zip; one that exists already is never written into (a numbered one is made).
pub fn extract_project_zip(zip_path: &Path) -> Result<PathBuf, String> {
    let file = fs::File::open(zip_path).map_err(|e| format!("Could not open {}: {e}", zip_path.display()))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("{} is not a zip file: {e}", zip_path.display()))?;
    if archive.len() > ZIP_MAX_FILES {
        return Err(format!("This zip holds {} files; DLWAY Desktop opens up to {ZIP_MAX_FILES}.", archive.len()));
    }
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.enclosed_name().is_none() {
            return Err(format!("The zip has an entry (\"{}\") that would be written outside its folder, so it was not opened.", entry.name()));
        }
        total = total.saturating_add(entry.size());
    }
    if total > ZIP_MAX_BYTES {
        return Err("This zip unpacks to more than 8 GB, so it was not opened.".to_string());
    }
    let index: Value = {
        let mut entry = archive.by_name("dlway.json").map_err(|_| "This zip has no dlway.json at its top, so it is not a DLWAY project.".to_string())?;
        let mut text = String::new();
        entry.read_to_string(&mut text).map_err(|e| e.to_string())?;
        serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| format!("dlway.json is not valid JSON: {e}"))?
    };
    check_header(&index)?;
    let stem = zip_path.file_stem().and_then(|s| s.to_str()).unwrap_or("project").trim_end_matches(".dlway-project").to_string();
    let parent = zip_path.parent().unwrap_or_else(|| Path::new("."));
    let mut dest = parent.join(&stem);
    let mut n = 2;
    while dest.exists() {
        dest = parent.join(format!("{stem}-{n}"));
        n += 1;
    }
    fs::create_dir_all(&dest).map_err(|e| format!("Could not make {}: {e}", dest.display()))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let relative = entry.enclosed_name().ok_or("An entry left the folder.")?.to_path_buf();
        let target = dest.join(&relative);
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(dir) = target.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let mut out = fs::File::create(&target).map_err(|e| format!("Could not write {}: {e}", target.display()))?;
        std::io::copy(&mut entry, &mut out).map_err(|e| format!("Could not unpack {}: {e}", relative.display()))?;
    }
    Ok(dest)
}

/// Where a path would be inside the project; refuses one that leaves it. For commands that are given a path from the page.
pub fn inside(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if !is_safe_relative_path(relative) {
        return Err("That path leaves the project folder.".to_string());
    }
    let path = root.join(relative);
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("That path leaves the project folder.".to_string());
    }
    Ok(path)
}

#[cfg(test)]
mod tests;
