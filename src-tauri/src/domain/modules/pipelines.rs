//! MLOps Pipelines (plan 31) — the Track E composer. DAG validation,
//! KFP/TFX/native-manifest generation, and the step→sibling-module
//! execution mapping are all pure logic that lives in the frontend
//! (`application/modules/pipelines/service.ts`, reusing plans 25/27/29/30's
//! own JobSpec builders and repositories directly — the same "call the
//! sibling module's real function" pattern Track D's NIST/Compliance
//! Reports/Exec Summary established). This Rust module is scoped to what
//! only the backend can do: detecting `python`/`kfp`/`tfx`, and persisting
//! pipelines/runs/generated code — the native runner's actual step
//! execution is orchestrated by the panel through the existing shared job
//! runner (`useModuleJob`), exactly like every other Track E module.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "mlops-pipelines";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelinesCapabilities {
    pub python: bool,
    pub python_executable: Option<String>,
    pub kfp: bool,
    pub tfx: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum PipelineTarget {
    #[serde(rename = "native")]
    Native,
    #[serde(rename = "kfp")]
    Kfp,
    #[serde(rename = "tfx")]
    Tfx,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineStep {
    pub id: String,
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub params: serde_json::Map<String, serde_json::Value>,
    #[serde(default)]
    pub inputs: Vec<String>,
    #[serde(default)]
    pub outputs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineEdge {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pipeline {
    pub id: String,
    pub name: String,
    pub target: PipelineTarget,
    #[serde(default)]
    pub steps: Vec<PipelineStep>,
    #[serde(default)]
    pub edges: Vec<PipelineEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeState {
    pub status: String,
    #[serde(default)]
    pub job_id: Option<String>,
    #[serde(default)]
    pub log_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineArtifact {
    pub step: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineRun {
    pub id: String,
    pub pipeline_id: String,
    pub status: String,
    pub started_at: String,
    #[serde(default)]
    pub node_states: std::collections::HashMap<String, NodeState>,
    #[serde(default)]
    pub artifacts: Vec<PipelineArtifact>,
}

// --- detection -----------------------------------------------------

fn python_module_importable(executable: &str, module: &str) -> bool {
    crate::process_ext::hidden_command(executable).args(["-c", &format!("import {module}")]).output().map(|o| o.status.success()).unwrap_or(false)
}

pub fn detect(root: Option<&str>) -> PipelinesCapabilities {
    let python_executable = crate::domain::pyenv::project::module_python(root);
    let (kfp, tfx) = match python_executable.as_deref() {
        Some(exe) => (python_module_importable(exe, "kfp"), python_module_importable(exe, "tfx")),
        None => (false, false),
    };
    PipelinesCapabilities { python: python_executable.is_some(), python_executable, kfp, tfx }
}

// --- storage: .dlway/modules/mlops-pipelines/{pipelines/<id>.json, runs/<pipeline_id>/<run_id>.json} ---

fn module_dir(root: &str) -> PathBuf {
    Path::new(root).join(".dlway").join("modules").join("mlops-pipelines")
}

fn pipelines_dir(root: &str) -> PathBuf {
    module_dir(root).join("pipelines")
}

fn runs_dir(root: &str, pipeline_id: &str) -> PathBuf {
    module_dir(root).join("runs").join(pipeline_id)
}

fn safe_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.contains(['/', '\\']) || id.contains("..") {
        return Err(format!("invalid id: '{id}'"));
    }
    Ok(())
}

pub fn save_pipeline(root: &str, pipeline: &Pipeline) -> Result<(), String> {
    safe_id(&pipeline.id)?;
    let dir = pipelines_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(pipeline).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{}.json", pipeline.id)), text).map_err(|e| e.to_string())
}

pub fn get_pipeline(root: &str, pipeline_id: &str) -> Result<Pipeline, String> {
    safe_id(pipeline_id)?;
    let path = pipelines_dir(root).join(format!("{pipeline_id}.json"));
    let text = std::fs::read_to_string(&path).map_err(|_| format!("no such pipeline: {pipeline_id}"))?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

pub fn list_pipelines(root: &str) -> Result<Vec<Pipeline>, String> {
    let dir = pipelines_dir(root);
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut out = vec![];
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(pipeline) = serde_json::from_str::<Pipeline>(&text) {
                out.push(pipeline);
            }
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub fn delete_pipeline(root: &str, pipeline_id: &str) -> Result<(), String> {
    safe_id(pipeline_id)?;
    let path = pipelines_dir(root).join(format!("{pipeline_id}.json"));
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Resolves `..`/`.` purely lexically — same guard pattern used across
/// every other Track E module.
fn lexically_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn write_generated_code(root: &str, pipeline_id: &str, filename: &str, code: &str) -> Result<String, String> {
    safe_id(pipeline_id)?;
    if filename.is_empty() || filename.contains(['/', '\\']) || filename.contains("..") {
        return Err(format!("invalid filename: '{filename}'"));
    }
    let base = lexically_normalize(&module_dir(root).join("generated"));
    let dir = lexically_normalize(&base.join(pipeline_id));
    if !dir.starts_with(&base) {
        return Err(format!("pipeline id escapes {}", base.display()));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(filename);
    std::fs::write(&path, code).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().replace('\\', "/"))
}

pub fn save_run(root: &str, run: &PipelineRun) -> Result<(), String> {
    safe_id(&run.pipeline_id)?;
    safe_id(&run.id)?;
    let dir = runs_dir(root, &run.pipeline_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(run).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{}.json", run.id)), text).map_err(|e| e.to_string())
}

pub fn list_runs(root: &str, pipeline_id: &str) -> Result<Vec<PipelineRun>, String> {
    safe_id(pipeline_id)?;
    let dir = runs_dir(root, pipeline_id);
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut out = vec![];
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(run) = serde_json::from_str::<PipelineRun>(&text) {
                out.push(run);
            }
        }
    }
    out.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    Ok(out)
}

pub fn get_run(root: &str, pipeline_id: &str, run_id: &str) -> Result<PipelineRun, String> {
    safe_id(pipeline_id)?;
    safe_id(run_id)?;
    let path = runs_dir(root, pipeline_id).join(format!("{run_id}.json"));
    let text = std::fs::read_to_string(&path).map_err(|_| format!("no such run: {run_id}"))?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn sample_pipeline() -> Pipeline {
        Pipeline {
            id: "p1".to_string(),
            name: "train-eval-deploy".to_string(),
            target: PipelineTarget::Native,
            steps: vec![PipelineStep { id: "s1".to_string(), kind: "shell".to_string(), name: "prep".to_string(), params: Default::default(), inputs: vec![], outputs: vec!["data".to_string()] }],
            edges: vec![],
        }
    }

    #[test]
    fn detect_runs_without_panicking() {
        let caps = detect(None);
        let _ = caps.python;
    }

    #[test]
    fn target_serializes_to_the_exact_strings_the_ts_domain_type_expects() {
        assert_eq!(serde_json::to_string(&PipelineTarget::Native).unwrap(), "\"native\"");
        assert_eq!(serde_json::to_string(&PipelineTarget::Kfp).unwrap(), "\"kfp\"");
        assert_eq!(serde_json::to_string(&PipelineTarget::Tfx).unwrap(), "\"tfx\"");
    }

    #[test]
    fn save_get_list_and_delete_pipeline_round_trips() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        assert!(list_pipelines(root).unwrap().is_empty());

        let pipeline = sample_pipeline();
        save_pipeline(root, &pipeline).unwrap();
        assert_eq!(get_pipeline(root, "p1").unwrap().name, "train-eval-deploy");
        assert_eq!(list_pipelines(root).unwrap().len(), 1);

        delete_pipeline(root, "p1").unwrap();
        assert!(list_pipelines(root).unwrap().is_empty());
    }

    #[test]
    fn get_pipeline_errors_clearly_for_an_unknown_id() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let err = get_pipeline(root, "ghost").unwrap_err();
        assert!(err.contains("no such pipeline"));
    }

    #[test]
    fn save_pipeline_rejects_an_id_containing_traversal() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let mut pipeline = sample_pipeline();
        pipeline.id = "../evil".to_string();
        let err = save_pipeline(root, &pipeline).unwrap_err();
        assert!(err.contains("invalid id"));
    }

    #[test]
    fn write_generated_code_lands_under_the_guarded_generated_dir() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let path = write_generated_code(root, "p1", "pipeline.py", "print('hi')").unwrap();
        assert!(path.replace('\\', "/").ends_with(".dlway/modules/mlops-pipelines/generated/p1/pipeline.py"));
        assert!(Path::new(&path).is_file());
    }

    #[test]
    fn write_generated_code_rejects_a_filename_with_a_path_separator() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let err = write_generated_code(root, "p1", "../escape.py", "x").unwrap_err();
        assert!(err.contains("invalid filename"));
    }

    fn sample_run() -> PipelineRun {
        PipelineRun { id: "r1".to_string(), pipeline_id: "p1".to_string(), status: "running".to_string(), started_at: "2026-01-01T00:00:00Z".to_string(), node_states: Default::default(), artifacts: vec![] }
    }

    #[test]
    fn save_list_and_get_run_round_trips() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        assert!(list_runs(root, "p1").unwrap().is_empty());

        save_run(root, &sample_run()).unwrap();
        assert_eq!(list_runs(root, "p1").unwrap().len(), 1);
        assert_eq!(get_run(root, "p1", "r1").unwrap().status, "running");
    }

    #[test]
    fn save_run_updates_are_persisted_on_re_save() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let mut run = sample_run();
        save_run(root, &run).unwrap();
        run.status = "success".to_string();
        save_run(root, &run).unwrap();
        assert_eq!(get_run(root, "p1", "r1").unwrap().status, "success");
        assert_eq!(list_runs(root, "p1").unwrap().len(), 1);
    }

    #[test]
    fn get_run_errors_clearly_for_an_unknown_run() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let err = get_run(root, "p1", "ghost").unwrap_err();
        assert!(err.contains("no such run"));
    }
}
