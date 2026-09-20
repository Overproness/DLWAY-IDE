//! Visual Model Builder backend: persists layer graphs and generated
//! PyTorch code under `.dlway/ml/models/` — the same directory ML Studio
//! (`domain::ai::ml_studio`, plan 02) already restricts custom-model
//! training to. Shape inference and PyTorch code generation are pure
//! TypeScript in the application layer (`modelBuilder/service.ts`); this
//! module is file IO only, by design (see plan 24 §5).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "ml-training-ui";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayerNode {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub params: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelGraph {
    pub name: String,
    pub input_shape: Vec<i64>,
    pub output_shape: Vec<i64>,
    #[serde(default)]
    pub nodes: Vec<LayerNode>,
    #[serde(default)]
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelGraphSummary {
    pub name: String,
    pub layer_count: i64,
    pub updated_at: String,
}

fn models_dir(root: &str) -> PathBuf {
    PathBuf::from(root).join(".dlway").join("ml").join("models")
}

/// Resolves `..`/`.` components purely lexically (no filesystem access).
/// Mirrors `ai::ml_studio::lexically_normalize` — duplicated rather than
/// imported since that helper is private to its module and this is the
/// same handful of lines; `Path::canonicalize()` can't be used here
/// because it errors on a not-yet-existing file (we call this before a
/// graph/code file has been written) and mixing canonicalized with plain
/// paths breaks `starts_with` on Windows (canonicalize adds `\\?\`).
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

fn safe_name(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.contains("..") {
        return Err(format!("invalid model name: '{name}'"));
    }
    Ok(name)
}

fn guarded_path(root: &str, name: &str, extension: &str) -> Result<PathBuf, String> {
    let name = safe_name(name)?;
    let dir = lexically_normalize(&models_dir(root));
    let candidate = lexically_normalize(&dir.join(format!("{name}{extension}")));
    if !candidate.starts_with(&dir) {
        return Err(format!("model name escapes {}", dir.display()));
    }
    Ok(candidate)
}

pub fn graph_get(root: &str, name: &str) -> Result<Option<ModelGraph>, String> {
    let path = guarded_path(root, name, ".graph.json")?;
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map(Some).map_err(|e| e.to_string())
}

pub fn graph_save(root: &str, name: &str, graph: &ModelGraph) -> Result<(), String> {
    let path = guarded_path(root, name, ".graph.json")?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(graph).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| e.to_string())
}

/// Writes the frontend-generated Python source; returns the absolute
/// path (forward-slashed) so the caller can hand it to
/// `ml_studio_validate_model_file` / set `model_path` for training.
pub fn write_code(root: &str, name: &str, code: &str) -> Result<String, String> {
    let path = guarded_path(root, name, ".py")?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, code).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().replace('\\', "/"))
}

pub fn list(root: &str) -> Result<Vec<ModelGraphSummary>, String> {
    let dir = models_dir(root);
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else { continue };
        let Some(name) = file_name.strip_suffix(".graph.json") else { continue };
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let Ok(graph) = serde_json::from_str::<ModelGraph>(&text) else { continue };
        let updated_at = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
            .unwrap_or_default();
        out.push(ModelGraphSummary { name: name.to_string(), layer_count: graph.nodes.len() as i64, updated_at });
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn sample_graph(name: &str) -> ModelGraph {
        ModelGraph {
            name: name.to_string(),
            input_shape: vec![20],
            output_shape: vec![2],
            nodes: vec![LayerNode { id: "a".into(), kind: "linear".into(), params: serde_json::Map::new() }],
            edges: vec![],
        }
    }

    #[test]
    fn graph_round_trips_through_save_and_get() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        graph_save(root, "mlp", &sample_graph("mlp")).unwrap();
        let loaded = graph_get(root, "mlp").unwrap().unwrap();
        assert_eq!(loaded.input_shape, vec![20]);
        assert_eq!(loaded.nodes.len(), 1);
    }

    #[test]
    fn graph_get_returns_none_for_a_never_saved_name() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        assert!(graph_get(root, "does-not-exist").unwrap().is_none());
    }

    #[test]
    fn write_code_lands_under_dlway_ml_models() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let path = write_code(root, "mlp", "def build_model(input_dim, output_dim, config):\n    pass\n").unwrap();
        assert!(path.replace('\\', "/").contains(".dlway/ml/models/mlp.py"));
        assert!(std::path::Path::new(&path).is_file());
    }

    #[test]
    fn guarded_path_rejects_traversal_in_the_name() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let err = graph_save(root, "../../evil", &sample_graph("evil")).unwrap_err();
        assert!(err.contains("invalid model name"));
    }

    #[test]
    fn guarded_path_rejects_a_name_containing_a_path_separator() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let err = write_code(root, "sub/evil", "x").unwrap_err();
        assert!(err.contains("invalid model name"));
    }

    #[test]
    fn list_is_empty_when_no_models_dir_exists_yet() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        assert_eq!(list(root).unwrap().len(), 0);
    }

    #[test]
    fn list_returns_saved_graphs_with_layer_counts() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        graph_save(root, "mlp", &sample_graph("mlp")).unwrap();
        graph_save(root, "cnn", &sample_graph("cnn")).unwrap();
        let summaries = list(root).unwrap();
        assert_eq!(summaries.len(), 2);
        assert!(summaries.iter().all(|s| s.layer_count == 1));
    }

    #[test]
    fn list_ignores_non_graph_json_files_in_the_models_dir() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        graph_save(root, "mlp", &sample_graph("mlp")).unwrap();
        write_code(root, "mlp", "pass").unwrap();
        std::fs::write(dir.path().join(".dlway/ml/models/notes.txt"), "hi").unwrap();
        let summaries = list(root).unwrap();
        assert_eq!(summaries.len(), 1);
    }
}
