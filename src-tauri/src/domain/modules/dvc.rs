//! DVC (Data Version Control) integration (plan 25). Local-file parsing
//! (`.dvc` pointers, `dvc.yaml`, `dvc.lock`, `.dvc/config`) works with zero
//! `dvc` binary installed — a genuine read-only fallback. Everything that
//! mutates state (`init`, `add`, `push`, `pull`, `status --json`, `dag
//! --json`, `metrics show --json`, `remote add/modify`) runs through the
//! shared module job runner (`dvc` is already allowlisted in
//! `module_jobs.rs`): the frontend builds the `JobSpec`, and this module's
//! job is limited to detecting the tool and defensively normalizing its
//! JSON output (dvc's own `--json` shapes have drifted across versions, so
//! every normalizer here tolerates more than one shape rather than
//! asserting a single schema).

use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "dvc-integration";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DvcStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub initialized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DvcTracked {
    pub path: String,
    pub size: Option<u64>,
    pub hash: String,
    pub cached: bool,
    pub remote_cached: Option<bool>,
    /// `"clean" | "modified" | "not-in-cache"`.
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DvcStage {
    pub name: String,
    pub cmd: Option<String>,
    pub deps: Vec<String>,
    pub outs: Vec<String>,
    /// True when `dvc.lock` has an entry for this stage — a structural
    /// presence check (has this stage been run since it was last edited?),
    /// not a recomputed-hash verification of `dvc.lock`'s recorded state.
    pub in_sync: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DvcRemote {
    pub name: String,
    pub url: String,
    pub default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DvcLocalModel {
    pub tracked: Vec<DvcTracked>,
    pub stages: Vec<DvcStage>,
    pub remotes: Vec<DvcRemote>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DvcMetric {
    pub path: String,
    pub values: HashMap<String, f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DvcStageStatus {
    pub stage: String,
    pub changes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DvcDag {
    pub nodes: Vec<String>,
    pub edges: Vec<(String, String)>,
}

// --- detection -------------------------------------------------------

pub fn detect(root: &str) -> DvcStatus {
    let installed = which::which("dvc").is_ok();
    let version = if installed { dvc_version_string() } else { None };
    let initialized = Path::new(root).join(".dvc").is_dir();
    DvcStatus { installed, version, initialized }
}

fn dvc_version_string() -> Option<String> {
    let out = crate::process_ext::hidden_command("dvc").arg("--version").output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

// --- native fallback: .dvc pointer files -------------------------------

fn normalize_slashes(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn cache_object_paths(root: &Path, hash: &str) -> Vec<PathBuf> {
    let stripped = hash.strip_suffix(".dir").unwrap_or(hash);
    if stripped.len() < 3 {
        return vec![];
    }
    let (prefix, rest) = stripped.split_at(2);
    vec![
        root.join(".dvc").join("cache").join("files").join("md5").join(prefix).join(rest),
        root.join(".dvc").join("cache").join(prefix).join(rest),
    ]
}

fn cache_object_exists(root: &Path, hash: &str) -> bool {
    !hash.is_empty() && cache_object_paths(root, hash).iter().any(|p| p.exists())
}

fn md5_hex(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let mut hasher = Md5::new();
    hasher.update(&bytes);
    Some(format!("{:x}", hasher.finalize()))
}

/// Parses one `<name>.dvc` pointer file's `outs:` list. Paths recorded
/// inside a `.dvc` file are relative to *that file's own directory* (DVC
/// convention — `data/train.csv.dvc` records `path: train.csv`), so they're
/// joined against `dvc_file`'s parent before being reported relative to
/// `root`.
fn parse_dvc_pointer(root: &Path, dvc_file: &Path) -> Vec<DvcTracked> {
    let Ok(text) = std::fs::read_to_string(dvc_file) else { return vec![] };
    let Ok(value) = serde_yaml::from_str::<serde_yaml::Value>(&text) else { return vec![] };
    let Some(outs) = value.get("outs").and_then(|v| v.as_sequence()) else { return vec![] };
    let parent = dvc_file.parent().unwrap_or(root);

    outs.iter()
        .filter_map(|out| {
            let map = out.as_mapping()?;
            let rel = map.get("path")?.as_str()?;
            let hash = map.get("md5").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let size = map.get("size").and_then(|v| v.as_u64());
            let abs = parent.join(rel);
            let display_path = normalize_slashes(abs.strip_prefix(root).unwrap_or(&abs));
            let cached = cache_object_exists(root, &hash);
            let is_dir = hash.ends_with(".dir");

            let state = if !abs.exists() {
                "not-in-cache"
            } else if is_dir {
                // A directory's DVC hash is computed over a sorted-manifest
                // JSON of its contents (DVC's own `.dir` algorithm) — out of
                // scope to recompute here, so directories are reported
                // clean-if-present rather than content-verified.
                "clean"
            } else if md5_hex(&abs).as_deref() == Some(hash.as_str()) {
                "clean"
            } else {
                "modified"
            };

            Some(DvcTracked { path: display_path, size, hash, cached, remote_cached: None, state: state.to_string() })
        })
        .collect()
}

/// Walks the workspace for `*.dvc` pointer files, respecting `.gitignore`
/// (same walker convention as every other scanning module).
pub fn tracked_from_dvc_files(root: &str) -> Vec<DvcTracked> {
    let root_path = Path::new(root);
    let mut out = vec![];
    let walker = ignore::WalkBuilder::new(root_path).standard_filters(true).max_depth(Some(20)).build();
    for entry in walker.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) == Some("dvc") {
            out.extend(parse_dvc_pointer(root_path, path));
        }
    }
    out
}

// --- native fallback: dvc.yaml / dvc.lock -------------------------------

fn extract_path_list(value: Option<&serde_yaml::Value>) -> Vec<String> {
    let Some(seq) = value.and_then(|v| v.as_sequence()) else { return vec![] };
    seq.iter()
        .filter_map(|item| match item {
            serde_yaml::Value::String(s) => Some(s.clone()),
            // e.g. `- scores.json:\n    cache: false` — a single-key map
            // where the key is the actual path and the value is options.
            serde_yaml::Value::Mapping(m) => m.keys().next().and_then(|k| k.as_str()).map(|s| s.to_string()),
            _ => None,
        })
        .collect()
}

fn stage_deps_outs(stage: &serde_yaml::Value) -> (Option<String>, Vec<String>, Vec<String>) {
    let cmd = stage.get("cmd").and_then(|v| v.as_str()).map(|s| s.to_string());
    let deps = extract_path_list(stage.get("deps"));
    let mut outs = extract_path_list(stage.get("outs"));
    outs.extend(extract_path_list(stage.get("metrics")));
    outs.extend(extract_path_list(stage.get("plots")));
    (cmd, deps, outs)
}

/// Parses `dvc.yaml` (the pipeline definition) and cross-references
/// `dvc.lock` (auto-generated after `dvc repro`) to flag whether each stage
/// has been run since it was last defined.
pub fn parse_pipeline(root: &str) -> Vec<DvcStage> {
    let root_path = Path::new(root);
    let Ok(yaml_text) = std::fs::read_to_string(root_path.join("dvc.yaml")) else { return vec![] };
    let Ok(yaml) = serde_yaml::from_str::<serde_yaml::Value>(&yaml_text) else { return vec![] };
    let Some(stages) = yaml.get("stages").and_then(|v| v.as_mapping()) else { return vec![] };

    let lock_stage_names: HashSet<String> = std::fs::read_to_string(root_path.join("dvc.lock"))
        .ok()
        .and_then(|text| serde_yaml::from_str::<serde_yaml::Value>(&text).ok())
        .and_then(|lock| lock.get("stages").and_then(|v| v.as_mapping()).cloned())
        .map(|m| m.keys().filter_map(|k| k.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();

    stages
        .iter()
        .filter_map(|(name, spec)| {
            let name = name.as_str()?.to_string();
            let (cmd, deps, outs) = stage_deps_outs(spec);
            let in_sync = lock_stage_names.contains(&name);
            Some(DvcStage { name, cmd, deps, outs, in_sync })
        })
        .collect()
}

// --- native fallback: .dvc/config remotes -------------------------------

fn extract_remote_name(section_inner: &str) -> Option<String> {
    // DVC (via Python's configobj) writes remote sections as
    // `['remote "name"']` — the outer single quotes are literal characters
    // configobj adds when a section name contains spaces/quotes, not
    // YAML/TOML quoting; tolerate both quoted and unquoted forms.
    let trimmed = section_inner.trim().trim_matches('\'');
    let rest = trimmed.strip_prefix("remote")?.trim();
    let inner = rest.strip_prefix('"')?.strip_suffix('"')?;
    Some(inner.to_string())
}

/// Hand-rolled parser for `.dvc/config` — no `dvc` binary needed. DVC never
/// stores remote credentials in plaintext config values we'd need to guard;
/// we only read `url`/the default-remote pointer.
pub fn parse_remotes(root: &str) -> Vec<DvcRemote> {
    let Ok(text) = std::fs::read_to_string(Path::new(root).join(".dvc").join("config")) else { return vec![] };
    let mut default_remote: Option<String> = None;
    let mut remote_urls: Vec<(String, String)> = vec![];
    let mut current_remote: Option<String> = None;
    let mut current_section_is_core = false;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let inner = &line[1..line.len() - 1];
            current_section_is_core = inner.trim() == "core";
            current_remote = extract_remote_name(inner);
            if let Some(name) = &current_remote {
                remote_urls.push((name.clone(), String::new()));
            }
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let key = key.trim();
        let value = value.trim().to_string();
        if current_section_is_core && key == "remote" {
            default_remote = Some(value);
        } else if let Some(name) = &current_remote {
            if key == "url" {
                if let Some(entry) = remote_urls.iter_mut().find(|(n, _)| n == name) {
                    entry.1 = value;
                }
            }
        }
    }

    remote_urls
        .into_iter()
        .map(|(name, url)| {
            let is_default = default_remote.as_deref() == Some(name.as_str());
            DvcRemote { name, url, default: is_default }
        })
        .collect()
}

pub fn parse_local(root: &str) -> DvcLocalModel {
    DvcLocalModel { tracked: tracked_from_dvc_files(root), stages: parse_pipeline(root), remotes: parse_remotes(root) }
}

// --- live-CLI JSON normalizers (defensive against dvc version drift) ---

fn collect_change_strings(kind: &str, detail: &serde_json::Value, out: &mut Vec<String>) {
    match detail {
        serde_json::Value::Object(map) => {
            for (path, state) in map {
                let state_str = state.as_str().unwrap_or("changed");
                out.push(format!("{kind}: {path} ({state_str})"));
            }
        }
        serde_json::Value::Array(arr) => {
            for item in arr {
                if let Some(s) = item.as_str() {
                    out.push(format!("{kind}: {s}"));
                }
            }
        }
        serde_json::Value::String(s) => out.push(format!("{kind}: {s}")),
        _ => {}
    }
}

/// Normalizes `dvc status --json` (per-stage change lists). Tolerant of the
/// nested shape (`{"changed deps": {...}}` / `{"changed outs": {...}}`)
/// dvc actually emits, defensively handling object/array/string details.
pub fn parse_status_json(json: &str) -> Result<Vec<DvcStageStatus>, String> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let Some(obj) = value.as_object() else { return Ok(vec![]) };
    let mut out = vec![];
    for (stage, entries) in obj {
        let mut changes = vec![];
        if let Some(arr) = entries.as_array() {
            for entry in arr {
                if let Some(map) = entry.as_object() {
                    for (change_kind, detail) in map {
                        collect_change_strings(change_kind, detail, &mut changes);
                    }
                } else if let Some(s) = entry.as_str() {
                    changes.push(s.to_string());
                }
            }
        }
        out.push(DvcStageStatus { stage: stage.clone(), changes });
    }
    Ok(out)
}

/// Normalizes `dvc dag --json`. Tolerates the two shapes seen across dvc
/// versions: an adjacency map (`{"stage": ["dep_stage", ...]}`) or an
/// explicit `{"nodes": [...], "edges": [{"from":.., "to":..}]}` object.
pub fn parse_dag_json(json: &str) -> Result<DvcDag, String> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let Some(obj) = value.as_object() else { return Ok(DvcDag::default()) };

    if let (Some(nodes), Some(edges)) = (obj.get("nodes"), obj.get("edges")) {
        let nodes: Vec<String> = nodes.as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
        let edges: Vec<(String, String)> = edges
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|e| {
                        let from = e.get("from").and_then(|v| v.as_str())?;
                        let to = e.get("to").and_then(|v| v.as_str())?;
                        Some((from.to_string(), to.to_string()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        return Ok(DvcDag { nodes, edges });
    }

    // Adjacency-map shape: {"stage": ["dependency-stage", ...]}
    let mut nodes: Vec<String> = obj.keys().cloned().collect();
    let mut edges = vec![];
    for (stage, deps) in obj {
        if let Some(arr) = deps.as_array() {
            for dep in arr {
                if let Some(dep_name) = dep.as_str() {
                    if !nodes.iter().any(|n| n == dep_name) {
                        nodes.push(dep_name.to_string());
                    }
                    edges.push((dep_name.to_string(), stage.clone()));
                }
            }
        }
    }
    Ok(DvcDag { nodes, edges })
}

fn flatten_numbers(value: &serde_json::Value, prefix: &str, out: &mut HashMap<String, f64>) {
    match value {
        serde_json::Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                out.insert(prefix.trim_start_matches('.').to_string(), f);
            }
        }
        serde_json::Value::Object(map) => {
            for (k, v) in map {
                flatten_numbers(v, &format!("{prefix}.{k}"), out);
            }
        }
        _ => {}
    }
}

/// Normalizes `dvc metrics show --json` (`{"path": {"key": value, ...}}`,
/// sometimes one level deeper under a `"data"` key depending on dvc
/// version) — flattens nested numeric objects into dotted keys.
pub fn parse_metrics_json(json: &str) -> Result<Vec<DvcMetric>, String> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let Some(obj) = value.as_object() else { return Ok(vec![]) };
    let mut out = vec![];
    for (path, body) in obj {
        let data = body.get("data").unwrap_or(body);
        let mut values = HashMap::new();
        flatten_numbers(data, "", &mut values);
        out.push(DvcMetric { path: path.clone(), values });
    }
    Ok(out)
}

pub fn parse_json(kind: &str, json: &str) -> Result<serde_json::Value, String> {
    match kind {
        "status" => serde_json::to_value(parse_status_json(json)?).map_err(|e| e.to_string()),
        "dag" => serde_json::to_value(parse_dag_json(json)?).map_err(|e| e.to_string()),
        "metrics" => serde_json::to_value(parse_metrics_json(json)?).map_err(|e| e.to_string()),
        other => Err(format!("unknown dvc JSON kind: '{other}'")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn write(dir: &TempDir, rel: &str, content: &str) {
        let path = dir.path().join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }

    #[test]
    fn detect_reports_not_initialized_when_no_dvc_dir() {
        let dir = TempDir::new().unwrap();
        let status = detect(dir.path().to_str().unwrap());
        assert!(!status.initialized);
    }

    #[test]
    fn detect_reports_initialized_when_dvc_dir_exists() {
        let dir = TempDir::new().unwrap();
        std::fs::create_dir_all(dir.path().join(".dvc")).unwrap();
        let status = detect(dir.path().to_str().unwrap());
        assert!(status.initialized);
    }

    #[test]
    fn parse_dvc_pointer_reads_a_single_file_target_and_reports_clean() {
        let dir = TempDir::new().unwrap();
        write(&dir, "data/train.csv", "a,b,c\n1,2,3\n");
        let hash = md5_hex(&dir.path().join("data/train.csv")).unwrap();
        write(
            &dir,
            "data/train.csv.dvc",
            &format!("outs:\n- md5: {hash}\n  size: 12\n  hash: md5\n  path: train.csv\n"),
        );

        let tracked = tracked_from_dvc_files(dir.path().to_str().unwrap());
        assert_eq!(tracked.len(), 1);
        assert_eq!(tracked[0].path, "data/train.csv");
        assert_eq!(tracked[0].state, "clean");
        assert_eq!(tracked[0].hash, hash);
    }

    #[test]
    fn parse_dvc_pointer_flags_modified_when_content_changed_after_tracking() {
        let dir = TempDir::new().unwrap();
        write(&dir, "data/train.csv", "a,b,c\n1,2,3\n");
        write(
            &dir,
            "data/train.csv.dvc",
            "outs:\n- md5: 0000000000000000000000000000000\n  size: 12\n  hash: md5\n  path: train.csv\n",
        );

        let tracked = tracked_from_dvc_files(dir.path().to_str().unwrap());
        assert_eq!(tracked[0].state, "modified");
    }

    #[test]
    fn parse_dvc_pointer_flags_not_in_cache_when_working_file_missing() {
        let dir = TempDir::new().unwrap();
        write(
            &dir,
            "data/train.csv.dvc",
            "outs:\n- md5: abc\n  size: 12\n  hash: md5\n  path: train.csv\n",
        );

        let tracked = tracked_from_dvc_files(dir.path().to_str().unwrap());
        assert_eq!(tracked[0].state, "not-in-cache");
    }

    #[test]
    fn parse_dvc_pointer_reports_a_directory_target_as_clean_when_present() {
        let dir = TempDir::new().unwrap();
        write(&dir, "data/images/a.png", "fake-image-bytes");
        write(
            &dir,
            "data/images.dvc",
            "outs:\n- md5: 24a4b9e3e8006ff115a76fecc7edf9b8.dir\n  size: 786432\n  nfiles: 1\n  hash: md5\n  path: images\n",
        );

        let tracked = tracked_from_dvc_files(dir.path().to_str().unwrap());
        assert_eq!(tracked.len(), 1);
        assert_eq!(tracked[0].path, "data/images");
        assert_eq!(tracked[0].state, "clean");
    }

    #[test]
    fn parse_dvc_pointer_reports_cached_when_cache_object_present() {
        let dir = TempDir::new().unwrap();
        write(&dir, "data/train.csv", "a,b,c\n1,2,3\n");
        let hash = md5_hex(&dir.path().join("data/train.csv")).unwrap();
        write(
            &dir,
            "data/train.csv.dvc",
            &format!("outs:\n- md5: {hash}\n  size: 12\n  hash: md5\n  path: train.csv\n"),
        );
        let (prefix, rest) = hash.split_at(2);
        write(&dir, &format!(".dvc/cache/files/md5/{prefix}/{rest}"), "cached-bytes");

        let tracked = tracked_from_dvc_files(dir.path().to_str().unwrap());
        assert!(tracked[0].cached);
    }

    #[test]
    fn tracked_from_dvc_files_walks_nested_directories() {
        let dir = TempDir::new().unwrap();
        write(&dir, "a/one.csv.dvc", "outs:\n- md5: aaa\n  path: one.csv\n");
        write(&dir, "b/c/two.csv.dvc", "outs:\n- md5: bbb\n  path: two.csv\n");

        let tracked = tracked_from_dvc_files(dir.path().to_str().unwrap());
        assert_eq!(tracked.len(), 2);
    }

    const DVC_YAML: &str = "stages:\n  prepare:\n    cmd: python src/prepare.py\n    deps:\n    - src/prepare.py\n    - data/raw\n    outs:\n    - data/prepared\n  train:\n    cmd: python src/train.py\n    deps:\n    - data/prepared\n    outs:\n    - model.pkl\n    metrics:\n    - scores.json:\n        cache: false\n  evaluate:\n    cmd: python src/evaluate.py\n    deps:\n    - model.pkl\n    metrics:\n    - eval.json:\n        cache: false\n";

    const DVC_LOCK: &str = "schema: '2.0'\nstages:\n  prepare:\n    cmd: python src/prepare.py\n    deps:\n    - path: src/prepare.py\n      hash: md5\n      md5: '1111111111111111111111111111111d'\n      size: 120\n    outs:\n    - path: data/prepared\n      hash: md5\n      md5: '3333333333333333333333333333333d.dir'\n      size: 20480\n      nfiles: 4\n  train:\n    cmd: python src/train.py\n    deps:\n    - path: data/prepared\n      hash: md5\n      md5: '3333333333333333333333333333333d.dir'\n      size: 20480\n      nfiles: 4\n    outs:\n    - path: model.pkl\n      hash: md5\n      md5: '5555555555555555555555555555555d'\n      size: 1024\n";

    #[test]
    fn parse_pipeline_reads_stages_deps_and_outs() {
        let dir = TempDir::new().unwrap();
        write(&dir, "dvc.yaml", DVC_YAML);

        let stages = parse_pipeline(dir.path().to_str().unwrap());
        assert_eq!(stages.len(), 3);
        let prepare = stages.iter().find(|s| s.name == "prepare").unwrap();
        assert_eq!(prepare.cmd.as_deref(), Some("python src/prepare.py"));
        assert_eq!(prepare.deps, vec!["src/prepare.py", "data/raw"]);
        assert_eq!(prepare.outs, vec!["data/prepared"]);
    }

    #[test]
    fn parse_pipeline_extracts_single_key_map_entries_for_metrics() {
        let dir = TempDir::new().unwrap();
        write(&dir, "dvc.yaml", DVC_YAML);

        let stages = parse_pipeline(dir.path().to_str().unwrap());
        let train = stages.iter().find(|s| s.name == "train").unwrap();
        assert!(train.outs.contains(&"scores.json".to_string()));
    }

    #[test]
    fn parse_pipeline_flags_in_sync_only_for_stages_present_in_the_lockfile() {
        let dir = TempDir::new().unwrap();
        write(&dir, "dvc.yaml", DVC_YAML);
        write(&dir, "dvc.lock", DVC_LOCK);

        let stages = parse_pipeline(dir.path().to_str().unwrap());
        assert!(stages.iter().find(|s| s.name == "prepare").unwrap().in_sync);
        assert!(stages.iter().find(|s| s.name == "train").unwrap().in_sync);
        assert!(!stages.iter().find(|s| s.name == "evaluate").unwrap().in_sync);
    }

    #[test]
    fn parse_pipeline_returns_empty_when_no_dvc_yaml() {
        let dir = TempDir::new().unwrap();
        assert!(parse_pipeline(dir.path().to_str().unwrap()).is_empty());
    }

    const DVC_CONFIG: &str = "[core]\n    remote = storage\n['remote \"storage\"']\n    url = s3://my-bucket/dvcstore\n['remote \"backup\"']\n    url = gdrive://1a2b3c4d5e6f\n";

    #[test]
    fn parse_remotes_reads_default_and_named_remotes() {
        let dir = TempDir::new().unwrap();
        write(&dir, ".dvc/config", DVC_CONFIG);

        let remotes = parse_remotes(dir.path().to_str().unwrap());
        assert_eq!(remotes.len(), 2);
        let storage = remotes.iter().find(|r| r.name == "storage").unwrap();
        assert_eq!(storage.url, "s3://my-bucket/dvcstore");
        assert!(storage.default);
        let backup = remotes.iter().find(|r| r.name == "backup").unwrap();
        assert!(!backup.default);
    }

    #[test]
    fn parse_remotes_returns_empty_when_no_config() {
        let dir = TempDir::new().unwrap();
        assert!(parse_remotes(dir.path().to_str().unwrap()).is_empty());
    }

    #[test]
    fn parse_status_json_flattens_changed_deps_and_outs() {
        let json = r#"{"train": [{"changed deps": {"data/prepared": "modified"}}]}"#;
        let statuses = parse_status_json(json).unwrap();
        assert_eq!(statuses.len(), 1);
        assert_eq!(statuses[0].stage, "train");
        assert!(statuses[0].changes[0].contains("data/prepared"));
    }

    #[test]
    fn parse_dag_json_normalizes_the_adjacency_map_shape() {
        let json = r#"{"train": ["prepare"], "evaluate": ["train"]}"#;
        let dag = parse_dag_json(json).unwrap();
        assert!(dag.nodes.contains(&"prepare".to_string()));
        assert!(dag.edges.contains(&("prepare".to_string(), "train".to_string())));
        assert!(dag.edges.contains(&("train".to_string(), "evaluate".to_string())));
    }

    #[test]
    fn parse_dag_json_normalizes_the_nodes_edges_shape() {
        let json = r#"{"nodes": ["prepare", "train"], "edges": [{"from": "prepare", "to": "train"}]}"#;
        let dag = parse_dag_json(json).unwrap();
        assert_eq!(dag.nodes, vec!["prepare", "train"]);
        assert_eq!(dag.edges, vec![("prepare".to_string(), "train".to_string())]);
    }

    #[test]
    fn parse_metrics_json_flattens_nested_values() {
        let json = r#"{"scores.json": {"data": {"acc": 0.91, "nested": {"loss": 0.08}}}}"#;
        let metrics = parse_metrics_json(json).unwrap();
        assert_eq!(metrics.len(), 1);
        assert_eq!(metrics[0].path, "scores.json");
        assert_eq!(metrics[0].values.get("acc"), Some(&0.91));
        assert_eq!(metrics[0].values.get("nested.loss"), Some(&0.08));
    }

    #[test]
    fn parse_json_rejects_an_unknown_kind() {
        let err = parse_json("plots", "{}").unwrap_err();
        assert!(err.contains("unknown"));
    }

    #[test]
    fn parse_json_dispatches_to_the_right_normalizer() {
        let value = parse_json("metrics", r#"{"m.json": {"acc": 1.0}}"#).unwrap();
        assert!(value.is_array());
    }
}
