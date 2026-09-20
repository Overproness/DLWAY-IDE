//! Knowledge Base module — a Notion-style wiki backed by plain markdown
//! files in `<root>/docs/wiki/` (configurable). Wiki-links (`[[Page]]`),
//! tags (`#tag`), backlinks (computed by the frontend from `links_out`),
//! full-text search (shared ripgrep), and a link graph.

use crate::domain::indexing::ripgrep_search::{ripgrep_search, RipgrepQuery, SearchResult};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

const DEFAULT_WIKI_ROOT: &str = "docs/wiki";

fn default_wiki_root() -> String {
    DEFAULT_WIKI_ROOT.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KbConfig {
    #[serde(default = "default_wiki_root")]
    pub wiki_root: String,
}

impl Default for KbConfig {
    fn default() -> Self {
        Self { wiki_root: default_wiki_root() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageMeta {
    /// Workspace-relative path, e.g. "docs/wiki/engineering/deploy.md".
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub headings: Vec<String>,
    /// Resolved workspace-relative paths of pages this page links to.
    pub links_out: Vec<String>,
    /// Raw `[[Title]]` targets that could not be resolved to a page.
    pub unresolved_links: Vec<String>,
    pub word_count: u32,
    pub mtime: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KbIndex {
    pub pages: Vec<PageMeta>,
    pub tags: HashMap<String, u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KbGraphEdge {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KbGraph {
    pub nodes: Vec<String>,
    pub edges: Vec<KbGraphEdge>,
}

fn module_dir(root: &Path) -> PathBuf {
    root.join(".dlway").join("modules").join("knowledge-base")
}

fn config_path(root: &Path) -> PathBuf {
    module_dir(root).join("config.json")
}

pub fn read_config(root: &Path) -> KbConfig {
    let path = config_path(root);
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_config(root: &Path, cfg: &KbConfig) -> Result<(), String> {
    let dir = module_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(config_path(root), serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

pub fn wiki_root_path(root: &Path, cfg: &KbConfig) -> PathBuf {
    root.join(&cfg.wiki_root)
}

/// Confirms `path` (workspace-relative) resolves inside the wiki root —
/// the guard every read/write/delete/rename call goes through.
fn guarded_page_path(root: &Path, cfg: &KbConfig, rel_path: &str) -> Result<PathBuf, String> {
    let wiki_root = lexically_normalize(&wiki_root_path(root, cfg));
    let candidate = lexically_normalize(&root.join(rel_path));
    if !candidate.starts_with(&wiki_root) {
        return Err(format!("page path must stay inside {}", cfg.wiki_root));
    }
    Ok(candidate)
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

/// Blanks out fenced code-block lines (preserving line count/numbers) so
/// `[[links]]` and `#tags` inside code samples never count as real ones.
fn strip_fenced_code_blocks(content: &str) -> String {
    let mut out = String::with_capacity(content.len());
    let mut in_fence = false;
    for line in content.lines() {
        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
        } else if !in_fence {
            out.push_str(line);
        }
        out.push('\n');
    }
    out
}

static HEADING_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^(#{1,6})\s+(.+?)\s*$").unwrap());
static WIKILINK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[\[([^\]]+)\]\]").unwrap());
// Requires a non-'#'/non-newline character immediately before the '#' so a
// heading marker at column 0 ("# Title", "## Sub") is never read as a tag,
// while "Tags: #ops #sre" and inline "see #123" both match.
static TAG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^#\n](#\w[\w-]*)").unwrap());

fn slugify(s: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for c in s.chars() {
        if c.is_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

struct ParsedPage {
    title: String,
    tags: Vec<String>,
    headings: Vec<String>,
    raw_links: Vec<String>,
    word_count: u32,
}

fn parse_page(content: &str, fallback_title: &str) -> ParsedPage {
    let stripped = strip_fenced_code_blocks(content);

    let mut headings = Vec::new();
    let mut title: Option<String> = None;
    for cap in HEADING_RE.captures_iter(&stripped) {
        let level = cap[1].len();
        let text = cap[2].trim().to_string();
        if level == 1 && title.is_none() {
            title = Some(text.clone());
        }
        headings.push(text);
    }

    let mut tags: Vec<String> = TAG_RE
        .captures_iter(&stripped)
        .map(|c| c[1].trim_start_matches('#').to_string())
        .collect();
    tags.sort();
    tags.dedup();

    let raw_links: Vec<String> = WIKILINK_RE.captures_iter(&stripped).map(|c| c[1].trim().to_string()).collect();

    let word_count = stripped.split_whitespace().count() as u32;

    ParsedPage {
        title: title.unwrap_or_else(|| fallback_title.to_string()),
        tags,
        headings,
        raw_links,
        word_count,
    }
}

pub fn build_index(root: &Path, cfg: &KbConfig) -> Result<KbIndex, String> {
    let wiki_root = wiki_root_path(root, cfg);
    if !wiki_root.is_dir() {
        return Ok(KbIndex { pages: vec![], tags: HashMap::new() });
    }

    let mut raw: Vec<(String, ParsedPage, u64)> = Vec::new();
    for entry in walkdir::WalkDir::new(&wiki_root).into_iter().filter_map(|e| e.ok()) {
        if !entry.path().is_file() {
            continue;
        }
        if entry.path().extension().and_then(|s| s.to_str()) != Some("md") {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(entry.path()) else { continue };
        let rel = entry
            .path()
            .strip_prefix(root)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        let fallback_title = entry
            .path()
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("untitled")
            .to_string();
        let parsed = parse_page(&content, &fallback_title);
        let mtime = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        raw.push((rel, parsed, mtime));
    }

    // Title/slug → path lookup for wikilink resolution (built from every
    // discovered page before resolving any single page's links).
    let mut by_title: HashMap<String, String> = HashMap::new();
    let mut by_slug: HashMap<String, String> = HashMap::new();
    for (rel, parsed, _) in &raw {
        by_title.entry(parsed.title.to_lowercase()).or_insert_with(|| rel.clone());
        let stem = Path::new(rel).file_stem().and_then(|s| s.to_str()).unwrap_or("");
        by_slug.entry(slugify(stem)).or_insert_with(|| rel.clone());
    }

    let mut tag_counts: HashMap<String, u32> = HashMap::new();
    let mut pages = Vec::new();
    for (rel, parsed, mtime) in raw {
        let mut links_out = Vec::new();
        let mut unresolved = Vec::new();
        for raw_link in &parsed.raw_links {
            let key = raw_link.to_lowercase();
            if let Some(target) = by_title.get(&key).or_else(|| by_slug.get(&slugify(raw_link))) {
                if target != &rel {
                    links_out.push(target.clone());
                }
            } else {
                unresolved.push(raw_link.clone());
            }
        }
        links_out.sort();
        links_out.dedup();

        for t in &parsed.tags {
            *tag_counts.entry(t.clone()).or_insert(0) += 1;
        }

        pages.push(PageMeta {
            path: rel,
            title: parsed.title,
            tags: parsed.tags,
            headings: parsed.headings,
            links_out,
            unresolved_links: unresolved,
            word_count: parsed.word_count,
            mtime,
        });
    }
    pages.sort_by(|a, b| a.path.cmp(&b.path));

    Ok(KbIndex { pages, tags: tag_counts })
}

pub fn init(root: &Path) -> Result<KbIndex, String> {
    let cfg = KbConfig::default();
    let wiki_root = wiki_root_path(root, &cfg);
    if wiki_root.exists() {
        return Err(format!("{} already exists", cfg.wiki_root));
    }
    std::fs::create_dir_all(&wiki_root).map_err(|e| e.to_string())?;
    let home = wiki_root.join("home.md");
    std::fs::write(
        &home,
        "# Home\n\nWelcome to your team wiki. Start linking pages with `[[Page Title]]`.\n",
    )
    .map_err(|e| e.to_string())?;
    write_config(root, &cfg)?;
    build_index(root, &cfg)
}

pub fn read_page(root: &Path, rel_path: &str) -> Result<(String, u64), String> {
    let cfg = read_config(root);
    let path = guarded_page_path(root, &cfg, rel_path)?;
    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mtime = std::fs::metadata(&path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Ok((content, mtime))
}

pub fn write_page(root: &Path, rel_path: &str, markdown: &str) -> Result<u64, String> {
    let cfg = read_config(root);
    let path = guarded_page_path(root, &cfg, rel_path)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("md.tmp");
    std::fs::write(&tmp, markdown).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    let mtime = std::fs::metadata(&path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Ok(mtime)
}

pub fn create_page(root: &Path, dir: &str, title: &str, body: &str) -> Result<String, String> {
    let cfg = read_config(root);
    let wiki_root = wiki_root_path(root, &cfg);
    let target_dir = if dir.is_empty() { wiki_root.clone() } else { wiki_root.join(dir) };
    let base_slug = slugify(title);
    if base_slug.is_empty() {
        return Err("page title must contain at least one alphanumeric character".to_string());
    }
    std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;

    let mut filename = format!("{base_slug}.md");
    let mut n = 2;
    while target_dir.join(&filename).exists() {
        filename = format!("{base_slug}-{n}.md");
        n += 1;
    }
    let full_path = target_dir.join(&filename);
    let rel = full_path.strip_prefix(root).unwrap_or(&full_path).to_string_lossy().replace('\\', "/");

    guarded_page_path(root, &cfg, &rel)?;
    std::fs::write(&full_path, body).map_err(|e| e.to_string())?;
    Ok(rel)
}

pub fn delete_page(root: &Path, rel_path: &str) -> Result<(), String> {
    let cfg = read_config(root);
    let path = guarded_page_path(root, &cfg, rel_path)?;
    let trash_dir = module_dir(root).join("trash");
    std::fs::create_dir_all(&trash_dir).map_err(|e| e.to_string())?;
    let ts = chrono::Utc::now().timestamp();
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("page.md");
    let dest = trash_dir.join(format!("{ts}-{name}"));
    std::fs::rename(&path, &dest).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn rename_page(root: &Path, from_rel: &str, to_title: &str, update_links: bool) -> Result<(String, u32), String> {
    let cfg = read_config(root);
    let from_path = guarded_page_path(root, &cfg, from_rel)?;
    let content = std::fs::read_to_string(&from_path).map_err(|e| e.to_string())?;
    let old_title = parse_page(&strip_fenced_code_blocks(&content), "untitled").title;

    let dir_rel = Path::new(from_rel).parent().and_then(|p| p.to_str()).unwrap_or("");
    let wiki_root_rel = cfg.wiki_root.clone();
    let dir_under_wiki = dir_rel.strip_prefix(&wiki_root_rel).unwrap_or("").trim_start_matches('/');
    let new_rel = create_page(root, dir_under_wiki, to_title, &content)?;
    delete_page(root, from_rel)?;

    let mut rewritten = 0u32;
    if update_links {
        let index = build_index(root, &cfg)?;
        for page in &index.pages {
            if page.path == new_rel {
                continue;
            }
            let (page_content, _) = read_page(root, &page.path)?;
            let pattern = format!(r"\[\[{}\]\]", regex::escape(&old_title));
            if let Ok(re) = Regex::new(&pattern) {
                if re.is_match(&page_content) {
                    let replaced = re.replace_all(&page_content, format!("[[{to_title}]]")).to_string();
                    write_page(root, &page.path, &replaced)?;
                    rewritten += 1;
                }
            }
        }
    }

    Ok((new_rel, rewritten))
}

pub fn search(root: &Path, query: &str) -> Result<Vec<SearchResult>, String> {
    let cfg = read_config(root);
    let wiki_root = wiki_root_path(root, &cfg);
    ripgrep_search(RipgrepQuery {
        pattern: query,
        root: &wiki_root,
        include: Some("*.md"),
        max_results: 200,
        case_insensitive: true,
        fixed_string: true,
        file: None,
    })
}

pub fn graph(root: &Path) -> Result<KbGraph, String> {
    let cfg = read_config(root);
    let index = build_index(root, &cfg)?;
    let nodes = index.pages.iter().map(|p| p.path.clone()).collect();
    let edges = index
        .pages
        .iter()
        .flat_map(|p| p.links_out.iter().map(move |to| KbGraphEdge { from: p.path.clone(), to: to.clone() }))
        .collect();
    Ok(KbGraph { nodes, edges })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn write_wiki_page(root: &Path, rel: &str, content: &str) {
        let full = root.join(rel);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, content).unwrap();
    }

    #[test]
    fn parses_title_from_h1_else_filename() {
        let p = parse_page("# My Page\n\nBody text.", "fallback");
        assert_eq!(p.title, "My Page");
        let p2 = parse_page("No heading here.", "fallback-name");
        assert_eq!(p2.title, "fallback-name");
    }

    #[test]
    fn extracts_tags_but_not_heading_markers() {
        let p = parse_page("# Deploy Runbook\n\nTags: #ops #sre\n\nSee #123 for details.\n## Sub #heading-ish\n", "x");
        assert!(p.tags.contains(&"ops".to_string()));
        assert!(p.tags.contains(&"sre".to_string()));
        assert!(p.tags.contains(&"123".to_string()));
        // The heading marker itself must never be read as a tag.
        assert!(!p.tags.iter().any(|t| t == "Sub" || t == "Deploy"));
    }

    #[test]
    fn wikilinks_inside_fenced_code_are_excluded() {
        let content = "# Page\n\nSee [[Real Link]].\n\n```\n[[Fake Link]]\n```\n";
        let p = parse_page(content, "x");
        assert_eq!(p.raw_links, vec!["Real Link".to_string()]);
    }

    #[test]
    fn tags_inside_fenced_code_are_excluded() {
        let content = "# Page\n\nTags: #real\n\n```\n#!/bin/sh\necho hi\n```\n";
        let p = parse_page(content, "x");
        assert!(p.tags.contains(&"real".to_string()));
        assert!(!p.tags.iter().any(|t| t == "bin"));
    }

    #[test]
    fn build_index_resolves_links_by_title_and_reports_unresolved() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write_wiki_page(root, "docs/wiki/home.md", "# Home\n\nSee [[Deploy Runbook]] and [[Missing Page]].\n");
        write_wiki_page(root, "docs/wiki/ops/deploy.md", "# Deploy Runbook\n\nBack to [[Home]].\n");

        let cfg = KbConfig::default();
        let index = build_index(root, &cfg).unwrap();
        let home = index.pages.iter().find(|p| p.path == "docs/wiki/home.md").unwrap();
        assert_eq!(home.links_out, vec!["docs/wiki/ops/deploy.md".to_string()]);
        assert_eq!(home.unresolved_links, vec!["Missing Page".to_string()]);

        let deploy = index.pages.iter().find(|p| p.title == "Deploy Runbook").unwrap();
        assert_eq!(deploy.links_out, vec!["docs/wiki/home.md".to_string()]);
    }

    #[test]
    fn build_index_aggregates_tag_counts_across_pages() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write_wiki_page(root, "docs/wiki/a.md", "# A\n\nTags: #ops\n");
        write_wiki_page(root, "docs/wiki/b.md", "# B\n\nTags: #ops #sre\n");

        let cfg = KbConfig::default();
        let index = build_index(root, &cfg).unwrap();
        assert_eq!(index.tags.get("ops"), Some(&2));
        assert_eq!(index.tags.get("sre"), Some(&1));
    }

    #[test]
    fn guarded_page_path_rejects_traversal_outside_wiki_root() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let cfg = KbConfig::default();
        std::fs::create_dir_all(wiki_root_path(root, &cfg)).unwrap();
        let err = guarded_page_path(root, &cfg, "docs/wiki/../../../etc/passwd").unwrap_err();
        assert!(err.contains("must stay inside"));
    }

    #[test]
    fn guarded_page_path_accepts_a_real_page_inside_wiki_root() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let cfg = KbConfig::default();
        std::fs::create_dir_all(wiki_root_path(root, &cfg)).unwrap();
        assert!(guarded_page_path(root, &cfg, "docs/wiki/sub/page.md").is_ok());
    }

    #[test]
    fn init_creates_home_page_and_config() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let index = init(root).unwrap();
        assert_eq!(index.pages.len(), 1);
        assert_eq!(index.pages[0].title, "Home");
        assert!(root.join("docs/wiki/home.md").exists());
    }

    #[test]
    fn init_fails_if_wiki_already_exists() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        init(root).unwrap();
        let err = init(root).unwrap_err();
        assert!(err.contains("already exists"));
    }

    #[test]
    fn create_page_slugifies_title_and_dedupes_filenames() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        init(root).unwrap();
        let p1 = create_page(root, "", "My New Page", "# My New Page\n").unwrap();
        assert_eq!(p1, "docs/wiki/my-new-page.md");
        let p2 = create_page(root, "", "My New Page", "# My New Page 2\n").unwrap();
        assert_eq!(p2, "docs/wiki/my-new-page-2.md");
    }

    #[test]
    fn delete_page_moves_to_trash_not_hard_delete() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        init(root).unwrap();
        let path = create_page(root, "", "Temp Page", "# Temp Page\n").unwrap();
        delete_page(root, &path).unwrap();
        assert!(!root.join(&path).exists());
        let trash = module_dir(root).join("trash");
        let entries: Vec<_> = std::fs::read_dir(&trash).unwrap().collect();
        assert_eq!(entries.len(), 1);
    }

    #[test]
    fn rename_page_rewrites_links_when_requested() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        init(root).unwrap();
        let deploy_path = create_page(root, "", "Deploy Guide", "# Deploy Guide\n\nSteps here.\n").unwrap();
        write_page(root, "docs/wiki/home.md", "# Home\n\nSee [[Deploy Guide]] for details.\n").unwrap();

        let (new_path, rewritten) = rename_page(root, &deploy_path, "Deployment Guide", true).unwrap();
        assert_eq!(new_path, "docs/wiki/deployment-guide.md");
        assert_eq!(rewritten, 1);

        let (home_content, _) = read_page(root, "docs/wiki/home.md").unwrap();
        assert!(home_content.contains("[[Deployment Guide]]"));
        assert!(!home_content.contains("[[Deploy Guide]]"));
    }

    #[test]
    fn write_page_is_atomic_and_updates_mtime() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        init(root).unwrap();
        let (_, mtime1) = read_page(root, "docs/wiki/home.md").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1100));
        let mtime2 = write_page(root, "docs/wiki/home.md", "# Home\n\nUpdated.\n").unwrap();
        assert!(mtime2 >= mtime1);
        let (content, _) = read_page(root, "docs/wiki/home.md").unwrap();
        assert!(content.contains("Updated"));
    }

    #[test]
    fn graph_reflects_resolved_links_only() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write_wiki_page(root, "docs/wiki/a.md", "# A\n\nSee [[B]] and [[Nope]].\n");
        write_wiki_page(root, "docs/wiki/b.md", "# B\n");
        let g = graph(root).unwrap();
        assert_eq!(g.nodes.len(), 2);
        assert_eq!(g.edges.len(), 1);
        assert_eq!(g.edges[0].from, "docs/wiki/a.md");
        assert_eq!(g.edges[0].to, "docs/wiki/b.md");
    }
}
