//! Normalized findings store shared by every compliance/quality scanner
//! (accessibility, OWASP, GDPR, PCI, SCA, model monitoring, …) and read by
//! the reporting modules (compliance reports, executive summary, NIST).
//!
//! One SQLite database per workspace at `<root>/.dlway/modules/findings.db`.
//! Finding ids are stable across rescans (module + rule + a hash of
//! file/line/evidence) so re-scanning preserves triage status
//! (open/acknowledged/fixed/false_positive) instead of duplicating rows.

use rusqlite::{params, Connection, OptionalExtension, ToSql};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const VALID_SEVERITIES: &[&str] = &["critical", "high", "medium", "low", "info"];
pub const VALID_STATUSES: &[&str] = &["open", "acknowledged", "fixed", "false_positive"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Finding {
    /// Left empty by scanners — computed deterministically by `upsert_batch`.
    #[serde(default)]
    pub id: String,
    pub module: String,
    pub rule_id: String,
    pub severity: String,
    pub title: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub line: Option<i64>,
    #[serde(default)]
    pub evidence: Option<String>,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub first_seen: String,
    #[serde(default)]
    pub last_seen: String,
    #[serde(default = "default_extra")]
    pub extra: String,
}

fn default_status() -> String {
    "open".to_string()
}

fn default_extra() -> String {
    "{}".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FindingsFilter {
    #[serde(default)]
    pub modules: Vec<String>,
    #[serde(default)]
    pub severities: Vec<String>,
    #[serde(default)]
    pub statuses: Vec<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FindingsStats {
    pub total: i64,
    pub by_module: HashMap<String, i64>,
    pub by_severity: HashMap<String, i64>,
    pub by_status: HashMap<String, i64>,
}

fn db_path(root: &Path) -> PathBuf {
    root.join(".dlway").join("modules").join("findings.db")
}

fn open(root: &Path) -> Result<Connection, String> {
    let path = db_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open(&path).map_err(|e| e.to_string())?;
    init_schema(&conn)?;
    Ok(conn)
}

fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS findings (
            id TEXT PRIMARY KEY,
            module TEXT NOT NULL,
            rule_id TEXT NOT NULL,
            severity TEXT NOT NULL CHECK (severity IN ('critical','high','medium','low','info')),
            title TEXT NOT NULL,
            detail TEXT NOT NULL DEFAULT '',
            file TEXT,
            line INTEGER,
            evidence TEXT,
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','fixed','false_positive')),
            first_seen TEXT NOT NULL,
            last_seen TEXT NOT NULL,
            extra TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS idx_findings_module ON findings(module);
        CREATE INDEX IF NOT EXISTS idx_findings_sev ON findings(severity);
        CREATE INDEX IF NOT EXISTS idx_findings_status ON findings(status);",
    )
    .map_err(|e| e.to_string())
}

/// Deterministic id stable across rescans: `<module>:<rule_id>:<hash>` where
/// the hash covers file/line/evidence. Rescanning the same weakness in the
/// same place produces the same id, so triage status (ack/fixed/FP) survives.
pub fn stable_id(
    module: &str,
    rule_id: &str,
    file: Option<&str>,
    line: Option<i64>,
    evidence: Option<&str>,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(file.unwrap_or("").as_bytes());
    hasher.update(b":");
    hasher.update(line.map(|l| l.to_string()).unwrap_or_default().as_bytes());
    hasher.update(b":");
    hasher.update(evidence.unwrap_or("").as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().take(10).map(|b| format!("{b:02x}")).collect();
    format!("{module}:{rule_id}:{hex}")
}

/// Inserts or updates a batch of findings for `module`. New rows start
/// `status: "open"` with `first_seen` = now; re-seen rows keep their
/// existing `status`/`first_seen` and only refresh severity/title/detail/
/// evidence/`last_seen`/extra. Returns the number of findings written.
pub fn upsert_batch(root: &Path, module: &str, findings: Vec<Finding>) -> Result<usize, String> {
    let conn = open(root)?;
    let now = chrono::Utc::now().to_rfc3339();
    let mut count = 0;
    for mut f in findings {
        if !VALID_SEVERITIES.contains(&f.severity.as_str()) {
            return Err(format!(
                "invalid severity '{}': must be one of {:?}",
                f.severity, VALID_SEVERITIES
            ));
        }
        let id = stable_id(module, &f.rule_id, f.file.as_deref(), f.line, f.evidence.as_deref());
        f.id = id.clone();
        conn.execute(
            "INSERT INTO findings (id, module, rule_id, severity, title, detail, file, line, evidence, status, first_seen, last_seen, extra)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'open',?10,?10,?11)
             ON CONFLICT(id) DO UPDATE SET
                severity=excluded.severity, title=excluded.title, detail=excluded.detail,
                file=excluded.file, line=excluded.line, evidence=excluded.evidence,
                last_seen=excluded.last_seen, extra=excluded.extra",
            params![id, module, f.rule_id, f.severity, f.title, f.detail, f.file, f.line, f.evidence, now, f.extra],
        ).map_err(|e| e.to_string())?;
        count += 1;
    }
    Ok(count)
}

/// Marks findings for `module` not re-seen since `scan_started_at` (i.e.
/// `last_seen` older than the current scan) as `fixed`, unless they're
/// already `fixed` or `false_positive`. Call after a full rescan of a
/// module so findings that disappeared are no longer counted as open.
pub fn prune_stale(root: &Path, module: &str, scan_started_at: &str) -> Result<usize, String> {
    let conn = open(root)?;
    conn.execute(
        "UPDATE findings SET status = 'fixed'
         WHERE module = ?1 AND last_seen < ?2 AND status NOT IN ('fixed', 'false_positive')",
        params![module, scan_started_at],
    )
    .map_err(|e| e.to_string())
}

pub fn set_status(root: &Path, ids: &[String], status: &str) -> Result<usize, String> {
    if !VALID_STATUSES.contains(&status) {
        return Err(format!(
            "invalid status '{status}': must be one of {:?}",
            VALID_STATUSES
        ));
    }
    let conn = open(root)?;
    let mut count = 0;
    for id in ids {
        count += conn
            .execute("UPDATE findings SET status = ?1 WHERE id = ?2", params![status, id])
            .map_err(|e| e.to_string())?;
    }
    Ok(count)
}

fn row_to_finding(row: &rusqlite::Row) -> rusqlite::Result<Finding> {
    Ok(Finding {
        id: row.get(0)?,
        module: row.get(1)?,
        rule_id: row.get(2)?,
        severity: row.get(3)?,
        title: row.get(4)?,
        detail: row.get(5)?,
        file: row.get(6)?,
        line: row.get(7)?,
        evidence: row.get(8)?,
        status: row.get(9)?,
        first_seen: row.get(10)?,
        last_seen: row.get(11)?,
        extra: row.get(12)?,
    })
}

pub fn query(root: &Path, filter: &FindingsFilter) -> Result<Vec<Finding>, String> {
    let conn = open(root)?;
    let mut sql = String::from(
        "SELECT id, module, rule_id, severity, title, detail, file, line, evidence, status, first_seen, last_seen, extra FROM findings WHERE 1=1",
    );
    let mut binds: Vec<Box<dyn ToSql>> = Vec::new();

    if !filter.modules.is_empty() {
        let placeholders = filter.modules.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        sql.push_str(&format!(" AND module IN ({placeholders})"));
        for m in &filter.modules {
            binds.push(Box::new(m.clone()));
        }
    }
    if !filter.severities.is_empty() {
        let placeholders = filter.severities.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        sql.push_str(&format!(" AND severity IN ({placeholders})"));
        for s in &filter.severities {
            binds.push(Box::new(s.clone()));
        }
    }
    if !filter.statuses.is_empty() {
        let placeholders = filter.statuses.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        sql.push_str(&format!(" AND status IN ({placeholders})"));
        for s in &filter.statuses {
            binds.push(Box::new(s.clone()));
        }
    }
    if let Some(text) = &filter.text {
        sql.push_str(" AND (title LIKE ? OR file LIKE ?)");
        let pat = format!("%{text}%");
        binds.push(Box::new(pat.clone()));
        binds.push(Box::new(pat));
    }
    sql.push_str(
        " ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, last_seen DESC",
    );
    if let Some(limit) = filter.limit {
        sql.push_str(&format!(" LIMIT {limit}"));
        if let Some(offset) = filter.offset {
            sql.push_str(&format!(" OFFSET {offset}"));
        }
    }

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let param_refs: Vec<&dyn ToSql> = binds.iter().map(|b| b.as_ref()).collect();
    let rows = stmt
        .query_map(param_refs.as_slice(), row_to_finding)
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn group_counts(conn: &Connection, column: &str) -> Result<HashMap<String, i64>, String> {
    // `column` is always one of our own hardcoded call sites below, never
    // user input, so this format! is not an injection surface.
    let sql = format!("SELECT {column}, COUNT(*) FROM findings GROUP BY {column}");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut out = HashMap::new();
    for r in rows {
        let (k, v) = r.map_err(|e| e.to_string())?;
        out.insert(k, v);
    }
    Ok(out)
}

pub fn stats(root: &Path) -> Result<FindingsStats, String> {
    let conn = open(root)?;
    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM findings", [], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(0);
    Ok(FindingsStats {
        total,
        by_module: group_counts(&conn, "module")?,
        by_severity: group_counts(&conn, "severity")?,
        by_status: group_counts(&conn, "status")?,
    })
}

pub fn export_json(root: &Path, filter: &FindingsFilter) -> Result<String, String> {
    let findings = query(root, filter)?;
    serde_json::to_string_pretty(&findings).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn sample(rule_id: &str, severity: &str, file: &str, line: i64) -> Finding {
        Finding {
            id: String::new(),
            module: "test-scanner".to_string(),
            rule_id: rule_id.to_string(),
            severity: severity.to_string(),
            title: format!("finding for {rule_id}"),
            detail: "detail text".to_string(),
            file: Some(file.to_string()),
            line: Some(line),
            evidence: Some("some evidence".to_string()),
            status: String::new(),
            first_seen: String::new(),
            last_seen: String::new(),
            extra: "{}".to_string(),
        }
    }

    #[test]
    fn upsert_rejects_invalid_severity() {
        let dir = tempdir().unwrap();
        let mut f = sample("R1", "extreme", "a.rs", 1);
        f.severity = "extreme".to_string();
        let err = upsert_batch(dir.path(), "test-scanner", vec![f]).unwrap_err();
        assert!(err.contains("invalid severity"));
    }

    #[test]
    fn upsert_then_query_roundtrips() {
        let dir = tempdir().unwrap();
        let n = upsert_batch(
            dir.path(),
            "test-scanner",
            vec![sample("R1", "high", "a.rs", 10), sample("R2", "low", "b.rs", 20)],
        )
        .unwrap();
        assert_eq!(n, 2);

        let all = query(dir.path(), &FindingsFilter::default()).unwrap();
        assert_eq!(all.len(), 2);
        // Ordered by severity rank: high before low.
        assert_eq!(all[0].rule_id, "R1");
        assert_eq!(all[1].rule_id, "R2");
        assert_eq!(all[0].status, "open");
        assert!(!all[0].first_seen.is_empty());
    }

    #[test]
    fn stable_id_is_deterministic_and_scoped_by_module() {
        let a = stable_id("owasp-top10", "A03-001", Some("db.ts"), Some(44), Some("SELECT * FROM x"));
        let b = stable_id("owasp-top10", "A03-001", Some("db.ts"), Some(44), Some("SELECT * FROM x"));
        assert_eq!(a, b);
        let c = stable_id("gdpr-checker", "A03-001", Some("db.ts"), Some(44), Some("SELECT * FROM x"));
        assert_ne!(a, c, "same rule id under a different module must not collide");
    }

    #[test]
    fn rescanning_preserves_triage_status() {
        let dir = tempdir().unwrap();
        upsert_batch(dir.path(), "test-scanner", vec![sample("R1", "high", "a.rs", 10)]).unwrap();

        let found = query(dir.path(), &FindingsFilter::default()).unwrap();
        set_status(dir.path(), &[found[0].id.clone()], "false_positive").unwrap();

        // Rescan: same finding reappears (same file/line/evidence) — must
        // keep the false_positive triage, not reset to open.
        upsert_batch(dir.path(), "test-scanner", vec![sample("R1", "high", "a.rs", 10)]).unwrap();
        let after = query(dir.path(), &FindingsFilter::default()).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].status, "false_positive");
    }

    #[test]
    fn prune_stale_marks_unseen_findings_fixed() {
        let dir = tempdir().unwrap();
        upsert_batch(dir.path(), "test-scanner", vec![sample("R1", "high", "a.rs", 10)]).unwrap();

        // Simulate time passing, then a rescan that no longer finds R1.
        std::thread::sleep(std::time::Duration::from_millis(5));
        let scan_started_at = chrono::Utc::now().to_rfc3339();
        std::thread::sleep(std::time::Duration::from_millis(5));

        let pruned = prune_stale(dir.path(), "test-scanner", &scan_started_at).unwrap();
        assert_eq!(pruned, 1);
        let after = query(dir.path(), &FindingsFilter::default()).unwrap();
        assert_eq!(after[0].status, "fixed");
    }

    #[test]
    fn false_positive_is_not_reopened_by_prune() {
        let dir = tempdir().unwrap();
        upsert_batch(dir.path(), "test-scanner", vec![sample("R1", "high", "a.rs", 10)]).unwrap();
        let found = query(dir.path(), &FindingsFilter::default()).unwrap();
        set_status(dir.path(), &[found[0].id.clone()], "false_positive").unwrap();

        let scan_started_at = chrono::Utc::now().to_rfc3339();
        prune_stale(dir.path(), "test-scanner", &scan_started_at).unwrap();

        let after = query(dir.path(), &FindingsFilter::default()).unwrap();
        assert_eq!(after[0].status, "false_positive");
    }

    #[test]
    fn stats_aggregate_by_module_severity_status() {
        let dir = tempdir().unwrap();
        upsert_batch(
            dir.path(),
            "scanner-a",
            vec![sample("R1", "critical", "a.rs", 1), sample("R2", "low", "b.rs", 2)],
        )
        .unwrap();
        upsert_batch(dir.path(), "scanner-b", vec![sample("R3", "critical", "c.rs", 3)]).unwrap();

        let s = stats(dir.path()).unwrap();
        assert_eq!(s.total, 3);
        assert_eq!(s.by_module.get("scanner-a"), Some(&2));
        assert_eq!(s.by_module.get("scanner-b"), Some(&1));
        assert_eq!(s.by_severity.get("critical"), Some(&2));
        assert_eq!(s.by_status.get("open"), Some(&3));
    }

    #[test]
    fn query_filters_by_module_severity_status_and_text() {
        let dir = tempdir().unwrap();
        upsert_batch(
            dir.path(),
            "scanner-a",
            vec![sample("R1", "critical", "a.rs", 1), sample("R2", "low", "b.rs", 2)],
        )
        .unwrap();

        let by_sev = query(
            dir.path(),
            &FindingsFilter { severities: vec!["critical".into()], ..Default::default() },
        )
        .unwrap();
        assert_eq!(by_sev.len(), 1);
        assert_eq!(by_sev[0].rule_id, "R1");

        let by_text = query(
            dir.path(),
            &FindingsFilter { text: Some("R2".into()), ..Default::default() },
        )
        .unwrap();
        assert_eq!(by_text.len(), 1);
        assert_eq!(by_text[0].rule_id, "R2");
    }

    #[test]
    fn export_json_produces_valid_json() {
        let dir = tempdir().unwrap();
        upsert_batch(dir.path(), "test-scanner", vec![sample("R1", "high", "a.rs", 10)]).unwrap();
        let json = export_json(dir.path(), &FindingsFilter::default()).unwrap();
        let parsed: Vec<Finding> = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.len(), 1);
    }

    #[test]
    fn set_status_rejects_invalid_status() {
        let dir = tempdir().unwrap();
        upsert_batch(dir.path(), "test-scanner", vec![sample("R1", "high", "a.rs", 10)]).unwrap();
        let found = query(dir.path(), &FindingsFilter::default()).unwrap();
        let err = set_status(dir.path(), &[found[0].id.clone()], "ignored").unwrap_err();
        assert!(err.contains("invalid status"));
    }
}
