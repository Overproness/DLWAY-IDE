//! Code Docs Generator — detects TypeDoc/JSDoc, Sphinx, and rustdoc
//! toolchains, offers config scaffolding, and computes a native doc
//! coverage report (no external tool needed for coverage itself).

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::LazyLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunnerStatus {
    pub id: String, // "typedoc" | "jsdoc" | "sphinx" | "rustdoc"
    pub applicable: bool,
    pub tool_available: bool,
    pub tool_version: Option<String>,
    pub config_path: Option<String>,
    pub output_dir: Option<String>,
    pub install_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScaffoldFile {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirCoverage {
    pub dir: String,
    pub total: u32,
    pub documented: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileCoverage {
    pub path: String,
    pub total: u32,
    pub documented: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocCoverage {
    pub language: String,
    pub total: u32,
    pub documented: u32,
    pub by_dir: Vec<DirCoverage>,
    pub worst_files: Vec<FileCoverage>,
}

fn which(name: &str) -> bool {
    #[cfg(windows)]
    {
        Command::new("cmd").args(["/C", "where", name]).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        Command::new("sh").args(["-lc", &format!("command -v {name}")]).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }
}

fn tool_version(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        String::from_utf8_lossy(&out.stderr).trim().to_string().into()
    } else {
        Some(trimmed.to_string())
    }
}

pub fn detect(root: &Path) -> Vec<RunnerStatus> {
    let mut out = Vec::new();

    let package_json = root.join("package.json");
    let tsconfig = root.join("tsconfig.json");
    let has_ts = tsconfig.exists();
    let has_js_package = package_json.exists();

    if has_js_package {
        let typedoc_json = root.join("typedoc.json");
        let runner_id = if has_ts { "typedoc" } else { "jsdoc" };
        out.push(RunnerStatus {
            id: runner_id.to_string(),
            applicable: true,
            tool_available: which("npx"),
            tool_version: None,
            config_path: if typedoc_json.exists() { Some("typedoc.json".to_string()) } else { None },
            output_dir: Some(if runner_id == "typedoc" { "docs/api".to_string() } else { "docs/jsdoc".to_string() }),
            install_hint: if runner_id == "typedoc" { Some("npm i -D typedoc".to_string()) } else { Some("npm i -D jsdoc".to_string()) },
        });
    }

    let has_python = root.join("pyproject.toml").exists() || root.join("requirements.txt").exists() || root.join("setup.py").exists();
    if has_python {
        let conf_candidates = ["docs/conf.py", "doc/conf.py", "docs/sphinx/conf.py"];
        let config_path = conf_candidates.iter().find(|c| root.join(c).exists()).map(|s| s.to_string());
        out.push(RunnerStatus {
            id: "sphinx".to_string(),
            applicable: true,
            tool_available: which("sphinx-build") || which("python3") || which("python"),
            tool_version: tool_version("python3", &["-m", "sphinx", "--version"]).or_else(|| tool_version("python", &["-m", "sphinx", "--version"])),
            config_path,
            output_dir: Some("docs/sphinx/_build/html".to_string()),
            install_hint: Some("pip install sphinx".to_string()),
        });
    }

    if root.join("Cargo.toml").exists() {
        out.push(RunnerStatus {
            id: "rustdoc".to_string(),
            applicable: true,
            tool_available: which("cargo"),
            tool_version: tool_version("cargo", &["--version"]),
            config_path: None,
            output_dir: Some("target/doc".to_string()),
            install_hint: Some("install the Rust toolchain (rustup.rs)".to_string()),
        });
    }

    out
}

pub fn scaffold(root: &Path, runner: &str) -> Result<Vec<ScaffoldFile>, String> {
    match runner {
        "typedoc" => {
            let pkg_name = read_package_name(root).unwrap_or_else(|| "project".to_string());
            let content = serde_json::json!({
                "entryPoints": ["src/index.ts"],
                "out": "docs/api",
                "name": pkg_name,
                "excludePrivate": true,
                "excludeExternals": true,
            });
            Ok(vec![ScaffoldFile { path: "typedoc.json".to_string(), content: serde_json::to_string_pretty(&content).unwrap() }])
        }
        "sphinx" => {
            let project = read_package_name(root).unwrap_or_else(|| "Project".to_string());
            let conf_py = format!(
                "project = '{project}'\nextensions = ['sphinx.ext.autodoc', 'sphinx.ext.napoleon']\nhtml_theme = 'alabaster'\n"
            );
            let index_rst = format!(
                "{project} documentation\n{underline}\n\n.. toctree::\n   :maxdepth: 2\n\n",
                underline = "=".repeat(project.len() + 14)
            );
            Ok(vec![
                ScaffoldFile { path: "docs/sphinx/conf.py".to_string(), content: conf_py },
                ScaffoldFile { path: "docs/sphinx/index.rst".to_string(), content: index_rst },
            ])
        }
        "jsdoc" => {
            let content = serde_json::json!({
                "source": { "include": ["src"] },
                "opts": { "destination": "docs/jsdoc" },
            });
            Ok(vec![ScaffoldFile { path: "jsdoc.json".to_string(), content: serde_json::to_string_pretty(&content).unwrap() }])
        }
        "rustdoc" => Err("rustdoc needs no scaffold — just run it".to_string()),
        other => Err(format!("unknown runner '{other}'")),
    }
}

fn read_package_name(root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(root.join("package.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value.get("name").and_then(|n| n.as_str()).map(String::from)
}

pub fn write_scaffold(root: &Path, files: &[ScaffoldFile]) -> Result<Vec<String>, String> {
    let mut written = Vec::new();
    for f in files {
        let full = guarded_path(root, &f.path)?;
        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&full, &f.content).map_err(|e| e.to_string())?;
        written.push(f.path.clone());
    }
    Ok(written)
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

fn guarded_path(root: &Path, path: &str) -> Result<PathBuf, String> {
    let root_norm = lexically_normalize(root);
    let candidate = lexically_normalize(&root.join(path));
    if !candidate.starts_with(&root_norm) {
        return Err("scaffold path must stay inside the workspace root".to_string());
    }
    Ok(candidate)
}

pub fn count_pages(dir: &Path) -> usize {
    if !dir.is_dir() {
        return 0;
    }
    walkdir::WalkDir::new(dir)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("html"))
        .count()
}

// ── Doc coverage ──────────────────────────────────────────────────────────

static TS_EXPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^(export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|enum|const|type)\s+[A-Za-z_$][\w$]*)").unwrap()
});
static PY_DEF_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^(?:    )?(def|class)\s+[A-Za-z_]\w*").unwrap());
static RUST_PUB_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^\s*pub\s+(?:async\s+)?(fn|struct|enum|trait|mod)\s+[A-Za-z_]\w*").unwrap()
});

fn line_start_offsets(content: &str) -> Vec<usize> {
    let mut offsets = vec![0];
    for (i, b) in content.bytes().enumerate() {
        if b == b'\n' {
            offsets.push(i + 1);
        }
    }
    offsets
}

fn line_of(offsets: &[usize], pos: usize) -> usize {
    match offsets.binary_search(&pos) {
        Ok(i) => i,
        Err(i) => i.saturating_sub(1),
    }
}

/// True if the line(s) immediately preceding `line_idx` (0-based) contain a
/// doc comment: `/** */` block (TS/JS), `///`/`//!` (Rust), or the function
/// body's first statement is a docstring (Python — checked by the caller
/// since it needs the line *after*, not before).
fn has_preceding_block_or_line_comment(lines: &[&str], line_idx: usize, markers: &[&str]) -> bool {
    if line_idx == 0 {
        return false;
    }
    let mut i = line_idx;
    // Skip blank lines directly above (but not more than one, to match the
    // documented "comment separated by blank line counts as undocumented" rule).
    if i > 0 && lines[i - 1].trim().is_empty() {
        return false;
    }
    while i > 0 {
        i -= 1;
        let l = lines[i].trim();
        if markers.iter().any(|m| l.starts_with(m)) {
            return true;
        }
        if l.ends_with("*/") {
            // Walk back to the opening /** to confirm it's a doc block (not a random block comment) —
            // treat any /* ... */ ending here as documentation (simplification, documented).
            return true;
        }
        break;
    }
    false
}

fn coverage_for_ts_js(content: &str) -> (u32, u32) {
    let lines: Vec<&str> = content.lines().collect();
    let offsets = line_start_offsets(content);
    let mut total = 0;
    let mut documented = 0;
    for m in TS_EXPORT_RE.find_iter(content) {
        total += 1;
        let line_idx = line_of(&offsets, m.start());
        if has_preceding_block_or_line_comment(&lines, line_idx, &["/**", "//"]) {
            documented += 1;
        }
    }
    (total, documented)
}

fn coverage_for_rust(content: &str) -> (u32, u32) {
    let lines: Vec<&str> = content.lines().collect();
    let offsets = line_start_offsets(content);
    let mut total = 0;
    let mut documented = 0;
    for m in RUST_PUB_RE.find_iter(content) {
        total += 1;
        let line_idx = line_of(&offsets, m.start());
        if has_preceding_block_or_line_comment(&lines, line_idx, &["///", "//!"]) {
            documented += 1;
        }
    }
    (total, documented)
}

fn coverage_for_python(content: &str) -> (u32, u32) {
    let lines: Vec<&str> = content.lines().collect();
    let mut total = 0;
    let mut documented = 0;
    for m in PY_DEF_RE.find_iter(content) {
        total += 1;
        let start = m.start();
        let offsets = line_start_offsets(content);
        let line_idx = line_of(&offsets, start);
        // Python docstring is the *next* non-empty line after the `def`/`class` line's colon.
        let next = lines.get(line_idx + 1).map(|l| l.trim()).unwrap_or("");
        if next.starts_with("\"\"\"") || next.starts_with("'''") {
            documented += 1;
        }
    }
    (total, documented)
}

struct LangAccumulator {
    total: u32,
    documented: u32,
    by_dir: std::collections::HashMap<String, (u32, u32)>,
    files: Vec<FileCoverage>,
}

pub fn coverage(root: &Path) -> Vec<DocCoverage> {
    let mut by_lang: std::collections::HashMap<&'static str, LangAccumulator> = std::collections::HashMap::new();

    for entry in walkdir::WalkDir::new(root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !matches!(n.as_ref(), "node_modules" | "target" | ".git" | "dist" | "build" | ".next" | "vendor" | ".dlway")
        })
        .filter_map(|e| e.ok())
    {
        if !entry.path().is_file() {
            continue;
        }
        let ext = entry.path().extension().and_then(|s| s.to_str()).unwrap_or("");
        let lang = match ext {
            "ts" | "tsx" => "TypeScript",
            "js" | "jsx" => "JavaScript",
            "py" => "Python",
            "rs" => "Rust",
            _ => continue,
        };
        let Ok(content) = std::fs::read_to_string(entry.path()) else { continue };
        if content.len() > 512 * 1024 {
            continue;
        }
        let (total, documented) = match lang {
            "TypeScript" | "JavaScript" => coverage_for_ts_js(&content),
            "Python" => coverage_for_python(&content),
            "Rust" => coverage_for_rust(&content),
            _ => (0, 0),
        };
        if total == 0 {
            continue;
        }
        let rel = entry.path().strip_prefix(root).unwrap_or(entry.path()).to_string_lossy().replace('\\', "/");
        let dir = Path::new(&rel).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();

        let acc = by_lang.entry(lang).or_insert_with(|| LangAccumulator {
            total: 0,
            documented: 0,
            by_dir: std::collections::HashMap::new(),
            files: Vec::new(),
        });
        acc.total += total;
        acc.documented += documented;
        let dir_bucket = acc.by_dir.entry(dir).or_insert((0, 0));
        dir_bucket.0 += total;
        dir_bucket.1 += documented;
        acc.files.push(FileCoverage { path: rel, total, documented });
    }

    let mut out = Vec::new();
    for (lang, acc) in by_lang {
        let mut by_dir: Vec<DirCoverage> = acc
            .by_dir
            .into_iter()
            .map(|(dir, (t, d))| DirCoverage { dir, total: t, documented: d })
            .collect();
        by_dir.sort_by(|a, b| a.dir.cmp(&b.dir));

        let mut worst = acc.files;
        worst.sort_by(|a, b| {
            let ratio_a = a.documented as f64 / a.total as f64;
            let ratio_b = b.documented as f64 / b.total as f64;
            ratio_a.partial_cmp(&ratio_b).unwrap_or(std::cmp::Ordering::Equal)
        });
        worst.truncate(20);

        out.push(DocCoverage { language: lang.to_string(), total: acc.total, documented: acc.documented, by_dir, worst_files: worst });
    }
    out.sort_by(|a, b| a.language.cmp(&b.language));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn detects_rustdoc_when_cargo_toml_present() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("Cargo.toml"), "[package]\nname=\"x\"").unwrap();
        let statuses = detect(dir.path());
        assert!(statuses.iter().any(|s| s.id == "rustdoc"));
    }

    #[test]
    fn detects_typedoc_when_tsconfig_and_package_json_present() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), "{}").unwrap();
        std::fs::write(dir.path().join("tsconfig.json"), "{}").unwrap();
        let statuses = detect(dir.path());
        assert!(statuses.iter().any(|s| s.id == "typedoc"));
    }

    #[test]
    fn detects_jsdoc_when_only_package_json_present() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), "{}").unwrap();
        let statuses = detect(dir.path());
        assert!(statuses.iter().any(|s| s.id == "jsdoc"));
    }

    #[test]
    fn coverage_ts_counts_documented_and_undocumented_exports() {
        let content = "/**\n * Doc comment\n */\nexport function documented() {}\n\nexport function undocumented() {}\n";
        let (total, documented) = coverage_for_ts_js(content);
        assert_eq!(total, 2);
        assert_eq!(documented, 1);
    }

    #[test]
    fn coverage_ts_blank_line_before_export_counts_as_undocumented() {
        let content = "/**\n * Doc comment\n */\n\nexport function stillUndocumented() {}\n";
        let (total, documented) = coverage_for_ts_js(content);
        assert_eq!(total, 1);
        assert_eq!(documented, 0);
    }

    #[test]
    fn coverage_rust_counts_triple_slash_docs() {
        let content = "/// Documented function\npub fn a() {}\n\npub fn b() {}\n";
        let (total, documented) = coverage_for_rust(content);
        assert_eq!(total, 2);
        assert_eq!(documented, 1);
    }

    #[test]
    fn coverage_python_counts_docstrings() {
        let content = "def documented():\n    \"\"\"Doc.\"\"\"\n    pass\n\ndef undocumented():\n    pass\n";
        let (total, documented) = coverage_for_python(content);
        assert_eq!(total, 2);
        assert_eq!(documented, 1);
    }

    #[test]
    fn scaffold_typedoc_produces_valid_json() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"name":"my-pkg"}"#).unwrap();
        let files = scaffold(dir.path(), "typedoc").unwrap();
        assert_eq!(files.len(), 1);
        let parsed: serde_json::Value = serde_json::from_str(&files[0].content).unwrap();
        assert_eq!(parsed["name"], "my-pkg");
    }

    #[test]
    fn write_scaffold_rejects_path_traversal() {
        let dir = tempdir().unwrap();
        let files = vec![ScaffoldFile { path: "../../evil.json".to_string(), content: "{}".to_string() }];
        let err = write_scaffold(dir.path(), &files).unwrap_err();
        assert!(err.contains("must stay inside"));
    }

    #[test]
    fn write_scaffold_writes_real_files() {
        let dir = tempdir().unwrap();
        let files = vec![ScaffoldFile { path: "typedoc.json".to_string(), content: "{}".to_string() }];
        let written = write_scaffold(dir.path(), &files).unwrap();
        assert_eq!(written, vec!["typedoc.json".to_string()]);
        assert!(dir.path().join("typedoc.json").exists());
    }

    #[test]
    fn count_pages_counts_only_html_files() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "").unwrap();
        std::fs::write(dir.path().join("b.html"), "").unwrap();
        std::fs::write(dir.path().join("c.txt"), "").unwrap();
        assert_eq!(count_pages(dir.path()), 2);
    }

    #[test]
    fn coverage_aggregates_across_files_and_ranks_worst_files() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("good.ts"), "/** doc */\nexport function a() {}\n").unwrap();
        std::fs::write(dir.path().join("bad.ts"), "export function b() {}\nexport function c() {}\n").unwrap();
        let cov = coverage(dir.path());
        let ts = cov.iter().find(|c| c.language == "TypeScript").unwrap();
        assert_eq!(ts.total, 3);
        assert_eq!(ts.documented, 1);
        assert_eq!(ts.worst_files[0].path, "bad.ts");
    }
}
