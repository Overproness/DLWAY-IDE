//! Runbook Generator — incident-response playbooks and on-call runbooks
//! as markdown files in `docs/runbooks/`, with a section-anatomy lint and
//! drill-mode state persistence.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const RUNBOOKS_DIR: &str = "docs/runbooks";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RunbookFrontmatter {
    pub title: Option<String>,
    pub service: Option<String>,
    #[serde(default)]
    pub severity: Vec<String>,
    pub owner: Option<String>,
    pub last_reviewed: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookLint {
    pub rule: String,
    pub severity: String, // "warning" | "info"
    pub message: String,
    pub line: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunbookMeta {
    pub path: String,
    pub title: String,
    pub service: Option<String>,
    pub owner: Option<String>,
    pub last_reviewed: Option<String>,
    pub problems: Vec<RunbookLint>,
}

const REQUIRED_SECTIONS: &[&str] = &["Detection", "Severity", "Escalation", "Steps", "Rollback", "Post-incident"];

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

fn guarded_runbook_path(root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let runbooks_dir = lexically_normalize(&root.join(RUNBOOKS_DIR));
    let candidate = lexically_normalize(&root.join(rel_path));
    if !candidate.starts_with(&runbooks_dir) {
        return Err(format!("runbook path must stay inside {RUNBOOKS_DIR}"));
    }
    Ok(candidate)
}

/// Splits a markdown file into `(frontmatter, body)`. Returns default
/// frontmatter (all None) if the file has no `---` block.
fn split_frontmatter(content: &str) -> (RunbookFrontmatter, &str) {
    let trimmed = content.trim_start();
    if !trimmed.starts_with("---") {
        return (RunbookFrontmatter::default(), content);
    }
    let after_first = &trimmed[3..];
    if let Some(end) = after_first.find("\n---") {
        let yaml = &after_first[..end];
        let body_start = trimmed.len() - after_first.len() + end + 4;
        let body = &trimmed[body_start.min(trimmed.len())..];
        let fm: RunbookFrontmatter = serde_yaml::from_str(yaml).unwrap_or_default();
        (fm, body)
    } else {
        (RunbookFrontmatter::default(), content)
    }
}

fn extract_title(body: &str, frontmatter: &RunbookFrontmatter, fallback: &str) -> String {
    if let Some(t) = &frontmatter.title {
        return t.clone();
    }
    for line in body.lines() {
        if let Some(rest) = line.trim_start().strip_prefix("# ") {
            return rest.trim().to_string();
        }
    }
    fallback.to_string()
}

/// Fence-aware H2 section split: returns `Vec<(heading_name, body_lines, heading_line_no)>`.
fn split_h2_sections(body: &str) -> Vec<(String, Vec<&str>, u32)> {
    let mut sections = Vec::new();
    let mut current: Option<(String, Vec<&str>, u32)> = None;
    let mut in_fence = false;

    for (i, line) in body.lines().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            if let Some(c) = current.as_mut() {
                c.1.push(line);
            }
            continue;
        }
        if !in_fence {
            if let Some(name) = trimmed.strip_prefix("## ") {
                if let Some(c) = current.take() {
                    sections.push(c);
                }
                current = Some((name.trim().to_string(), Vec::new(), i as u32 + 1));
                continue;
            }
        }
        if let Some(c) = current.as_mut() {
            c.1.push(line);
        }
    }
    if let Some(c) = current.take() {
        sections.push(c);
    }
    sections
}

fn days_since(date_str: &str) -> Option<i64> {
    let date = chrono::NaiveDate::parse_from_str(date_str, "%Y-%m-%d").ok()?;
    let today = chrono::Utc::now().date_naive();
    Some((today - date).num_days())
}

fn lint_runbook(frontmatter: &RunbookFrontmatter, body: &str) -> Vec<RunbookLint> {
    let mut problems = Vec::new();
    let sections = split_h2_sections(body);
    let section_names: Vec<&str> = sections.iter().map(|(n, _, _)| n.as_str()).collect();

    for required in REQUIRED_SECTIONS {
        if !section_names.iter().any(|n| n.eq_ignore_ascii_case(required)) {
            problems.push(RunbookLint {
                rule: "missing-section".to_string(),
                severity: "warning".to_string(),
                message: format!("Missing '{required}' section"),
                line: None,
            });
        }
    }

    for (name, lines, line_no) in &sections {
        let non_empty = lines.iter().any(|l| !l.trim().is_empty());
        if !non_empty {
            problems.push(RunbookLint {
                rule: "empty-section".to_string(),
                severity: "warning".to_string(),
                message: format!("'{name}' section has no content"),
                line: Some(*line_no),
            });
        }

        if name.eq_ignore_ascii_case("Steps") {
            let mut i = 0;
            while i < lines.len() {
                let l = lines[i].trim_start();
                if l.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) && l.contains('.') {
                    let has_verify = lines
                        .get(i + 1)
                        .map(|next| next.trim_start().to_lowercase().starts_with("verify"))
                        .unwrap_or(false);
                    if !has_verify {
                        problems.push(RunbookLint {
                            rule: "steps-without-verify".to_string(),
                            severity: "info".to_string(),
                            message: format!("Step '{}' has no Verify: line", l.trim()),
                            line: Some(*line_no + i as u32 + 1),
                        });
                    }
                }
                i += 1;
            }
        }

        if name.eq_ignore_ascii_case("Escalation") {
            let text = lines.join("\n");
            let has_contact = text.contains('@') || text.contains("http://") || text.contains("https://");
            if !has_contact && non_empty {
                problems.push(RunbookLint {
                    rule: "no-escalation-contact".to_string(),
                    severity: "warning".to_string(),
                    message: "Escalation section has no @handle, email, or URL".to_string(),
                    line: Some(*line_no),
                });
            }
        }
    }

    if let Some(last_reviewed) = &frontmatter.last_reviewed {
        if let Some(days) = days_since(last_reviewed) {
            if days > 180 {
                problems.push(RunbookLint {
                    rule: "stale-review".to_string(),
                    severity: "warning".to_string(),
                    message: format!("Last reviewed {days} days ago (over 180-day threshold)"),
                    line: None,
                });
            }
        }
    } else {
        problems.push(RunbookLint {
            rule: "stale-review".to_string(),
            severity: "info".to_string(),
            message: "No frontmatter — add 'last_reviewed' to track review cadence".to_string(),
            line: None,
        });
    }

    problems
}

pub fn list(root: &Path) -> Result<Vec<RunbookMeta>, String> {
    let dir = root.join(RUNBOOKS_DIR);
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("md") {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(&path) else { continue };
        let (frontmatter, body) = split_frontmatter(&content);
        let fallback = path.file_stem().and_then(|s| s.to_str()).unwrap_or("untitled");
        let title = extract_title(body, &frontmatter, fallback);
        let problems = lint_runbook(&frontmatter, body);
        let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        out.push(RunbookMeta {
            path: rel,
            title,
            service: frontmatter.service.clone(),
            owner: frontmatter.owner.clone(),
            last_reviewed: frontmatter.last_reviewed.clone(),
            problems,
        });
    }
    out.sort_by(|a, b| a.title.cmp(&b.title));
    Ok(out)
}

pub fn read(root: &Path, rel_path: &str) -> Result<(String, u64), String> {
    let full = guarded_runbook_path(root, rel_path)?;
    let content = std::fs::read_to_string(&full).map_err(|e| e.to_string())?;
    let mtime = mtime_of(&full);
    Ok((content, mtime))
}

pub fn write(root: &Path, rel_path: &str, markdown: &str) -> Result<u64, String> {
    let full = guarded_runbook_path(root, rel_path)?;
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&full, markdown).map_err(|e| e.to_string())?;
    Ok(mtime_of(&full))
}

fn mtime_of(path: &Path) -> u64 {
    std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn slugify(title: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for c in title.chars() {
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

pub fn create(root: &Path, title: &str, body: &str) -> Result<String, String> {
    let dir = root.join(RUNBOOKS_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let base = slugify(title);
    if base.is_empty() {
        return Err("runbook title must contain at least one alphanumeric character".to_string());
    }
    let mut filename = format!("{base}.md");
    let mut n = 2;
    while dir.join(&filename).exists() {
        filename = format!("{base}-{n}.md");
        n += 1;
    }
    let full = dir.join(&filename);
    std::fs::write(&full, body).map_err(|e| e.to_string())?;
    Ok(full.strip_prefix(root).unwrap_or(&full).to_string_lossy().replace('\\', "/"))
}

// ── Drill mode ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrillStep {
    pub text: String,
    pub verify: Option<String>,
    pub done: Option<String>,
    pub skipped: Option<bool>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrillState {
    pub runbook: String,
    pub started_at: String,
    pub steps: Vec<DrillStep>,
}

fn module_dir(root: &Path) -> PathBuf {
    root.join(".dlway").join("modules").join("runbook-generator")
}

fn drill_path(root: &Path) -> PathBuf {
    module_dir(root).join("drill.json")
}

pub fn drill_get(root: &Path) -> Result<Option<DrillState>, String> {
    let path = drill_path(root);
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map(Some).map_err(|e| e.to_string())
}

pub fn drill_save(root: &Path, state: Option<&DrillState>) -> Result<(), String> {
    let path = drill_path(root);
    match state {
        None => {
            if path.exists() {
                std::fs::remove_file(&path).map_err(|e| e.to_string())?;
            }
            Ok(())
        }
        Some(s) => {
            std::fs::create_dir_all(module_dir(root)).map_err(|e| e.to_string())?;
            std::fs::write(&path, serde_json::to_string_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
        }
    }
}

/// Parses the Steps section's top-level ordered list into drill steps
/// (fence-aware, sub-bullet `Verify:` lines captured per step).
pub fn parse_steps(body: &str) -> Vec<DrillStep> {
    let sections = split_h2_sections(body);
    let Some((_, lines, _)) = sections.iter().find(|(n, _, _)| n.eq_ignore_ascii_case("Steps")) else {
        return vec![];
    };
    let mut steps = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let l = lines[i].trim_start();
        if l.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) && l.contains(". ") {
            let text = l.splitn(2, ". ").nth(1).unwrap_or(l).trim().to_string();
            let verify = lines
                .get(i + 1)
                .map(|next| next.trim())
                .filter(|next| next.to_lowercase().starts_with("verify"))
                .map(|next| next.splitn(2, ':').nth(1).unwrap_or(next).trim().to_string());
            steps.push(DrillStep { text, verify, done: None, skipped: None, note: None });
        }
        i += 1;
    }
    steps
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const CLEAN_RUNBOOK: &str = r#"---
title: Database Failover
service: orders-db
severity: [SEV1]
owner: platform-team
last_reviewed: 2026-06-01
---
# Database Failover

## Detection
Alert fires when replication lag > 60s.

## Severity
SEV1 if primary is down.

## Escalation
Page @platform-oncall or oncall@example.com.

## Prerequisites
Access to the DB console.

## Steps
1. Freeze writes.
   Verify: no new writes in the last 10s.
2. Promote replica.
   Verify: replica accepts writes.

## Rollback
Demote the promoted replica if needed.

## Post-incident
File a postmortem within 48 hours.
"#;

    #[test]
    fn clean_runbook_has_no_missing_section_problems() {
        let (fm, body) = split_frontmatter(CLEAN_RUNBOOK);
        let problems = lint_runbook(&fm, body);
        assert!(!problems.iter().any(|p| p.rule == "missing-section"));
        assert!(!problems.iter().any(|p| p.rule == "no-escalation-contact"));
        assert!(!problems.iter().any(|p| p.rule == "steps-without-verify"));
    }

    #[test]
    fn missing_rollback_section_is_flagged() {
        let content = "# X\n\n## Detection\ntext\n## Severity\ntext\n## Escalation\n@x\n## Steps\n1. do it\n   Verify: ok\n## Post-incident\ntext\n";
        let (fm, body) = split_frontmatter(content);
        let problems = lint_runbook(&fm, body);
        assert!(problems.iter().any(|p| p.rule == "missing-section" && p.message.contains("Rollback")));
    }

    #[test]
    fn empty_section_is_flagged() {
        let content = "# X\n\n## Detection\n\n## Severity\ntext\n";
        let (fm, body) = split_frontmatter(content);
        let problems = lint_runbook(&fm, body);
        assert!(problems.iter().any(|p| p.rule == "empty-section" && p.message.contains("Detection")));
    }

    #[test]
    fn step_without_verify_is_flagged() {
        let content = "# X\n\n## Steps\n1. Do a thing\n2. Do another thing\n   Verify: ok\n";
        let (fm, body) = split_frontmatter(content);
        let problems = lint_runbook(&fm, body);
        let step_probs: Vec<_> = problems.iter().filter(|p| p.rule == "steps-without-verify").collect();
        assert_eq!(step_probs.len(), 1);
        assert!(step_probs[0].message.contains("Do a thing"));
    }

    #[test]
    fn escalation_without_contact_is_flagged() {
        let content = "# X\n\n## Escalation\nJust ask around.\n";
        let (fm, body) = split_frontmatter(content);
        let problems = lint_runbook(&fm, body);
        assert!(problems.iter().any(|p| p.rule == "no-escalation-contact"));
    }

    #[test]
    fn stale_review_flagged_over_180_days() {
        let content = "---\nlast_reviewed: 2020-01-01\n---\n# X\n";
        let (fm, body) = split_frontmatter(content);
        let problems = lint_runbook(&fm, body);
        assert!(problems.iter().any(|p| p.rule == "stale-review" && p.severity == "warning"));
    }

    #[test]
    fn missing_frontmatter_is_info_not_warning() {
        let content = "# X\n\n## Detection\ntext\n";
        let (fm, body) = split_frontmatter(content);
        let problems = lint_runbook(&fm, body);
        let p = problems.iter().find(|p| p.rule == "stale-review").unwrap();
        assert_eq!(p.severity, "info");
    }

    #[test]
    fn wikilink_style_code_fence_does_not_break_section_split() {
        let content = "# X\n\n## Steps\n```\n## Fake Section\n```\n1. Real step\n   Verify: ok\n\n## Rollback\ntext\n";
        let (_, body) = split_frontmatter(content);
        let sections = split_h2_sections(body);
        assert_eq!(sections.iter().filter(|(n, _, _)| n == "Steps").count(), 1);
        assert!(!sections.iter().any(|(n, _, _)| n == "Fake Section"));
    }

    #[test]
    fn parse_steps_extracts_text_and_verify() {
        let content = "# X\n\n## Steps\n1. Freeze writes.\n   Verify: no writes.\n2. Promote replica.\n   Verify: accepts writes.\n";
        let (_, body) = split_frontmatter(content);
        let steps = parse_steps(body);
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].text, "Freeze writes.");
        assert_eq!(steps[0].verify.as_deref(), Some("no writes."));
    }

    #[test]
    fn guarded_runbook_path_rejects_traversal() {
        let dir = tempdir().unwrap();
        let err = guarded_runbook_path(dir.path(), "../../etc/passwd").unwrap_err();
        assert!(err.contains("must stay inside"));
    }

    #[test]
    fn create_slugifies_and_dedupes() {
        let dir = tempdir().unwrap();
        let p1 = create(dir.path(), "API Outage", "# API Outage\n").unwrap();
        assert_eq!(p1, "docs/runbooks/api-outage.md");
        let p2 = create(dir.path(), "API Outage", "# API Outage 2\n").unwrap();
        assert_eq!(p2, "docs/runbooks/api-outage-2.md");
    }

    #[test]
    fn list_reads_frontmatter_and_lints_real_files() {
        let dir = tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join(RUNBOOKS_DIR)).unwrap();
        std::fs::write(dir.path().join(RUNBOOKS_DIR).join("db.md"), CLEAN_RUNBOOK).unwrap();
        let metas = list(dir.path()).unwrap();
        assert_eq!(metas.len(), 1);
        assert_eq!(metas[0].title, "Database Failover");
        assert_eq!(metas[0].service.as_deref(), Some("orders-db"));
    }

    #[test]
    fn drill_state_roundtrips_and_clears() {
        let dir = tempdir().unwrap();
        assert!(drill_get(dir.path()).unwrap().is_none());
        let state = DrillState {
            runbook: "docs/runbooks/db.md".to_string(),
            started_at: "2026-01-01T00:00:00Z".to_string(),
            steps: vec![DrillStep { text: "Step 1".to_string(), verify: None, done: None, skipped: None, note: None }],
        };
        drill_save(dir.path(), Some(&state)).unwrap();
        let loaded = drill_get(dir.path()).unwrap().unwrap();
        assert_eq!(loaded.runbook, state.runbook);
        drill_save(dir.path(), None).unwrap();
        assert!(drill_get(dir.path()).unwrap().is_none());
    }
}
