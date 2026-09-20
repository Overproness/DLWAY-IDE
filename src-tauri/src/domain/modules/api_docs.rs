//! API Docs module — OpenAPI 3.0/3.1 (and read-only Swagger 2.0) spec
//! parsing into a unified model for native reference rendering, plus a
//! structural lint pass and a guarded "try it" HTTP client.

use serde::{Deserialize, Serialize};
use serde_json::Value as Json;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpecCandidate {
    pub path: String,
    pub version: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ApiInfo {
    pub title: String,
    pub version: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiTag {
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiParam {
    pub name: String,
    pub location: String, // "query" | "path" | "header" | "cookie" | "body" (swagger2)
    pub required: bool,
    pub schema_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiResponse {
    pub status: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiOperation {
    pub id: String,
    pub method: String,
    pub path: String,
    pub tag: String,
    pub operation_id: Option<String>,
    pub summary: Option<String>,
    pub deprecated: bool,
    pub parameters: Vec<ApiParam>,
    pub has_request_body: bool,
    pub responses: Vec<ApiResponse>,
    pub line: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum SchemaNode {
    #[serde(rename = "object")]
    Object { properties: Vec<(String, SchemaNode)>, required: Vec<String> },
    #[serde(rename = "array")]
    Array { items: Box<SchemaNode> },
    #[serde(rename = "primitive")]
    Primitive { type_name: String, format: Option<String> },
    #[serde(rename = "ref")]
    Ref { name: String, cyclic: bool },
    #[serde(rename = "one_of")]
    OneOf { variants: Vec<SchemaNode> },
    #[serde(rename = "unknown")]
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LintProblem {
    pub rule: String,
    pub severity: String, // "error" | "warning" | "info"
    pub message: String,
    pub line: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenApiModel {
    pub version: String,
    pub info: ApiInfo,
    pub servers: Vec<String>,
    pub tags: Vec<ApiTag>,
    pub operations: Vec<ApiOperation>,
    pub schemas: HashMap<String, SchemaNode>,
    pub problems: Vec<LintProblem>,
}

fn find_line(source: &str, needle: &str) -> Option<u32> {
    source.lines().position(|l| l.contains(needle)).map(|i| i as u32 + 1)
}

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

/// Confirms `path` (workspace-relative) stays inside `root` before any
/// read/write — specs can live anywhere in the repo, but never outside it.
fn guarded_spec_path(root: &Path, path: &str) -> Result<PathBuf, String> {
    let root_norm = lexically_normalize(root);
    let candidate = lexically_normalize(&root.join(path));
    if !candidate.starts_with(&root_norm) {
        return Err("spec path must stay inside the workspace root".to_string());
    }
    Ok(candidate)
}

pub fn read_text(root: &Path, path: &str) -> Result<String, String> {
    let full = guarded_spec_path(root, path)?;
    std::fs::read_to_string(&full).map_err(|e| e.to_string())
}

pub fn detect(root: &Path) -> Vec<SpecCandidate> {
    let patterns = ["openapi", "swagger"];
    let mut out = Vec::new();
    for entry in walkdir::WalkDir::new(root).max_depth(4).into_iter().filter_map(|e| e.ok()) {
        if out.len() >= 25 {
            break;
        }
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
        if !matches!(ext, "yaml" | "yml" | "json") {
            continue;
        }
        let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
        if !patterns.iter().any(|p| name.contains(p)) {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(path) else { continue };
        let Ok(value) = serde_yaml::from_str::<Json>(&content) else { continue };
        let (version, title) = match sniff_version_title(&value) {
            Some(v) => v,
            None => continue,
        };
        let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        out.push(SpecCandidate { path: rel, version, title });
    }
    out
}

fn sniff_version_title(value: &Json) -> Option<(String, String)> {
    let title = value
        .get("info")
        .and_then(|i| i.get("title"))
        .and_then(|t| t.as_str())
        .unwrap_or("Untitled API")
        .to_string();
    if let Some(v) = value.get("openapi").and_then(|v| v.as_str()) {
        let major_minor = v.splitn(3, '.').take(2).collect::<Vec<_>>().join(".");
        return Some((major_minor, title));
    }
    if value.get("swagger").and_then(|v| v.as_str()) == Some("2.0") {
        return Some(("2.0".to_string(), title));
    }
    None
}

pub fn parse_text(text: &str) -> Result<OpenApiModel, String> {
    let value: Json = serde_yaml::from_str(text).map_err(|e| format!("YAML/JSON parse error: {e}"))?;
    build_model(&value, text)
}

pub fn parse_file(root: &Path, path: &str) -> Result<OpenApiModel, String> {
    let text = read_text(root, path)?;
    parse_text(&text)
}

pub fn save_text(root: &Path, path: &str, text: &str) -> Result<u64, String> {
    let full = guarded_spec_path(root, path)?;
    std::fs::write(&full, text).map_err(|e| e.to_string())?;
    Ok(std::fs::metadata(&full)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0))
}

fn build_model(value: &Json, source: &str) -> Result<OpenApiModel, String> {
    let (version, is_swagger2) = if let Some(v) = value.get("openapi").and_then(|v| v.as_str()) {
        (v.splitn(3, '.').take(2).collect::<Vec<_>>().join("."), false)
    } else if value.get("swagger").and_then(|v| v.as_str()) == Some("2.0") {
        ("2.0".to_string(), true)
    } else {
        return Err("not an OpenAPI/Swagger document (missing openapi/swagger key)".to_string());
    };

    let info = ApiInfo {
        title: value.get("info").and_then(|i| i.get("title")).and_then(|t| t.as_str()).unwrap_or("Untitled").to_string(),
        version: value.get("info").and_then(|i| i.get("version")).and_then(|t| t.as_str()).unwrap_or("0.0.0").to_string(),
        description: value.get("info").and_then(|i| i.get("description")).and_then(|t| t.as_str()).map(String::from),
    };

    let servers: Vec<String> = if is_swagger2 {
        let scheme = value.get("schemes").and_then(|s| s.as_array()).and_then(|a| a.first()).and_then(|s| s.as_str()).unwrap_or("https");
        let host = value.get("host").and_then(|h| h.as_str()).unwrap_or("localhost");
        let base = value.get("basePath").and_then(|b| b.as_str()).unwrap_or("");
        vec![format!("{scheme}://{host}{base}")]
    } else {
        value
            .get("servers")
            .and_then(|s| s.as_array())
            .map(|arr| arr.iter().filter_map(|s| s.get("url").and_then(|u| u.as_str()).map(String::from)).collect())
            .unwrap_or_default()
    };

    let tags: Vec<ApiTag> = value
        .get("tags")
        .and_then(|t| t.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    let name = t.get("name").and_then(|n| n.as_str())?.to_string();
                    let description = t.get("description").and_then(|d| d.as_str()).map(String::from);
                    Some(ApiTag { name, description })
                })
                .collect()
        })
        .unwrap_or_default();

    let mut problems = Vec::new();
    let mut operations = Vec::new();
    let mut seen_operation_ids: HashMap<String, usize> = HashMap::new();

    let schema_container = if is_swagger2 { value.get("definitions") } else { value.get("components").and_then(|c| c.get("schemas")) };
    let ref_prefix = if is_swagger2 { "#/definitions/" } else { "#/components/schemas/" };

    if let Some(paths) = value.get("paths").and_then(|p| p.as_object()) {
        for (path_str, path_item) in paths {
            let Some(path_obj) = path_item.as_object() else { continue };
            // Path-level parameters apply to every method on this path.
            let path_level_params = path_obj.get("parameters").and_then(|p| p.as_array()).cloned().unwrap_or_default();

            for method in ["get", "post", "put", "patch", "delete", "options", "head"] {
                let Some(op) = path_obj.get(method) else { continue };
                let tag = op
                    .get("tags")
                    .and_then(|t| t.as_array())
                    .and_then(|a| a.first())
                    .and_then(|t| t.as_str())
                    .unwrap_or("default")
                    .to_string();
                let operation_id = op.get("operationId").and_then(|o| o.as_str()).map(String::from);
                let summary = op.get("summary").and_then(|s| s.as_str()).map(String::from);
                let deprecated = op.get("deprecated").and_then(|d| d.as_bool()).unwrap_or(false);

                let mut param_defs: Vec<Json> = path_level_params.clone();
                if let Some(op_params) = op.get("parameters").and_then(|p| p.as_array()) {
                    param_defs.extend(op_params.iter().cloned());
                }
                let parameters: Vec<ApiParam> = param_defs
                    .iter()
                    .filter_map(|p| {
                        let name = p.get("name").and_then(|n| n.as_str())?.to_string();
                        let location = p.get("in").and_then(|i| i.as_str()).unwrap_or("query").to_string();
                        let required = p.get("required").and_then(|r| r.as_bool()).unwrap_or(location == "path");
                        let schema_type = p
                            .get("schema")
                            .and_then(|s| s.get("type"))
                            .or_else(|| p.get("type"))
                            .and_then(|t| t.as_str())
                            .map(String::from);
                        Some(ApiParam { name, location, required, schema_type })
                    })
                    .collect();

                let has_request_body = op.get("requestBody").is_some()
                    || param_defs.iter().any(|p| p.get("in").and_then(|i| i.as_str()) == Some("body"));

                let responses: Vec<ApiResponse> = op
                    .get("responses")
                    .and_then(|r| r.as_object())
                    .map(|obj| {
                        obj.iter()
                            .map(|(status, body)| ApiResponse {
                                status: status.clone(),
                                description: body.get("description").and_then(|d| d.as_str()).unwrap_or("").to_string(),
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                let has_2xx = responses.iter().any(|r| r.status.starts_with('2'));
                let path_line_needle = format!("{path_str}:");
                let line = operation_id
                    .as_deref()
                    .and_then(|oid| find_line(source, oid))
                    .or_else(|| find_line(source, &path_line_needle))
                    .unwrap_or(0);

                let op_id_str = operation_id.clone().unwrap_or_else(|| format!("{method}_{path_str}"));
                let id = format!("{method}:{path_str}");

                if let Some(oid) = &operation_id {
                    if let Some(_prev) = seen_operation_ids.insert(oid.clone(), operations.len()) {
                        problems.push(LintProblem {
                            rule: "dup-operation-id".to_string(),
                            severity: "error".to_string(),
                            message: format!("Duplicate operationId '{oid}'"),
                            line: Some(line),
                        });
                    }
                } else {
                    problems.push(LintProblem {
                        rule: "missing-operation-id".to_string(),
                        severity: "warning".to_string(),
                        message: format!("{} {} has no operationId", method.to_uppercase(), path_str),
                        line: Some(line),
                    });
                }

                if !has_2xx {
                    problems.push(LintProblem {
                        rule: "missing-2xx".to_string(),
                        severity: "warning".to_string(),
                        message: format!("{} {} has no 2xx response", method.to_uppercase(), path_str),
                        line: Some(line),
                    });
                }

                // Path-param mismatch: every {param} in the path must have a matching "path" parameter, and vice versa.
                let declared_path_params: HashSet<&str> = parameters
                    .iter()
                    .filter(|p| p.location == "path")
                    .map(|p| p.name.as_str())
                    .collect();
                let template_params: HashSet<String> = extract_path_template_params(path_str);
                for missing in template_params.iter().filter(|p| !declared_path_params.contains(p.as_str())) {
                    problems.push(LintProblem {
                        rule: "path-param-mismatch".to_string(),
                        severity: "error".to_string(),
                        message: format!("{{{missing}}} in path {path_str} has no matching path parameter"),
                        line: Some(line),
                    });
                }
                for declared in declared_path_params.iter().filter(|p| !template_params.contains(**p)) {
                    problems.push(LintProblem {
                        rule: "path-param-mismatch".to_string(),
                        severity: "error".to_string(),
                        message: format!("path parameter '{declared}' is declared but not present in {path_str}"),
                        line: Some(line),
                    });
                }

                let _ = &op_id_str;
                operations.push(ApiOperation {
                    id,
                    method: method.to_string(),
                    path: path_str.clone(),
                    tag,
                    operation_id,
                    summary,
                    deprecated,
                    parameters,
                    has_request_body,
                    responses,
                    line,
                });
            }
        }
    }
    operations.sort_by(|a, b| (a.tag.clone(), a.path.clone(), a.method.clone()).cmp(&(b.tag.clone(), b.path.clone(), b.method.clone())));

    let mut schemas = HashMap::new();
    if let Some(container) = schema_container.and_then(|c| c.as_object()) {
        let all_names: HashSet<String> = container.keys().cloned().collect();
        for (name, def) in container {
            // Mark this schema's own name as "currently being resolved"
            // before descending into its properties — otherwise a direct
            // self-reference (Node.child: $ref Node) is never recognized
            // as cyclic, since `visiting` would still be empty when the
            // nested $ref is reached.
            let mut visiting = HashSet::new();
            visiting.insert(name.clone());
            let node = resolve_schema(def, container, ref_prefix, &mut visiting);
            schemas.insert(name.clone(), node);
        }
        // Orphan schema check: defined but never referenced by any operation response/requestBody or another schema.
        let referenced = collect_all_refs(value, ref_prefix);
        for name in &all_names {
            if !referenced.contains(name) {
                problems.push(LintProblem {
                    rule: "orphan-schema".to_string(),
                    severity: "info".to_string(),
                    message: format!("Schema '{name}' is defined but never referenced"),
                    line: find_line(source, name),
                });
            }
        }
    }

    if is_swagger2 {
        problems.push(LintProblem {
            rule: "swagger2".to_string(),
            severity: "info".to_string(),
            message: "This is a Swagger 2.0 document — shown read-only. Upgrade to OpenAPI 3.x for full editing support.".to_string(),
            line: None,
        });
    }

    Ok(OpenApiModel { version, info, servers, tags, operations, schemas, problems })
}

fn extract_path_template_params(path: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut chars = path.chars().peekable();
    let mut buf = String::new();
    let mut in_param = false;
    for c in path.chars() {
        if c == '{' {
            in_param = true;
            buf.clear();
        } else if c == '}' {
            if in_param {
                out.insert(buf.clone());
            }
            in_param = false;
        } else if in_param {
            buf.push(c);
        }
    }
    let _ = &mut chars;
    out
}

fn resolve_schema(def: &Json, container: &serde_json::Map<String, Json>, ref_prefix: &str, visiting: &mut HashSet<String>) -> SchemaNode {
    if let Some(r) = def.get("$ref").and_then(|r| r.as_str()) {
        if let Some(name) = r.strip_prefix(ref_prefix) {
            if visiting.contains(name) {
                return SchemaNode::Ref { name: name.to_string(), cyclic: true };
            }
            if let Some(target) = container.get(name) {
                visiting.insert(name.to_string());
                let _resolved = resolve_schema(target, container, ref_prefix, visiting);
                visiting.remove(name);
                return SchemaNode::Ref { name: name.to_string(), cyclic: false };
            }
            return SchemaNode::Ref { name: name.to_string(), cyclic: false };
        }
        return SchemaNode::Unknown;
    }

    if let Some(one_of) = def.get("oneOf").or_else(|| def.get("anyOf")).and_then(|o| o.as_array()) {
        let variants = one_of.iter().map(|v| resolve_schema(v, container, ref_prefix, visiting)).collect();
        return SchemaNode::OneOf { variants };
    }

    let type_name = def.get("type").and_then(|t| t.as_str()).unwrap_or("object");
    match type_name {
        "object" => {
            let required: Vec<String> = def
                .get("required")
                .and_then(|r| r.as_array())
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let properties: Vec<(String, SchemaNode)> = def
                .get("properties")
                .and_then(|p| p.as_object())
                .map(|obj| obj.iter().map(|(k, v)| (k.clone(), resolve_schema(v, container, ref_prefix, visiting))).collect())
                .unwrap_or_default();
            SchemaNode::Object { properties, required }
        }
        "array" => {
            let items = def.get("items").map(|i| resolve_schema(i, container, ref_prefix, visiting)).unwrap_or(SchemaNode::Unknown);
            SchemaNode::Array { items: Box::new(items) }
        }
        other => {
            let format = def.get("format").and_then(|f| f.as_str()).map(String::from);
            SchemaNode::Primitive { type_name: other.to_string(), format }
        }
    }
}

/// Walks the whole document collecting every `$ref` target name, for the
/// orphan-schema lint rule.
fn collect_all_refs(value: &Json, ref_prefix: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    fn walk(v: &Json, ref_prefix: &str, out: &mut HashSet<String>) {
        match v {
            Json::Object(map) => {
                if let Some(r) = map.get("$ref").and_then(|r| r.as_str()) {
                    if let Some(name) = r.strip_prefix(ref_prefix) {
                        out.insert(name.to_string());
                    }
                }
                for v in map.values() {
                    walk(v, ref_prefix, out);
                }
            }
            Json::Array(arr) => {
                for v in arr {
                    walk(v, ref_prefix, out);
                }
            }
            _ => {}
        }
    }
    walk(value, ref_prefix, &mut out);
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TryRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub allow_invalid_certs: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TryResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body_text: Option<String>,
    pub body_base64: Option<String>,
    pub elapsed_ms: u64,
    pub size: usize,
    pub truncated: bool,
}

const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

pub async fn try_request(req: TryRequest) -> Result<TryResponse, String> {
    let scheme_ok = req.url.starts_with("http://") || req.url.starts_with("https://");
    if !scheme_ok {
        return Err("only http:// and https:// URLs are allowed".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(req.timeout_ms.unwrap_or(30_000)))
        .danger_accept_invalid_certs(req.allow_invalid_certs)
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| e.to_string())?;

    let method = reqwest::Method::from_bytes(req.method.to_uppercase().as_bytes()).map_err(|e| e.to_string())?;
    let mut builder = client.request(method, &req.url);
    for (k, v) in &req.headers {
        builder = builder.header(k, v);
    }
    if let Some(body) = &req.body {
        builder = builder.body(body.clone());
    }

    let start = std::time::Instant::now();
    let resp = builder.send().await.map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let headers: Vec<(String, String)> = resp
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();
    let content_type = headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("content-type")).map(|(_, v)| v.clone()).unwrap_or_default();

    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    let truncated = bytes.len() > MAX_RESPONSE_BYTES;
    let capped = if truncated { &bytes[..MAX_RESPONSE_BYTES] } else { &bytes[..] };
    let elapsed_ms = start.elapsed().as_millis() as u64;

    let is_text = content_type.contains("json") || content_type.contains("text") || content_type.contains("xml") || content_type.is_empty();
    let (body_text, body_base64) = if is_text {
        (Some(String::from_utf8_lossy(capped).to_string()), None)
    } else {
        use base64::Engine;
        (None, Some(base64::engine::general_purpose::STANDARD.encode(capped)))
    };

    Ok(TryResponse { status, headers, body_text, body_base64, elapsed_ms, size: bytes.len(), truncated })
}

pub fn write_export(path: &str, html: &str) -> Result<(), String> {
    let p = PathBuf::from(path);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, html).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PETSTORE_30: &str = r#"
openapi: 3.0.0
info:
  title: Petstore
  version: "1.0"
servers:
  - url: https://api.example.com
tags:
  - name: pets
paths:
  /pets:
    get:
      tags: [pets]
      operationId: listPets
      responses:
        "200":
          description: ok
  /pets/{petId}:
    get:
      tags: [pets]
      operationId: getPet
      parameters:
        - name: petId
          in: path
          required: true
          schema:
            type: string
      responses:
        "200":
          description: ok
        "404":
          description: not found
components:
  schemas:
    Pet:
      type: object
      required: [id]
      properties:
        id:
          type: integer
        name:
          type: string
"#;

    #[test]
    fn parses_a_valid_openapi_30_document() {
        let model = parse_text(PETSTORE_30).unwrap();
        assert_eq!(model.version, "3.0");
        assert_eq!(model.info.title, "Petstore");
        assert_eq!(model.operations.len(), 2);
        assert!(model.schemas.contains_key("Pet"));
    }

    #[test]
    fn detects_missing_operation_id() {
        let spec = r#"
openapi: 3.0.0
info: { title: X, version: "1" }
paths:
  /x:
    get:
      responses: { "200": { description: ok } }
"#;
        let model = parse_text(spec).unwrap();
        assert!(model.problems.iter().any(|p| p.rule == "missing-operation-id"));
    }

    #[test]
    fn detects_duplicate_operation_id() {
        let spec = r#"
openapi: 3.0.0
info: { title: X, version: "1" }
paths:
  /a:
    get:
      operationId: dup
      responses: { "200": { description: ok } }
  /b:
    get:
      operationId: dup
      responses: { "200": { description: ok } }
"#;
        let model = parse_text(spec).unwrap();
        assert!(model.problems.iter().any(|p| p.rule == "dup-operation-id"));
    }

    #[test]
    fn detects_missing_2xx_response() {
        let spec = r#"
openapi: 3.0.0
info: { title: X, version: "1" }
paths:
  /a:
    get:
      operationId: onlyErrors
      responses: { "404": { description: nope } }
"#;
        let model = parse_text(spec).unwrap();
        assert!(model.problems.iter().any(|p| p.rule == "missing-2xx"));
    }

    #[test]
    fn detects_path_param_mismatch_undeclared() {
        let spec = r#"
openapi: 3.0.0
info: { title: X, version: "1" }
paths:
  /items/{itemId}:
    get:
      operationId: getItem
      responses: { "200": { description: ok } }
"#;
        let model = parse_text(spec).unwrap();
        assert!(model.problems.iter().any(|p| p.rule == "path-param-mismatch" && p.message.contains("itemId")));
    }

    #[test]
    fn detects_path_param_declared_but_not_in_path() {
        let spec = r#"
openapi: 3.0.0
info: { title: X, version: "1" }
paths:
  /items:
    get:
      operationId: getItems
      parameters:
        - name: itemId
          in: path
          required: true
          schema: { type: string }
      responses: { "200": { description: ok } }
"#;
        let model = parse_text(spec).unwrap();
        assert!(model.problems.iter().any(|p| p.rule == "path-param-mismatch" && p.message.contains("declared but not present")));
    }

    #[test]
    fn detects_orphan_schema() {
        let spec = r#"
openapi: 3.0.0
info: { title: X, version: "1" }
paths:
  /a:
    get:
      operationId: a
      responses: { "200": { description: ok } }
components:
  schemas:
    Unused:
      type: object
"#;
        let model = parse_text(spec).unwrap();
        assert!(model.problems.iter().any(|p| p.rule == "orphan-schema" && p.message.contains("Unused")));
    }

    #[test]
    fn resolves_cyclic_schema_without_infinite_loop() {
        let spec = r#"
openapi: 3.0.0
info: { title: X, version: "1" }
paths: {}
components:
  schemas:
    Node:
      type: object
      properties:
        child:
          $ref: '#/components/schemas/Node'
"#;
        let model = parse_text(spec).unwrap();
        let node = model.schemas.get("Node").unwrap();
        if let SchemaNode::Object { properties, .. } = node {
            let (_, child) = &properties[0];
            match child {
                SchemaNode::Ref { cyclic, .. } => assert!(*cyclic),
                _ => panic!("expected a Ref node for the cyclic child"),
            }
        } else {
            panic!("expected an Object node");
        }
    }

    #[test]
    fn parses_swagger_2_0_and_flags_it_read_only() {
        let spec = r#"
swagger: "2.0"
info: { title: Old API, version: "1" }
host: api.example.com
basePath: /v1
schemes: [https]
paths:
  /items:
    get:
      operationId: listItems
      responses: { "200": { description: ok } }
definitions:
  Item:
    type: object
"#;
        let model = parse_text(spec).unwrap();
        assert_eq!(model.version, "2.0");
        assert_eq!(model.servers, vec!["https://api.example.com/v1".to_string()]);
        assert!(model.problems.iter().any(|p| p.rule == "swagger2"));
    }

    #[test]
    fn rejects_non_openapi_documents() {
        let err = parse_text("just: a plain yaml file\n").unwrap_err();
        assert!(err.contains("not an OpenAPI"));
    }

    #[test]
    fn guarded_spec_path_rejects_traversal_outside_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let err = guarded_spec_path(root, "../../../etc/passwd").unwrap_err();
        assert!(err.contains("must stay inside"));
    }

    #[test]
    fn guarded_spec_path_accepts_a_real_file_inside_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("openapi.yaml"), "openapi: 3.0.0").unwrap();
        assert!(guarded_spec_path(root, "openapi.yaml").is_ok());
    }

    #[test]
    fn read_text_and_save_text_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        save_text(root, "spec.yaml", "openapi: 3.0.0\n").unwrap();
        let text = read_text(root, "spec.yaml").unwrap();
        assert_eq!(text, "openapi: 3.0.0\n");
    }

    #[test]
    fn extract_path_template_params_finds_all_braces() {
        let params = extract_path_template_params("/a/{id}/b/{subId}");
        assert!(params.contains("id"));
        assert!(params.contains("subId"));
        assert_eq!(params.len(), 2);
    }

    #[tokio::test]
    async fn try_request_rejects_non_http_schemes() {
        let req = TryRequest {
            method: "GET".to_string(),
            url: "file:///etc/passwd".to_string(),
            headers: vec![],
            body: None,
            timeout_ms: None,
            allow_invalid_certs: false,
        };
        let err = try_request(req).await.unwrap_err();
        assert!(err.contains("only http"));
    }
}
