//! Feature Store / Feast integration (plan 28). The registry reader is a
//! **native fallback only** in this version: it parses `feature_store.yaml`
//! + tree-sitter-scans `feature_repo/*.py` for `Entity`/`FeatureView`/
//! `FeatureService`/`*Source` definitions — no `feast` install needed, and
//! it's the only registry source (`feast registry-dump`'s JSON schema
//! isn't stable/verifiable enough across Feast versions to normalize with
//! confidence here, unlike DVC's simpler `status`/`dag`/`metrics`
//! commands — a deliberate, documented v1 cut). `feast apply`/
//! `materialize`/a generated-snippet `retrieve` all run through the shared
//! module job runner (`feast` is already allowlisted in `module_jobs.rs`)
//! — this module only detects the tool and reads its repo files.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "feature-store";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeastStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub repo_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeastFeature {
    pub name: String,
    pub dtype: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureView {
    pub name: String,
    pub entities: Vec<String>,
    pub features: Vec<FeastFeature>,
    pub ttl: Option<String>,
    pub source: Option<String>,
    pub online: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeastEntity {
    pub name: String,
    pub value_type: Option<String>,
    pub join_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureService {
    pub name: String,
    pub feature_views: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSource {
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FeastRegistry {
    pub project: Option<String>,
    pub entities: Vec<FeastEntity>,
    pub feature_views: Vec<FeatureView>,
    pub services: Vec<FeatureService>,
    pub sources: Vec<DataSource>,
}

// --- detection -----------------------------------------------------

fn find_feature_store_yaml(root: &str) -> Option<PathBuf> {
    for candidate in ["feature_store.yaml", "feature_repo/feature_store.yaml"] {
        let path = Path::new(root).join(candidate);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

pub fn detect(root: &str) -> FeastStatus {
    let installed = which::which("feast").is_ok();
    let version = if installed { version_string() } else { None };
    let repo_path = find_feature_store_yaml(root).map(|p| p.parent().unwrap_or(Path::new(root)).to_string_lossy().replace('\\', "/"));
    FeastStatus { installed, version, repo_path }
}

fn version_string() -> Option<String> {
    let out = crate::process_ext::hidden_command("feast").arg("version").output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

// --- native registry: feature_store.yaml + python-definition scan -------

fn text<'a>(node: tree_sitter::Node, source: &'a [u8]) -> &'a str {
    node.utf8_text(source).unwrap_or("")
}

fn call_kwargs<'a>(call: tree_sitter::Node<'a>, source: &[u8]) -> HashMap<String, tree_sitter::Node<'a>> {
    let mut out = HashMap::new();
    let Some(args) = call.child_by_field_name("arguments") else { return out };
    let mut cursor = args.walk();
    for child in args.children(&mut cursor) {
        if child.kind() == "keyword_argument" {
            if let (Some(name_node), Some(value_node)) = (child.child_by_field_name("name"), child.child_by_field_name("value")) {
                out.insert(text(name_node, source).to_string(), value_node);
            }
        }
    }
    out
}

/// tree-sitter-python's `string` node has `string_content` children on
/// modern grammar versions; falls back to trimming quote characters from
/// the raw text for older grammars/edge cases.
fn string_literal_value(node: tree_sitter::Node, source: &[u8]) -> Option<String> {
    if node.kind() != "string" {
        return None;
    }
    let mut cursor = node.walk();
    let content: Vec<&str> = node.children(&mut cursor).filter(|c| c.kind() == "string_content").map(|c| text(c, source)).collect();
    if !content.is_empty() {
        return Some(content.join(""));
    }
    Some(text(node, source).trim_matches(|c| c == '"' || c == '\'').to_string())
}

fn list_strings(node: tree_sitter::Node, source: &[u8]) -> Vec<String> {
    if node.kind() != "list" {
        return vec![];
    }
    let mut out = vec![];
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if let Some(s) = string_literal_value(child, source) {
            out.push(s);
        }
    }
    out
}

fn list_identifiers(node: tree_sitter::Node, source: &[u8]) -> Vec<String> {
    if node.kind() != "list" {
        return vec![];
    }
    let mut out = vec![];
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if child.kind() == "identifier" {
            out.push(text(child, source).to_string());
        }
    }
    out
}

/// Extracts `Field(name=..., dtype=...)` entries from a `schema=[...]` list.
fn parse_schema_fields(node: tree_sitter::Node, source: &[u8]) -> Vec<FeastFeature> {
    if node.kind() != "list" {
        return vec![];
    }
    let mut out = vec![];
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if child.kind() != "call" {
            continue;
        }
        let Some(func) = child.child_by_field_name("function") else { continue };
        if text(func, source) != "Field" {
            continue;
        }
        let kwargs = call_kwargs(child, source);
        let name = kwargs.get("name").and_then(|n| string_literal_value(*n, source)).unwrap_or_default();
        let dtype = kwargs.get("dtype").map(|n| text(*n, source).to_string()).unwrap_or_default();
        if !name.is_empty() {
            out.push(FeastFeature { name, dtype });
        }
    }
    out
}

const SOURCE_CLASS_NAMES: &[&str] = &["FileSource", "PushSource", "RequestSource", "KafkaSource", "SparkSource", "BigQuerySource", "SnowflakeSource"];

fn scan_python_file(path: &Path, registry: &mut FeastRegistry) {
    let Ok(source_text) = std::fs::read_to_string(path) else { return };
    let mut parser = tree_sitter::Parser::new();
    if parser.set_language(&tree_sitter_python::LANGUAGE.into()).is_err() {
        return;
    }
    let Some(tree) = parser.parse(&source_text, None) else { return };
    let source = source_text.as_bytes();
    let root_node = tree.root_node();

    // Maps a Python variable name (e.g. `driver_hourly_stats_view`) to the
    // Feast object's semantic `name=` string (e.g. `driver_hourly_stats`) —
    // these commonly diverge by convention (Feast's own quickstart suffixes
    // FeatureView variables with `_view`), so `entities=[...]`/
    // `features=[...]` references must be resolved through this map, not
    // stored as the raw identifier. Scoped per-file: a cross-file reference
    // falls back to the raw variable name, a reasonable degradation.
    let mut var_to_name: HashMap<String, String> = HashMap::new();

    let mut cursor = root_node.walk();
    for child in root_node.children(&mut cursor) {
        if child.kind() != "expression_statement" {
            continue;
        }
        let Some(assign) = child.child(0) else { continue };
        if assign.kind() != "assignment" {
            continue;
        }
        let (Some(target), Some(value)) = (assign.child_by_field_name("left"), assign.child_by_field_name("right")) else { continue };
        if target.kind() != "identifier" || value.kind() != "call" {
            continue;
        }
        let var_name = text(target, source).to_string();
        let Some(func) = value.child_by_field_name("function") else { continue };
        let class_name = text(func, source);
        let kwargs = call_kwargs(value, source);

        match class_name {
            "Entity" => {
                let name = kwargs.get("name").and_then(|n| string_literal_value(*n, source)).unwrap_or_else(|| var_name.clone());
                let join_key = kwargs
                    .get("join_keys")
                    .map(|n| list_strings(*n, source))
                    .and_then(|v| v.into_iter().next())
                    .or_else(|| kwargs.get("join_key").and_then(|n| string_literal_value(*n, source)));
                let value_type = kwargs.get("value_type").map(|n| text(*n, source).to_string());
                var_to_name.insert(var_name, name.clone());
                registry.entities.push(FeastEntity { name, value_type, join_key });
            }
            "FeatureView" | "StreamFeatureView" => {
                let name = kwargs.get("name").and_then(|n| string_literal_value(*n, source)).unwrap_or_else(|| var_name.clone());
                // `entities=[driver]` references the Entity *variable*, which is
                // commonly NOT the same string as that entity's `name=` value
                // once naming conventions diverge — resolved via `var_to_name`
                // rather than stored as the raw identifier.
                let entities = kwargs
                    .get("entities")
                    .map(|n| list_identifiers(*n, source))
                    .unwrap_or_default()
                    .into_iter()
                    .map(|v| var_to_name.get(&v).cloned().unwrap_or(v))
                    .collect();
                let features = kwargs.get("schema").map(|n| parse_schema_fields(*n, source)).unwrap_or_default();
                let ttl = kwargs.get("ttl").map(|n| text(*n, source).to_string());
                let source_ref = kwargs.get("source").map(|n| text(*n, source).to_string());
                let online = kwargs.get("online").map(|n| text(*n, source) == "True").unwrap_or(true);
                var_to_name.insert(var_name, name.clone());
                registry.feature_views.push(FeatureView { name, entities, features, ttl, source: source_ref, online });
            }
            "FeatureService" => {
                let name = kwargs.get("name").and_then(|n| string_literal_value(*n, source)).unwrap_or_else(|| var_name.clone());
                // Same variable-vs-name-string resolution as above — Feast's
                // own quickstart convention names the FeatureView variable
                // `<name>_view`, distinct from its `name=` string.
                let feature_views = kwargs
                    .get("features")
                    .map(|n| list_identifiers(*n, source))
                    .unwrap_or_default()
                    .into_iter()
                    .map(|v| var_to_name.get(&v).cloned().unwrap_or(v))
                    .collect();
                registry.services.push(FeatureService { name, feature_views });
            }
            other if SOURCE_CLASS_NAMES.contains(&other) => {
                var_to_name.insert(var_name.clone(), var_name.clone());
                registry.sources.push(DataSource { name: var_name, kind: other.to_string() });
            }
            _ => {}
        }
    }
}

/// Walks the feature repo directory for `.py` files (respecting
/// `.gitignore`) and extracts Feast definitions from each.
pub fn parse_registry(root: &str) -> FeastRegistry {
    let Some(yaml_path) = find_feature_store_yaml(root) else { return FeastRegistry::default() };
    let repo_dir = yaml_path.parent().unwrap_or_else(|| Path::new(root)).to_path_buf();
    let project = std::fs::read_to_string(&yaml_path)
        .ok()
        .and_then(|t| serde_yaml::from_str::<serde_yaml::Value>(&t).ok())
        .and_then(|v| v.get("project").and_then(|p| p.as_str()).map(|s| s.to_string()));

    let mut registry = FeastRegistry { project, ..Default::default() };
    let walker = ignore::WalkBuilder::new(&repo_dir).standard_filters(true).max_depth(Some(6)).build();
    for entry in walker.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) == Some("py") {
            scan_python_file(path, &mut registry);
        }
    }
    registry
}

/// Lists `.py` definition files (workspace-root-relative paths) under the
/// feature repo directory, for the Definitions view's file picker.
pub fn list_definition_files(root: &str) -> Vec<String> {
    let Some(yaml_path) = find_feature_store_yaml(root) else { return vec![] };
    let repo_dir = yaml_path.parent().unwrap_or_else(|| Path::new(root)).to_path_buf();
    let mut out = vec![];
    let walker = ignore::WalkBuilder::new(&repo_dir).standard_filters(true).max_depth(Some(6)).build();
    for entry in walker.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) == Some("py") {
            out.push(path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/"));
        }
    }
    out.sort();
    out
}

/// Resolves `..`/`.` purely lexically — same guard pattern used across
/// every other Track E module (dvc.rs/model_builder.rs/serving.rs).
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

fn guarded_repo_path(root: &str, rel_path: &str) -> Result<PathBuf, String> {
    let yaml_path = find_feature_store_yaml(root).ok_or("no feature_store.yaml found in this workspace")?;
    let repo_dir = lexically_normalize(&yaml_path.parent().unwrap_or_else(|| Path::new(root)).to_path_buf());
    let candidate = lexically_normalize(&Path::new(root).join(rel_path));
    if !candidate.starts_with(&repo_dir) {
        return Err(format!("path escapes the feature repo ({})", repo_dir.display()));
    }
    Ok(candidate)
}

pub fn read_definition_file(root: &str, rel_path: &str) -> Result<String, String> {
    let path = guarded_repo_path(root, rel_path)?;
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

pub fn write_definition_file(root: &str, rel_path: &str, content: &str) -> Result<(), String> {
    let path = guarded_repo_path(root, rel_path)?;
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

// --- retrieve snippet (guarded to .dlway/modules/feature-store/) -------

fn module_data_dir(root: &str) -> PathBuf {
    Path::new(root).join(".dlway").join("modules").join("feature-store")
}

pub fn write_snippet(root: &str, name: &str, code: &str) -> Result<String, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.contains("..") {
        return Err(format!("invalid name: '{name}'"));
    }
    let dir = module_data_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{name}.py"));
    std::fs::write(&path, code).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().replace('\\', "/"))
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
    fn detect_reports_no_repo_path_when_no_feature_store_yaml_exists() {
        let dir = TempDir::new().unwrap();
        let status = detect(dir.path().to_str().unwrap());
        assert!(status.repo_path.is_none());
    }

    #[test]
    fn detect_finds_a_feature_store_yaml_at_the_root() {
        let dir = TempDir::new().unwrap();
        write(&dir, "feature_store.yaml", "project: my_project\nregistry: data/registry.db\nprovider: local\n");
        let status = detect(dir.path().to_str().unwrap());
        assert!(status.repo_path.is_some());
    }

    #[test]
    fn detect_finds_a_feature_store_yaml_under_feature_repo() {
        let dir = TempDir::new().unwrap();
        write(&dir, "feature_repo/feature_store.yaml", "project: my_project\n");
        let status = detect(dir.path().to_str().unwrap());
        assert!(status.repo_path.unwrap().replace('\\', "/").ends_with("feature_repo"));
    }

    // The real, well-known Feast quickstart tutorial's `driver_hourly_stats`
    // example — representative of what a real feature repo's definitions
    // file looks like.
    const QUICKSTART_PY: &str = r#"
from datetime import timedelta
from feast import Entity, FeatureView, Field, FeatureService, FileSource
from feast.types import Float32, Int64

driver = Entity(name="driver", join_keys=["driver_id"])

driver_stats_source = FileSource(
    path="data/driver_stats.parquet",
    timestamp_field="event_timestamp",
)

driver_hourly_stats_view = FeatureView(
    name="driver_hourly_stats",
    entities=[driver],
    ttl=timedelta(days=7),
    schema=[
        Field(name="conv_rate", dtype=Float32),
        Field(name="acc_rate", dtype=Float32),
        Field(name="avg_daily_trips", dtype=Int64),
    ],
    online=True,
    source=driver_stats_source,
)

driver_activity_v1 = FeatureService(
    name="driver_activity_v1",
    features=[driver_hourly_stats_view],
)
"#;

    fn seed_quickstart(dir: &TempDir) {
        write(dir, "feature_repo/feature_store.yaml", "project: my_project\nregistry: data/registry.db\nprovider: local\n");
        write(dir, "feature_repo/features.py", QUICKSTART_PY);
    }

    #[test]
    fn parse_registry_extracts_the_project_name() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let registry = parse_registry(dir.path().to_str().unwrap());
        assert_eq!(registry.project.as_deref(), Some("my_project"));
    }

    #[test]
    fn parse_registry_extracts_the_entity_with_its_join_key() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let registry = parse_registry(dir.path().to_str().unwrap());
        assert_eq!(registry.entities.len(), 1);
        assert_eq!(registry.entities[0].name, "driver");
        assert_eq!(registry.entities[0].join_key.as_deref(), Some("driver_id"));
    }

    #[test]
    fn parse_registry_extracts_the_feature_view_with_its_schema_and_ttl() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let registry = parse_registry(dir.path().to_str().unwrap());
        assert_eq!(registry.feature_views.len(), 1);
        let view = &registry.feature_views[0];
        assert_eq!(view.name, "driver_hourly_stats");
        assert_eq!(view.entities, vec!["driver".to_string()]);
        assert_eq!(view.features.len(), 3);
        assert_eq!(view.features[0].name, "conv_rate");
        assert_eq!(view.features[0].dtype, "Float32");
        assert!(view.ttl.as_deref().unwrap().contains("timedelta"));
        assert!(view.online);
        assert_eq!(view.source.as_deref(), Some("driver_stats_source"));
    }

    #[test]
    fn parse_registry_extracts_the_feature_service_and_resolves_its_view_variable_to_the_semantic_name() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let registry = parse_registry(dir.path().to_str().unwrap());
        assert_eq!(registry.services.len(), 1);
        assert_eq!(registry.services[0].name, "driver_activity_v1");
        // The python variable is `driver_hourly_stats_view`, but the
        // FeatureView's own `name=` is `driver_hourly_stats` — the service
        // must reference the latter (resolved via var_to_name), matching
        // `registry.feature_views[0].name` so the relationship graph links
        // correctly instead of dangling on an unresolved identifier.
        assert_eq!(registry.services[0].feature_views, vec!["driver_hourly_stats".to_string()]);
    }

    #[test]
    fn parse_registry_resolves_entity_variable_names_that_differ_from_their_semantic_name() {
        let dir = TempDir::new().unwrap();
        write(&dir, "feature_repo/feature_store.yaml", "project: p\n");
        write(
            &dir,
            "feature_repo/features.py",
            r#"
from feast import Entity, FeatureView, Field
from feast.types import Int64

customer_entity = Entity(name="customer", join_keys=["customer_id"])

customer_view = FeatureView(
    name="customer_features",
    entities=[customer_entity],
    schema=[Field(name="lifetime_value", dtype=Int64)],
)
"#,
        );
        let registry = parse_registry(dir.path().to_str().unwrap());
        assert_eq!(registry.entities[0].name, "customer");
        // The FeatureView's `entities=[customer_entity]` references the
        // variable, which must resolve to the entity's semantic name
        // "customer" (not the raw identifier "customer_entity").
        assert_eq!(registry.feature_views[0].entities, vec!["customer".to_string()]);
    }

    #[test]
    fn parse_registry_extracts_the_data_source() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let registry = parse_registry(dir.path().to_str().unwrap());
        assert_eq!(registry.sources.len(), 1);
        assert_eq!(registry.sources[0].name, "driver_stats_source");
        assert_eq!(registry.sources[0].kind, "FileSource");
    }

    #[test]
    fn parse_registry_returns_default_when_no_feature_store_yaml_exists() {
        let dir = TempDir::new().unwrap();
        let registry = parse_registry(dir.path().to_str().unwrap());
        assert!(registry.entities.is_empty());
        assert!(registry.feature_views.is_empty());
    }

    #[test]
    fn parse_registry_ignores_non_feast_assignments() {
        let dir = TempDir::new().unwrap();
        write(&dir, "feature_repo/feature_store.yaml", "project: p\n");
        write(&dir, "feature_repo/util.py", "SOME_CONSTANT = 42\nother = SomeUnrelatedClass(x=1)\n");
        let registry = parse_registry(dir.path().to_str().unwrap());
        assert!(registry.entities.is_empty());
        assert!(registry.sources.is_empty());
    }

    #[test]
    fn list_definition_files_lists_root_relative_py_paths_under_the_repo() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let files = list_definition_files(dir.path().to_str().unwrap());
        assert_eq!(files, vec!["feature_repo/features.py".to_string()]);
    }

    #[test]
    fn list_definition_files_is_empty_when_no_feature_store_yaml_exists() {
        let dir = TempDir::new().unwrap();
        assert!(list_definition_files(dir.path().to_str().unwrap()).is_empty());
    }

    #[test]
    fn read_and_write_definition_file_round_trip_inside_the_repo() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let root = dir.path().to_str().unwrap();
        write_definition_file(root, "feature_repo/features.py", "# edited\n").unwrap();
        assert_eq!(read_definition_file(root, "feature_repo/features.py").unwrap(), "# edited\n");
    }

    #[test]
    fn write_definition_file_rejects_a_path_outside_the_feature_repo() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let root = dir.path().to_str().unwrap();
        let err = write_definition_file(root, "outside.py", "evil").unwrap_err();
        assert!(err.contains("escapes"));
    }

    #[test]
    fn write_definition_file_rejects_traversal_out_of_the_repo() {
        let dir = TempDir::new().unwrap();
        seed_quickstart(&dir);
        let root = dir.path().to_str().unwrap();
        let err = write_definition_file(root, "feature_repo/../../evil.py", "evil").unwrap_err();
        assert!(err.contains("escapes"));
    }

    #[test]
    fn write_snippet_lands_under_dlway_modules_feature_store() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let path = write_snippet(root, "retrieve", "print('hi')").unwrap();
        assert!(path.replace('\\', "/").ends_with(".dlway/modules/feature-store/retrieve.py"));
        assert!(Path::new(&path).is_file());
    }

    #[test]
    fn write_snippet_rejects_a_name_containing_traversal() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let err = write_snippet(root, "../evil", "x").unwrap_err();
        assert!(err.contains("invalid name"));
    }
}
