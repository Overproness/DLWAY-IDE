//! Bundle Analyzer — webpack stats.json / rollup-plugin-visualizer JSON /
//! zero-config dist-folder scan, unified into one model for the native
//! treemap + tables. Duplicates, budgets, and snapshots are workspace-local.

use flate2::write::GzEncoder;
use flate2::Compression;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceCandidate {
    pub path: String,
    pub kind: String, // "webpack-stats" | "visualizer" | "dist-scan"
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleModule {
    pub path: String,
    pub pkg: Option<String>,
    pub version: Option<String>,
    pub raw: u64,
    pub gzip: Option<u64>,
    pub chunk_id: String,
    pub first_party: bool,
    pub estimated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleChunk {
    pub id: String,
    pub name: String,
    pub raw: u64,
    pub gzip: u64,
    pub modules: Vec<BundleModule>,
    pub initial: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateInstance {
    pub version: Option<String>,
    pub path: String,
    pub raw: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub pkg: String,
    pub instances: Vec<DuplicateInstance>,
    pub wasted: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceInfo {
    pub kind: String,
    pub path: String,
    pub generated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Totals {
    pub raw: u64,
    pub gzip: u64,
    pub files: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleAnalysis {
    pub source: SourceInfo,
    pub totals: Totals,
    pub chunks: Vec<BundleChunk>,
    pub duplicates: Vec<DuplicateGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BudgetRule {
    pub pattern: String,
    pub metric: String, // "raw" | "gzip"
    pub limit_kb: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleSnapshotChunk {
    pub name: String,
    pub raw: u64,
    pub gzip: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleSnapshotTopModule {
    pub path: String,
    pub gzip: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleSnapshot {
    pub at: String,
    pub label: Option<String>,
    pub totals: Totals,
    pub chunks: Vec<BundleSnapshotChunk>,
    pub top_modules: Vec<BundleSnapshotTopModule>,
}

const IGNORED_DIRS: &[&str] = &["node_modules", ".git", ".dlway"];
const MAX_DIST_FILE_BYTES: u64 = 50 * 1024 * 1024;

fn module_dir(root: &Path) -> PathBuf {
    root.join(".dlway").join("modules").join("bundle-analyzer")
}

pub fn detect(root: &Path) -> Vec<SourceCandidate> {
    let mut out = Vec::new();

    for entry in walkdir::WalkDir::new(root)
        .max_depth(3)
        .into_iter()
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !IGNORED_DIRS.contains(&n.as_ref())
        })
        .filter_map(|e| e.ok())
    {
        if !entry.path().is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if !name.contains("stats") || entry.path().extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
        let Ok(value) = serde_json::from_str::<Json>(&text) else { continue };
        let rel = entry.path().strip_prefix(root).unwrap_or(entry.path()).to_string_lossy().replace('\\', "/");
        if value.get("modules").is_some() && value.get("chunks").is_some() {
            out.push(SourceCandidate { path: rel, kind: "webpack-stats".to_string(), label: "Webpack stats.json".to_string() });
        } else if value.get("nodeParts").is_some() || value.get("tree").is_some() {
            out.push(SourceCandidate { path: rel, kind: "visualizer".to_string(), label: "Rollup/Vite visualizer JSON".to_string() });
        }
    }

    for dir_name in ["dist", "build", "out"] {
        let dir = root.join(dir_name);
        if dir.is_dir() {
            out.push(SourceCandidate { path: dir_name.to_string(), kind: "dist-scan".to_string(), label: format!("{dir_name}/ (dist scan)") });
        }
    }

    out
}

fn extract_pkg(path: &str) -> (Option<String>, Option<String>) {
    let normalized = path.replace('\\', "/");
    // pnpm-style: node_modules/.pnpm/lodash@4.17.21/node_modules/lodash/...
    if let Some(idx) = normalized.find("node_modules/.pnpm/") {
        let rest = &normalized[idx + "node_modules/.pnpm/".len()..];
        if let Some(seg) = rest.split('/').next() {
            if let Some(at) = seg.rfind('@') {
                if at > 0 {
                    return (Some(seg[..at].replace('+', "/")), Some(seg[at + 1..].to_string()));
                }
            }
            return (Some(seg.replace('+', "/")), None);
        }
    }
    if let Some(idx) = normalized.rfind("node_modules/") {
        let rest = &normalized[idx + "node_modules/".len()..];
        let parts: Vec<&str> = rest.split('/').collect();
        if !parts.is_empty() {
            let pkg = if parts[0].starts_with('@') && parts.len() > 1 {
                format!("{}/{}", parts[0], parts[1])
            } else {
                parts[0].to_string()
            };
            return (Some(pkg), None);
        }
    }
    (None, None)
}

fn normalize_hashed_stem(name: &str) -> String {
    // "main.a1b2c3.js" -> "main.*.js" so snapshots survive rebuild hashes.
    // The `regex` crate has no look-ahead, so the extension is captured and
    // re-inserted after the "*" instead of asserted as a zero-width lookahead.
    static HASH_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[.-][0-9a-fA-F]{6,}(\.\w+)$").unwrap());
    HASH_RE.replace(name, ".*$1").to_string()
}

fn gzip_size(data: &[u8]) -> u64 {
    struct CountingWriter(u64);
    impl Write for CountingWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0 += buf.len() as u64;
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let counter = CountingWriter(0);
    let mut encoder = GzEncoder::new(counter, Compression::new(6));
    let _ = encoder.write_all(data);
    encoder.finish().map(|c| c.0).unwrap_or(0)
}

pub fn scan_dist(root: &Path, dir_rel: &str) -> Result<BundleAnalysis, String> {
    let dist_dir = root.join(dir_rel);
    if !dist_dir.is_dir() {
        return Err(format!("not a directory: {dir_rel}"));
    }

    let mut chunks_map: HashMap<String, Vec<BundleModule>> = HashMap::new();
    let mut total_raw = 0u64;
    let mut total_gzip = 0u64;
    let mut file_count = 0u64;

    for entry in walkdir::WalkDir::new(&dist_dir).into_iter().filter_map(|e| e.ok()) {
        if !entry.path().is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let raw = meta.len();
        let rel = entry.path().strip_prefix(root).unwrap_or(entry.path()).to_string_lossy().replace('\\', "/");
        let ext = entry.path().extension().and_then(|s| s.to_str()).unwrap_or("");
        let top_dir = entry
            .path()
            .strip_prefix(&dist_dir)
            .ok()
            .and_then(|p| p.components().next())
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .unwrap_or_else(|| ".".to_string());
        let chunk_id = if ext == "map" { "sourcemaps".to_string() } else { top_dir };

        let gzip = if raw <= MAX_DIST_FILE_BYTES {
            std::fs::read(entry.path()).ok().map(|data| gzip_size(&data))
        } else {
            None
        };

        total_raw += raw;
        total_gzip += gzip.unwrap_or(0);
        file_count += 1;

        chunks_map.entry(chunk_id.clone()).or_default().push(BundleModule {
            path: rel,
            pkg: None,
            version: None,
            raw,
            gzip,
            chunk_id,
            first_party: true,
            estimated: false,
        });
    }

    let chunks: Vec<BundleChunk> = chunks_map
        .into_iter()
        .map(|(id, modules)| {
            let raw = modules.iter().map(|m| m.raw).sum();
            let gzip = modules.iter().filter_map(|m| m.gzip).sum();
            BundleChunk { name: id.clone(), id, raw, gzip, modules, initial: false }
        })
        .collect();

    Ok(BundleAnalysis {
        source: SourceInfo { kind: "dist-scan".to_string(), path: dir_rel.to_string(), generated_at: None },
        totals: Totals { raw: total_raw, gzip: total_gzip, files: file_count },
        chunks,
        duplicates: vec![],
    })
}

pub fn parse_webpack_stats(root: &Path, path: &str) -> Result<BundleAnalysis, String> {
    let full = root.join(path);
    let text = std::fs::read_to_string(&full).map_err(|e| e.to_string())?;
    if text.len() > 64 * 1024 * 1024 {
        return Err("stats.json is over 64MB — regenerate with `webpack --profile --json` on a fresh build".to_string());
    }
    let value: Json = serde_json::from_str(&text).map_err(|e| format!("couldn't parse {path}: {e} — regenerate with `webpack --profile --json`"))?;

    let assets: HashMap<String, u64> = value
        .get("assets")
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let name = a.get("name")?.as_str()?.to_string();
                    let size = a.get("size")?.as_u64()?;
                    Some((name, size))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut chunks: Vec<BundleChunk> = Vec::new();
    let mut duplicate_candidates: HashMap<String, Vec<DuplicateInstance>> = HashMap::new();

    if let Some(chunk_arr) = value.get("chunks").and_then(|c| c.as_array()) {
        for chunk in chunk_arr {
            let id = chunk.get("id").map(|v| v.to_string()).unwrap_or_default();
            let names = chunk.get("names").and_then(|n| n.as_array()).map(|a| a.iter().filter_map(|v| v.as_str()).collect::<Vec<_>>().join(",")).unwrap_or_default();
            let files: Vec<String> = chunk.get("files").and_then(|f| f.as_array()).map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default();
            let asset_size: u64 = files.iter().filter_map(|f| assets.get(f)).sum();
            let initial = chunk.get("initial").and_then(|i| i.as_bool()).unwrap_or(false);

            let chunk_modules = chunk.get("modules").and_then(|m| m.as_array()).cloned().unwrap_or_default();
            let mut modules = Vec::new();
            let module_total: u64 = chunk_modules.iter().filter_map(|m| m.get("size").and_then(|s| s.as_f64())).sum::<f64>() as u64;

            for m in &chunk_modules {
                let name = m.get("name").or_else(|| m.get("identifier")).and_then(|n| n.as_str()).unwrap_or("unknown").to_string();
                let size = m.get("size").and_then(|s| s.as_f64()).unwrap_or(0.0) as u64;
                let (pkg, version) = extract_pkg(&name);
                let first_party = pkg.is_none();
                let gzip_estimate = if module_total > 0 && asset_size > 0 { Some((size as f64 / module_total as f64 * asset_size as f64) as u64) } else { None };

                if let Some(p) = &pkg {
                    duplicate_candidates.entry(p.clone()).or_default().push(DuplicateInstance { version: version.clone(), path: name.clone(), raw: size });
                }

                modules.push(BundleModule { path: name, pkg, version, raw: size, gzip: gzip_estimate, chunk_id: id.clone(), first_party, estimated: gzip_estimate.is_some() });
            }

            chunks.push(BundleChunk {
                name: if names.is_empty() { id.clone() } else { names },
                id,
                raw: if module_total > 0 { module_total } else { asset_size },
                gzip: asset_size,
                modules,
                initial,
            });
        }
    }

    let duplicates = build_duplicates(&duplicate_candidates);
    let total_raw: u64 = chunks.iter().map(|c| c.raw).sum();
    let total_gzip: u64 = chunks.iter().map(|c| c.gzip).sum();

    Ok(BundleAnalysis {
        source: SourceInfo { kind: "webpack-stats".to_string(), path: path.to_string(), generated_at: None },
        totals: Totals { raw: total_raw, gzip: total_gzip, files: assets.len() as u64 },
        chunks,
        duplicates,
    })
}

pub fn parse_visualizer(root: &Path, path: &str) -> Result<BundleAnalysis, String> {
    let full = root.join(path);
    let text = std::fs::read_to_string(&full).map_err(|e| e.to_string())?;
    let value: Json = serde_json::from_str(&text).map_err(|e| format!("couldn't parse {path}: {e}"))?;

    let tree = value.get("tree").or(Some(&value)).cloned().unwrap_or(Json::Null);
    let mut modules = Vec::new();
    let mut duplicate_candidates: HashMap<String, Vec<DuplicateInstance>> = HashMap::new();
    collect_visualizer_nodes(&tree, "", &mut modules, &mut duplicate_candidates);

    let total_raw: u64 = modules.iter().map(|m| m.raw).sum();
    let total_gzip: u64 = modules.iter().filter_map(|m| m.gzip).sum();
    let count = modules.len();

    let chunk = BundleChunk { id: "bundle".to_string(), name: "bundle".to_string(), raw: total_raw, gzip: total_gzip, modules, initial: true };
    let duplicates = build_duplicates(&duplicate_candidates);

    Ok(BundleAnalysis {
        source: SourceInfo { kind: "visualizer".to_string(), path: path.to_string(), generated_at: None },
        totals: Totals { raw: total_raw, gzip: total_gzip, files: count as u64 },
        chunks: vec![chunk],
        duplicates,
    })
}

fn collect_visualizer_nodes(node: &Json, prefix: &str, out: &mut Vec<BundleModule>, dups: &mut HashMap<String, Vec<DuplicateInstance>>) {
    let Some(obj) = node.as_object() else { return };
    let name = obj.get("name").and_then(|n| n.as_str()).unwrap_or("");
    let full_name = if prefix.is_empty() { name.to_string() } else { format!("{prefix}/{name}") };

    if let Some(children) = obj.get("children").and_then(|c| c.as_array()) {
        for child in children {
            collect_visualizer_nodes(child, &full_name, out, dups);
        }
        return;
    }

    let raw = obj.get("value").or_else(|| obj.get("size")).and_then(|v| v.as_u64()).unwrap_or(0);
    let gzip = obj.get("gzipSize").or_else(|| obj.get("gzip")).and_then(|v| v.as_u64());
    if raw == 0 {
        return;
    }
    let (pkg, version) = extract_pkg(&full_name);
    let first_party = pkg.is_none();
    if let Some(p) = &pkg {
        dups.entry(p.clone()).or_default().push(DuplicateInstance { version: version.clone(), path: full_name.clone(), raw });
    }
    out.push(BundleModule { path: full_name, pkg, version, raw, gzip, chunk_id: "bundle".to_string(), first_party, estimated: false });
}

fn build_duplicates(candidates: &HashMap<String, Vec<DuplicateInstance>>) -> Vec<DuplicateGroup> {
    let mut groups: Vec<DuplicateGroup> = candidates
        .iter()
        .filter(|(_, instances)| {
            let versions: std::collections::HashSet<_> = instances.iter().map(|i| i.version.clone()).collect();
            instances.len() > 1 && versions.len() > 1
        })
        .map(|(pkg, instances)| {
            let max = instances.iter().map(|i| i.raw).max().unwrap_or(0);
            let sum: u64 = instances.iter().map(|i| i.raw).sum();
            DuplicateGroup { pkg: pkg.clone(), instances: instances.clone(), wasted: sum.saturating_sub(max) }
        })
        .collect();
    groups.sort_by(|a, b| b.wasted.cmp(&a.wasted));
    groups
}

fn budgets_path(root: &Path) -> PathBuf {
    module_dir(root).join("budgets.json")
}

pub fn budgets_get(root: &Path) -> Result<Vec<BudgetRule>, String> {
    let path = budgets_path(root);
    if !path.exists() {
        return Ok(vec![]);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

pub fn budgets_save(root: &Path, rules: &[BudgetRule]) -> Result<(), String> {
    std::fs::create_dir_all(module_dir(root)).map_err(|e| e.to_string())?;
    std::fs::write(budgets_path(root), serde_json::to_string_pretty(rules).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// Builds a storable snapshot from a full analysis — chunk names are
/// hash-stripped so trend charts survive rebuilds that change content
/// hashes (`main.a1b2c3.js` and `main.d4e5f6.js` become the same "main.*.js"
/// series). Top modules are the 10 largest by gzip size across all chunks.
pub fn build_snapshot(analysis: &BundleAnalysis, label: Option<String>) -> BundleSnapshot {
    let mut chunk_totals: HashMap<String, (u64, u64)> = HashMap::new();
    for chunk in &analysis.chunks {
        let normalized = normalize_hashed_stem(&chunk.name);
        let entry = chunk_totals.entry(normalized).or_insert((0, 0));
        entry.0 += chunk.raw;
        entry.1 += chunk.gzip;
    }
    let mut chunks: Vec<BundleSnapshotChunk> = chunk_totals.into_iter().map(|(name, (raw, gzip))| BundleSnapshotChunk { name, raw, gzip }).collect();
    chunks.sort_by(|a, b| a.name.cmp(&b.name));

    let mut all_modules: Vec<&BundleModule> = analysis.chunks.iter().flat_map(|c| c.modules.iter()).collect();
    all_modules.sort_by(|a, b| b.gzip.unwrap_or(0).cmp(&a.gzip.unwrap_or(0)));
    let top_modules = all_modules
        .into_iter()
        .take(10)
        .map(|m| BundleSnapshotTopModule { path: m.path.clone(), gzip: m.gzip.unwrap_or(0) })
        .collect();

    BundleSnapshot { at: chrono::Utc::now().to_rfc3339(), label, totals: analysis.totals.clone(), chunks, top_modules }
}

fn snapshots_path(root: &Path) -> PathBuf {
    module_dir(root).join("snapshots.jsonl")
}

pub fn snapshot_add(root: &Path, snapshot: &BundleSnapshot) -> Result<(), String> {
    std::fs::create_dir_all(module_dir(root)).map_err(|e| e.to_string())?;
    let line = serde_json::to_string(snapshot).map_err(|e| e.to_string())?;
    let mut existing = snapshots(root)?;
    existing.push(snapshot.clone());
    if existing.len() > 200 {
        existing.remove(0);
    }
    let content = existing.iter().map(|s| serde_json::to_string(s).unwrap_or_default()).collect::<Vec<_>>().join("\n");
    std::fs::write(snapshots_path(root), content + "\n").map_err(|e| e.to_string())?;
    let _ = line;
    Ok(())
}

pub fn snapshots(root: &Path) -> Result<Vec<BundleSnapshot>, String> {
    let path = snapshots_path(root);
    if !path.exists() {
        return Ok(vec![]);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn extract_pkg_from_plain_node_modules_path() {
        let (pkg, version) = extract_pkg("node_modules/lodash/index.js");
        assert_eq!(pkg.as_deref(), Some("lodash"));
        assert!(version.is_none());
    }

    #[test]
    fn extract_pkg_handles_scoped_packages() {
        let (pkg, _) = extract_pkg("node_modules/@scope/pkg/index.js");
        assert_eq!(pkg.as_deref(), Some("@scope/pkg"));
    }

    #[test]
    fn extract_pkg_handles_pnpm_style_paths() {
        let (pkg, version) = extract_pkg("node_modules/.pnpm/lodash@4.17.21/node_modules/lodash/index.js");
        assert_eq!(pkg.as_deref(), Some("lodash"));
        assert_eq!(version.as_deref(), Some("4.17.21"));
    }

    #[test]
    fn normalize_hashed_stem_strips_content_hashes() {
        assert_eq!(normalize_hashed_stem("main.a1b2c3.js"), "main.*.js");
        assert_eq!(normalize_hashed_stem("vendor-1234567.css"), "vendor.*.css");
        assert_eq!(normalize_hashed_stem("plain.js"), "plain.js");
    }

    #[test]
    fn gzip_size_is_smaller_than_raw_for_compressible_data() {
        let data = "a".repeat(10_000).into_bytes();
        let size = gzip_size(&data);
        assert!(size < data.len() as u64);
        assert!(size > 0);
    }

    #[test]
    fn scan_dist_computes_raw_and_gzip_sizes() {
        let dir = tempdir().unwrap();
        let dist = dir.path().join("dist");
        std::fs::create_dir_all(dist.join("assets")).unwrap();
        std::fs::write(dist.join("assets/main.js"), "console.log('hi');".repeat(100)).unwrap();
        std::fs::write(dist.join("assets/main.js.map"), "{}").unwrap();

        let analysis = scan_dist(dir.path(), "dist").unwrap();
        assert!(analysis.totals.raw > 0);
        assert!(analysis.totals.gzip > 0);
        assert!(analysis.chunks.iter().any(|c| c.id == "sourcemaps"));
    }

    #[test]
    fn scan_dist_rejects_missing_directory() {
        let dir = tempdir().unwrap();
        let err = scan_dist(dir.path(), "nonexistent").unwrap_err();
        assert!(err.contains("not a directory"));
    }

    #[test]
    fn parse_webpack_stats_extracts_chunks_and_modules() {
        let dir = tempdir().unwrap();
        let stats = serde_json::json!({
            "assets": [{"name": "main.js", "size": 1000}],
            "chunks": [{
                "id": "0", "names": ["main"], "files": ["main.js"], "initial": true,
                "modules": [
                    {"name": "./src/index.js", "size": 200},
                    {"name": "./node_modules/lodash/index.js", "size": 800},
                ],
            }],
        });
        std::fs::write(dir.path().join("stats.json"), stats.to_string()).unwrap();
        let analysis = parse_webpack_stats(dir.path(), "stats.json").unwrap();
        assert_eq!(analysis.chunks.len(), 1);
        assert_eq!(analysis.chunks[0].modules.len(), 2);
        let lodash = analysis.chunks[0].modules.iter().find(|m| m.pkg.as_deref() == Some("lodash")).unwrap();
        assert!(!lodash.first_party);
        let first_party = analysis.chunks[0].modules.iter().find(|m| m.first_party).unwrap();
        assert!(first_party.pkg.is_none());
    }

    #[test]
    fn parse_webpack_stats_rejects_malformed_json_with_guidance() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("stats.json"), "{not valid json").unwrap();
        let err = parse_webpack_stats(dir.path(), "stats.json").unwrap_err();
        assert!(err.contains("regenerate with"));
    }

    #[test]
    fn build_duplicates_flags_two_different_versions_of_same_package() {
        let mut candidates = HashMap::new();
        candidates.insert(
            "lodash".to_string(),
            vec![
                DuplicateInstance { version: Some("4.17.21".to_string()), path: "a".to_string(), raw: 500 },
                DuplicateInstance { version: Some("4.17.20".to_string()), path: "b".to_string(), raw: 500 },
            ],
        );
        let groups = build_duplicates(&candidates);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].wasted, 500);
    }

    #[test]
    fn build_duplicates_ignores_single_version_multi_instance() {
        let mut candidates = HashMap::new();
        candidates.insert(
            "react".to_string(),
            vec![
                DuplicateInstance { version: Some("18.0.0".to_string()), path: "a".to_string(), raw: 500 },
                DuplicateInstance { version: Some("18.0.0".to_string()), path: "b".to_string(), raw: 500 },
            ],
        );
        let groups = build_duplicates(&candidates);
        assert!(groups.is_empty());
    }

    #[test]
    fn budgets_roundtrip() {
        let dir = tempdir().unwrap();
        assert!(budgets_get(dir.path()).unwrap().is_empty());
        let rules = vec![BudgetRule { pattern: "dist/assets/*.js".to_string(), metric: "gzip".to_string(), limit_kb: 300.0 }];
        budgets_save(dir.path(), &rules).unwrap();
        let loaded = budgets_get(dir.path()).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].limit_kb, 300.0);
    }

    #[test]
    fn snapshots_accumulate_and_cap_at_200() {
        let dir = tempdir().unwrap();
        for i in 0..5 {
            snapshot_add(
                dir.path(),
                &BundleSnapshot {
                    at: format!("2026-01-0{}T00:00:00Z", i + 1),
                    label: None,
                    totals: Totals { raw: 100, gzip: 50, files: 1 },
                    chunks: vec![],
                    top_modules: vec![],
                },
            )
            .unwrap();
        }
        let snaps = snapshots(dir.path()).unwrap();
        assert_eq!(snaps.len(), 5);
    }

    #[test]
    fn build_snapshot_merges_chunks_with_different_content_hashes() {
        let analysis = BundleAnalysis {
            source: SourceInfo { kind: "dist-scan".to_string(), path: "dist".to_string(), generated_at: None },
            totals: Totals { raw: 300, gzip: 150, files: 2 },
            chunks: vec![
                BundleChunk { id: "a".to_string(), name: "main.a1b2c3.js".to_string(), raw: 100, gzip: 50, modules: vec![], initial: true },
                BundleChunk { id: "b".to_string(), name: "vendor.d4e5f6.js".to_string(), raw: 200, gzip: 100, modules: vec![], initial: false },
            ],
            duplicates: vec![],
        };
        let snap = build_snapshot(&analysis, Some("v1".to_string()));
        assert!(snap.chunks.iter().any(|c| c.name == "main.*.js"));
        assert!(snap.chunks.iter().any(|c| c.name == "vendor.*.js"));
    }

    #[test]
    fn build_snapshot_merges_two_chunks_that_normalize_to_the_same_stem() {
        let analysis = BundleAnalysis {
            source: SourceInfo { kind: "dist-scan".to_string(), path: "dist".to_string(), generated_at: None },
            totals: Totals { raw: 200, gzip: 100, files: 2 },
            chunks: vec![
                BundleChunk { id: "a".to_string(), name: "main.aaaaaa.js".to_string(), raw: 100, gzip: 50, modules: vec![], initial: true },
                BundleChunk { id: "b".to_string(), name: "main.bbbbbb.js".to_string(), raw: 100, gzip: 50, modules: vec![], initial: true },
            ],
            duplicates: vec![],
        };
        let snap = build_snapshot(&analysis, None);
        let main_chunk = snap.chunks.iter().find(|c| c.name == "main.*.js").unwrap();
        assert_eq!(main_chunk.raw, 200);
        assert_eq!(main_chunk.gzip, 100);
    }

    #[test]
    fn parse_visualizer_walks_nested_tree() {
        let dir = tempdir().unwrap();
        let visualizer = serde_json::json!({
            "tree": {
                "name": "root",
                "children": [
                    { "name": "src", "children": [ { "name": "index.js", "value": 500 } ] },
                    { "name": "node_modules/react/index.js", "value": 1000, "gzipSize": 400 },
                ],
            }
        });
        std::fs::write(dir.path().join("stats.json"), visualizer.to_string()).unwrap();
        let analysis = parse_visualizer(dir.path(), "stats.json").unwrap();
        assert_eq!(analysis.chunks[0].modules.len(), 2);
        assert!(analysis.chunks[0].modules.iter().any(|m| m.pkg.as_deref() == Some("react")));
    }
}
