//! Import-edge extraction + cycle detection for the Architecture Visualizer
//! module panel. Shares the same lightweight regex approach as `symbols.rs`
//! (not tree-sitter) — consistent with that file's precedent and fast
//! enough for the same file cap used by `workspace_architecture_layout`.

use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use super::symbols::FileSymbolEntry;

pub const MAX_FILES: usize = 60;
pub const SOURCE_EXTS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "py", "go", "c", "cpp", "cs", "java", "swift", "kt",
];
const IGNORED_DIRS: &[&str] = &["node_modules", "target", ".git", "dist", "build", ".next", "vendor"];

pub struct CollectedFile {
    pub abs_path: PathBuf,
    /// Workspace-relative path with forward slashes (stable across Windows/Unix).
    pub rel: String,
    pub symbols: Vec<FileSymbolEntry>,
}

/// Walks `root` the same way `workspace_architecture_layout` always has —
/// shallowest paths first, capped at `max_files`, skipping vendored dirs —
/// so import-graph output stays consistent with the containment layout.
pub fn collect_source_files(root: &Path, max_files: usize) -> (Vec<CollectedFile>, bool) {
    let mut candidates: Vec<PathBuf> = walkdir::WalkDir::new(root)
        .max_depth(6)
        .into_iter()
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !IGNORED_DIRS.contains(&n.as_ref())
        })
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_file())
        .filter(|e| {
            let ext = e.path().extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            SOURCE_EXTS.contains(&ext.as_str())
        })
        .map(|e| e.into_path())
        .collect();
    candidates.sort_by_key(|p| (p.components().count(), p.clone()));

    let truncated = candidates.len() > max_files;
    let mut files = Vec::new();
    for path in candidates {
        if files.len() >= max_files {
            break;
        }
        let Ok(symbols) = super::symbols::analyze_path(&path) else {
            continue;
        };
        if symbols.is_empty() {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        files.push(CollectedFile { abs_path: path, rel, symbols });
    }
    (files, truncated)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ImportEdge {
    pub from: String,
    pub to: String,
    pub line: u32,
    pub kind: String,
}

static TS_IMPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?m)^\s*import\s+(?:[^'";]*\s+from\s+)?['"]([^'"]+)['"]"#).unwrap()
});
static TS_REQUIRE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"require\(\s*['"]([^'"]+)['"]\s*\)"#).unwrap()
});
// Captures the (possibly dots-only) module path and the first imported
// name — `from X import Y` may mean "the submodule X.Y" or "the name Y
// inside package X", so resolution tries both (see resolve_python).
static PY_FROM_IMPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^\s*from\s+([.\w]*)\s+import\s+([a-zA-Z_]\w*)").unwrap()
});
static PY_IMPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^\s*import\s+([.\w]+)").unwrap()
});
static RUST_MOD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^\s*(?:pub\s+)?mod\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*;").unwrap()
});
static RUST_USE_CRATE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^\s*(?:pub\s+)?use\s+crate::([\w:]+)").unwrap()
});

fn line_number(content: &str, byte_offset: usize) -> u32 {
    content[..byte_offset.min(content.len())].bytes().filter(|b| *b == b'\n').count() as u32 + 1
}

/// Resolves a specifier found in `from_rel` against the known-file set
/// `rel_set`. Returns `None` for anything that isn't a workspace file
/// (external packages, stdlib, unresolvable dotted paths) — those are
/// counted separately, never rendered as edges.
fn resolve_ts_js(from_rel: &str, specifier: &str, rel_set: &HashSet<String>) -> Option<String> {
    if !(specifier.starts_with("./") || specifier.starts_with("../")) {
        return None; // bare specifier — external package.
    }
    let from_dir = Path::new(from_rel).parent().unwrap_or_else(|| Path::new(""));
    let joined = from_dir.join(specifier);
    let normalized = normalize_path(&joined);

    let candidates: Vec<String> = [
        normalized.clone(),
        format!("{normalized}.ts"),
        format!("{normalized}.tsx"),
        format!("{normalized}.js"),
        format!("{normalized}.jsx"),
        format!("{normalized}/index.ts"),
        format!("{normalized}/index.tsx"),
        format!("{normalized}/index.js"),
        format!("{normalized}/index.jsx"),
    ]
    .into();

    candidates.into_iter().find(|c| rel_set.contains(c))
}

/// Resolves the module part of a plain `import module` statement.
fn resolve_python(from_rel: &str, module: &str, rel_set: &HashSet<String>) -> Option<String> {
    resolve_python_path(from_rel, module, rel_set)
}

/// Resolves `from module import name` — tries `module.name` as a submodule
/// first (the common `from pkg import submodule` case), then falls back to
/// `module` itself (importing a plain symbol out of that package).
fn resolve_python_from_import(from_rel: &str, module: &str, name: &str, rel_set: &HashSet<String>) -> Option<String> {
    let dots = module.chars().take_while(|c| *c == '.').count();
    let rest = &module[dots..];
    let combined = if rest.is_empty() {
        format!("{}{}", ".".repeat(dots), name)
    } else {
        format!("{}{}.{}", ".".repeat(dots), rest, name)
    };
    resolve_python_path(from_rel, &combined, rel_set).or_else(|| resolve_python_path(from_rel, module, rel_set))
}

fn resolve_python_path(from_rel: &str, module: &str, rel_set: &HashSet<String>) -> Option<String> {
    let dots = module.chars().take_while(|c| *c == '.').count();
    let rest = &module[dots..];
    let base_dir: PathBuf = if dots > 0 {
        let mut dir = Path::new(from_rel).parent().unwrap_or_else(|| Path::new("")).to_path_buf();
        for _ in 1..dots {
            dir = dir.parent().unwrap_or_else(|| Path::new("")).to_path_buf();
        }
        dir
    } else {
        PathBuf::new()
    };
    let rel_module_path = rest.replace('.', "/");
    let joined = if rel_module_path.is_empty() { base_dir.clone() } else { base_dir.join(&rel_module_path) };
    let normalized = normalize_path(&joined);
    if normalized.is_empty() {
        return None;
    }

    let candidates = [format!("{normalized}.py"), format!("{normalized}/__init__.py")];
    candidates.into_iter().find(|c| rel_set.contains(c))
}

fn resolve_rust_mod(from_rel: &str, mod_name: &str, rel_set: &HashSet<String>) -> Option<String> {
    let from_dir = Path::new(from_rel).parent().unwrap_or_else(|| Path::new(""));
    let candidates = [
        normalize_path(&from_dir.join(format!("{mod_name}.rs"))),
        normalize_path(&from_dir.join(mod_name).join("mod.rs")),
    ];
    candidates.into_iter().find(|c| rel_set.contains(c))
}

fn resolve_rust_crate_path(path: &str, rel_set: &HashSet<String>) -> Option<String> {
    // `use crate::a::b::Thing` → try src/a/b.rs, src/a/b/mod.rs (drop the
    // final segment repeatedly since it's often an item, not a module).
    let segments: Vec<&str> = path.split("::").collect();
    for cut in (1..=segments.len()).rev() {
        let module_path = segments[..cut].join("/");
        let candidates = [
            format!("src/{module_path}.rs"),
            format!("src/{module_path}/mod.rs"),
        ];
        if let Some(hit) = candidates.into_iter().find(|c| rel_set.contains(c)) {
            return Some(hit);
        }
    }
    None
}

fn normalize_path(path: &Path) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for comp in path.components() {
        match comp {
            std::path::Component::ParentDir => {
                parts.pop();
            }
            std::path::Component::Normal(s) => parts.push(s.to_str().unwrap_or("")),
            _ => {}
        }
    }
    parts.join("/")
}

/// Extracts import edges from `content` (the file at `file_rel`, extension
/// `ext`) resolved against `rel_set`. Returns `(edges, external_count)`.
pub fn extract_imports(file_rel: &str, content: &str, ext: &str, rel_set: &HashSet<String>) -> (Vec<ImportEdge>, u32) {
    let mut edges = Vec::new();
    let mut external = 0u32;

    match ext {
        "ts" | "tsx" | "js" | "jsx" | "mjs" => {
            for cap in TS_IMPORT_RE.captures_iter(content) {
                let Some(m) = cap.get(1) else { continue };
                match resolve_ts_js(file_rel, m.as_str(), rel_set) {
                    Some(to) => edges.push(ImportEdge { from: file_rel.to_string(), to, line: line_number(content, m.start()), kind: "import".to_string() }),
                    None => external += 1,
                }
            }
            for cap in TS_REQUIRE_RE.captures_iter(content) {
                let Some(m) = cap.get(1) else { continue };
                match resolve_ts_js(file_rel, m.as_str(), rel_set) {
                    Some(to) => edges.push(ImportEdge { from: file_rel.to_string(), to, line: line_number(content, m.start()), kind: "require".to_string() }),
                    None => external += 1,
                }
            }
        }
        "py" => {
            for cap in PY_FROM_IMPORT_RE.captures_iter(content) {
                let (Some(module_m), Some(name_m)) = (cap.get(1), cap.get(2)) else { continue };
                match resolve_python_from_import(file_rel, module_m.as_str(), name_m.as_str(), rel_set) {
                    Some(to) => edges.push(ImportEdge { from: file_rel.to_string(), to, line: line_number(content, module_m.start()), kind: "import".to_string() }),
                    None => external += 1,
                }
            }
            for cap in PY_IMPORT_RE.captures_iter(content) {
                let Some(m) = cap.get(1) else { continue };
                match resolve_python(file_rel, m.as_str(), rel_set) {
                    Some(to) => edges.push(ImportEdge { from: file_rel.to_string(), to, line: line_number(content, m.start()), kind: "import".to_string() }),
                    None => external += 1,
                }
            }
        }
        "rs" => {
            for cap in RUST_MOD_RE.captures_iter(content) {
                let Some(m) = cap.get(1) else { continue };
                if let Some(to) = resolve_rust_mod(file_rel, m.as_str(), rel_set) {
                    edges.push(ImportEdge { from: file_rel.to_string(), to, line: line_number(content, m.start()), kind: "use".to_string() });
                }
            }
            for cap in RUST_USE_CRATE_RE.captures_iter(content) {
                let Some(m) = cap.get(1) else { continue };
                match resolve_rust_crate_path(m.as_str(), rel_set) {
                    Some(to) if to != file_rel => edges.push(ImportEdge { from: file_rel.to_string(), to, line: line_number(content, m.start()), kind: "use".to_string() }),
                    Some(_) => {}
                    None => external += 1,
                }
            }
        }
        _ => {}
    }

    (edges, external)
}

/// Tarjan's SCC over the resolved import graph. Returns one representative
/// cycle per non-trivial SCC (size > 1), capped at 50 cycles, each as an
/// ordered file-path list starting and ending at the same node.
pub fn find_cycles(nodes: &[String], edges: &[ImportEdge]) -> Vec<Vec<String>> {
    let mut adjacency: HashMap<&str, Vec<&str>> = HashMap::new();
    for n in nodes {
        adjacency.entry(n.as_str()).or_default();
    }
    for e in edges {
        adjacency.entry(e.from.as_str()).or_default().push(e.to.as_str());
    }

    let mut index_counter = 0usize;
    let mut stack: Vec<&str> = Vec::new();
    let mut on_stack: HashSet<&str> = HashSet::new();
    let mut indices: HashMap<&str, usize> = HashMap::new();
    let mut lowlink: HashMap<&str, usize> = HashMap::new();
    let mut sccs: Vec<Vec<&str>> = Vec::new();

    // Iterative Tarjan to avoid recursion-depth issues on large graphs.
    struct Frame<'a> {
        node: &'a str,
        child_iter_idx: usize,
    }

    for &start in adjacency.keys().collect::<Vec<_>>() {
        if indices.contains_key(start) {
            continue;
        }
        let mut call_stack: Vec<Frame> = vec![Frame { node: start, child_iter_idx: 0 }];
        indices.insert(start, index_counter);
        lowlink.insert(start, index_counter);
        index_counter += 1;
        stack.push(start);
        on_stack.insert(start);

        while let Some(frame) = call_stack.last_mut() {
            let node = frame.node;
            let neighbors = adjacency.get(node).cloned().unwrap_or_default();
            if frame.child_iter_idx < neighbors.len() {
                let next = neighbors[frame.child_iter_idx];
                frame.child_iter_idx += 1;
                if !indices.contains_key(next) {
                    indices.insert(next, index_counter);
                    lowlink.insert(next, index_counter);
                    index_counter += 1;
                    stack.push(next);
                    on_stack.insert(next);
                    call_stack.push(Frame { node: next, child_iter_idx: 0 });
                } else if on_stack.contains(next) {
                    let next_idx = indices[next];
                    let cur_low = lowlink[node];
                    lowlink.insert(node, cur_low.min(next_idx));
                }
            } else {
                call_stack.pop();
                if let Some(parent_frame) = call_stack.last() {
                    let parent = parent_frame.node;
                    let node_low = lowlink[node];
                    let parent_low = lowlink[parent];
                    lowlink.insert(parent, parent_low.min(node_low));
                }
                if lowlink[node] == indices[node] {
                    let mut scc = Vec::new();
                    loop {
                        let w = stack.pop().unwrap();
                        on_stack.remove(w);
                        scc.push(w);
                        if w == node {
                            break;
                        }
                    }
                    sccs.push(scc);
                }
            }
        }
    }

    let mut cycles: Vec<Vec<String>> = Vec::new();
    for scc in sccs {
        if scc.len() < 2 || cycles.len() >= 50 {
            continue;
        }
        // Find one concrete cycle within the SCC via DFS from an arbitrary node.
        let scc_set: HashSet<&str> = scc.iter().copied().collect();
        let start = scc[0];
        if let Some(path) = find_cycle_path(start, &adjacency, &scc_set) {
            cycles.push(path.into_iter().map(|s| s.to_string()).collect());
        }
    }
    cycles
}

fn find_cycle_path<'a>(
    start: &'a str,
    adjacency: &HashMap<&'a str, Vec<&'a str>>,
    scc_set: &HashSet<&'a str>,
) -> Option<Vec<&'a str>> {
    let mut path = vec![start];
    let mut visited: HashSet<&str> = HashSet::new();
    visited.insert(start);

    fn dfs<'a>(
        current: &'a str,
        start: &'a str,
        adjacency: &HashMap<&'a str, Vec<&'a str>>,
        scc_set: &HashSet<&'a str>,
        visited: &mut HashSet<&'a str>,
        path: &mut Vec<&'a str>,
    ) -> bool {
        for &next in adjacency.get(current).map(|v| v.as_slice()).unwrap_or(&[]) {
            if !scc_set.contains(next) {
                continue;
            }
            if next == start && path.len() > 1 {
                path.push(next);
                return true;
            }
            if visited.contains(next) {
                continue;
            }
            visited.insert(next);
            path.push(next);
            if dfs(next, start, adjacency, scc_set, visited, path) {
                return true;
            }
            path.pop();
        }
        false
    }

    if dfs(start, start, adjacency, scc_set, &mut visited, &mut path) {
        Some(path)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn rel_set(paths: &[&str]) -> HashSet<String> {
        paths.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn resolves_ts_relative_import() {
        let set = rel_set(&["src/a.ts", "src/b.ts"]);
        let (edges, ext) = extract_imports("src/a.ts", "import { x } from './b';", "ts", &set);
        assert_eq!(edges.len(), 1);
        assert_eq!(edges[0].to, "src/b.ts");
        assert_eq!(edges[0].kind, "import");
        assert_eq!(ext, 0);
    }

    #[test]
    fn resolves_ts_index_import() {
        let set = rel_set(&["src/a.ts", "src/utils/index.ts"]);
        let (edges, _) = extract_imports("src/a.ts", "import x from './utils';", "ts", &set);
        assert_eq!(edges.len(), 1);
        assert_eq!(edges[0].to, "src/utils/index.ts");
    }

    #[test]
    fn bare_specifier_counts_as_external_not_an_edge() {
        let set = rel_set(&["src/a.ts"]);
        let (edges, external) = extract_imports("src/a.ts", "import React from 'react';", "ts", &set);
        assert_eq!(edges.len(), 0);
        assert_eq!(external, 1);
    }

    #[test]
    fn resolves_python_from_import_with_relative_dots() {
        let set = rel_set(&["pkg/a.py", "pkg/b.py", "pkg/sub/c.py"]);
        let (edges, _) = extract_imports("pkg/sub/c.py", "from .. import b\n", "py", &set);
        assert_eq!(edges.len(), 1);
        assert_eq!(edges[0].to, "pkg/b.py");
    }

    #[test]
    fn resolves_python_absolute_module() {
        let set = rel_set(&["pkg/a.py", "pkg/b.py"]);
        let (edges, _) = extract_imports("pkg/a.py", "import pkg.b\n", "py", &set);
        assert_eq!(edges.len(), 1);
        assert_eq!(edges[0].to, "pkg/b.py");
    }

    #[test]
    fn resolves_rust_mod_declaration() {
        let set = rel_set(&["src/lib.rs", "src/foo.rs"]);
        let (edges, _) = extract_imports("src/lib.rs", "mod foo;\n", "rs", &set);
        assert_eq!(edges.len(), 1);
        assert_eq!(edges[0].to, "src/foo.rs");
    }

    #[test]
    fn resolves_rust_use_crate_path() {
        let set = rel_set(&["src/lib.rs", "src/domain/mod.rs", "src/domain/thing.rs"]);
        let (edges, _) = extract_imports("src/lib.rs", "use crate::domain::thing::Foo;\n", "rs", &set);
        assert_eq!(edges.len(), 1);
        assert_eq!(edges[0].to, "src/domain/thing.rs");
    }

    #[test]
    fn detects_a_simple_three_file_cycle() {
        let nodes = vec!["a.ts".to_string(), "b.ts".to_string(), "c.ts".to_string()];
        let edges = vec![
            ImportEdge { from: "a.ts".into(), to: "b.ts".into(), line: 1, kind: "import".into() },
            ImportEdge { from: "b.ts".into(), to: "c.ts".into(), line: 1, kind: "import".into() },
            ImportEdge { from: "c.ts".into(), to: "a.ts".into(), line: 1, kind: "import".into() },
        ];
        let cycles = find_cycles(&nodes, &edges);
        assert_eq!(cycles.len(), 1);
        assert_eq!(cycles[0].len(), 4); // a -> b -> c -> a
        assert_eq!(cycles[0].first(), cycles[0].last());
    }

    #[test]
    fn no_cycle_in_a_dag() {
        let nodes = vec!["a.ts".to_string(), "b.ts".to_string(), "c.ts".to_string()];
        let edges = vec![
            ImportEdge { from: "a.ts".into(), to: "b.ts".into(), line: 1, kind: "import".into() },
            ImportEdge { from: "b.ts".into(), to: "c.ts".into(), line: 1, kind: "import".into() },
        ];
        assert!(find_cycles(&nodes, &edges).is_empty());
    }

    #[test]
    fn self_import_is_not_a_cycle() {
        let nodes = vec!["a.ts".to_string()];
        let edges = vec![];
        assert!(find_cycles(&nodes, &edges).is_empty());
    }
}
