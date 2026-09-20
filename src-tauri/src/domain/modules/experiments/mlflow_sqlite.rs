//! MLflow's SQLAlchemy SQLite backend store (used when the tracking
//! server is started with `--backend-store-uri sqlite:///mlflow.db`
//! instead of the filesystem store). Schema is MLflow's own stable,
//! documented tables (`experiments`, `runs`, `params`, `metrics`,
//! `latest_metrics`, `tags`) — opened read-only so this can never corrupt
//! a live tracking store.

use super::{ArtifactEntry, Experiment, MetricHistory, MetricPoint, Run, TrackerBackend};
use rusqlite::{Connection, OpenFlags};
use std::collections::HashMap;

fn open_ro(path: &str) -> Result<Connection, String> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())
}

pub fn detect(path: &str) -> bool {
    let Ok(conn) = open_ro(path) else { return false };
    conn.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN ('experiments', 'runs')",
        [],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n >= 2)
    .unwrap_or(false)
}

pub fn list_experiments(path: &str) -> Result<Vec<Experiment>, String> {
    let conn = open_ro(path)?;
    let mut stmt = conn
        .prepare(
            "SELECT e.experiment_id, e.name, COUNT(r.run_uuid) \
             FROM experiments e LEFT JOIN runs r ON r.experiment_id = e.experiment_id \
             WHERE e.lifecycle_stage = 'active' \
             GROUP BY e.experiment_id, e.name",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            let name: String = r.get(1)?;
            let run_count: i64 = r.get(2)?;
            Ok(Experiment { id: id.to_string(), name, backend: TrackerBackend::MlflowSqlite, run_count })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

fn read_kv(conn: &Connection, table: &str, run_uuid: &str) -> Result<HashMap<String, String>, String> {
    let sql = format!("SELECT key, value FROM {table} WHERE run_uuid = ?1");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([run_uuid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
    let mut out = HashMap::new();
    for row in rows {
        let (k, v) = row.map_err(|e| e.to_string())?;
        out.insert(k, v);
    }
    Ok(out)
}

/// `latest_metrics` holds one row per (run, key) — MLflow's own "current
/// value" table, distinct from `metrics`' full step history. Falls back to
/// a max-step query for schemas old enough not to have that table.
fn read_latest_metrics(conn: &Connection, run_uuid: &str) -> Result<HashMap<String, f64>, String> {
    let mut out = HashMap::new();
    let prepared = conn.prepare("SELECT key, value FROM latest_metrics WHERE run_uuid = ?1");
    match prepared {
        Ok(mut stmt) => {
            let rows = stmt.query_map([run_uuid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?))).map_err(|e| e.to_string())?;
            for row in rows {
                let (k, v) = row.map_err(|e| e.to_string())?;
                out.insert(k, v);
            }
        }
        Err(_) => {
            let mut stmt2 = conn
                .prepare(
                    "SELECT key, value FROM metrics m1 WHERE run_uuid = ?1 \
                     AND step = (SELECT MAX(step) FROM metrics m2 WHERE m2.run_uuid = m1.run_uuid AND m2.key = m1.key)",
                )
                .map_err(|e| e.to_string())?;
            let rows2 = stmt2.query_map([run_uuid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?))).map_err(|e| e.to_string())?;
            for row in rows2 {
                let (k, v) = row.map_err(|e| e.to_string())?;
                out.insert(k, v);
            }
        }
    }
    Ok(out)
}

fn duration_and_start(start_time: Option<i64>, end_time: Option<i64>) -> (Option<i64>, String) {
    let duration_ms = match (start_time, end_time) {
        (Some(s), Some(e)) if e >= s => Some(e - s),
        _ => None,
    };
    let started_at = start_time.and_then(chrono::DateTime::from_timestamp_millis).map(|dt| dt.to_rfc3339()).unwrap_or_default();
    (duration_ms, started_at)
}

pub fn list_runs(path: &str, experiment_id: &str) -> Result<Vec<Run>, String> {
    let conn = open_ro(path)?;
    let exp_id_num: i64 = experiment_id.parse().map_err(|_| format!("invalid experiment id: {experiment_id}"))?;
    let mut stmt = conn
        .prepare("SELECT run_uuid, name, status, start_time, end_time FROM runs WHERE experiment_id = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([exp_id_num], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut out = vec![];
    for (id, name, status, start_time, end_time) in rows {
        let params = read_kv(&conn, "params", &id)?;
        let tags = read_kv(&conn, "tags", &id)?;
        let metrics = read_latest_metrics(&conn, &id)?;
        let (duration_ms, started_at) = duration_and_start(start_time, end_time);
        out.push(Run { id, experiment_id: experiment_id.to_string(), name, status, started_at, duration_ms, params, metrics, tags });
    }
    out.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    Ok(out)
}

pub fn run_detail(path: &str, run_id: &str) -> Result<Option<Run>, String> {
    let conn = open_ro(path)?;
    let result = conn.query_row(
        "SELECT run_uuid, name, status, start_time, end_time, experiment_id FROM runs WHERE run_uuid = ?1",
        [run_id],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, i64>(5)?,
            ))
        },
    );
    let Ok((id, name, status, start_time, end_time, exp_id)) = result else { return Ok(None) };
    let params = read_kv(&conn, "params", &id)?;
    let tags = read_kv(&conn, "tags", &id)?;
    let metrics = read_latest_metrics(&conn, &id)?;
    let (duration_ms, started_at) = duration_and_start(start_time, end_time);
    Ok(Some(Run { id, experiment_id: exp_id.to_string(), name, status, started_at, duration_ms, params, metrics, tags }))
}

pub fn metric_history(path: &str, run_id: &str, key: &str) -> Result<MetricHistory, String> {
    let conn = open_ro(path)?;
    let mut stmt = conn
        .prepare("SELECT step, value, timestamp FROM metrics WHERE run_uuid = ?1 AND key = ?2 ORDER BY step ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([run_id, key], |r| Ok(MetricPoint { step: r.get(0)?, value: r.get(1)?, ts: r.get(2)? })).map_err(|e| e.to_string())?;
    let points = rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    Ok(MetricHistory { key: key.to_string(), points })
}

pub fn artifacts(_path: &str, _run_id: &str) -> Vec<ArtifactEntry> {
    // The SQLite store only records `artifact_uri` (a location, not a
    // listing) — enumerating it means reading a separate filesystem or
    // object-store path unrelated to the DB itself; out of v1 scope.
    vec![]
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn seed_db() -> (TempDir, String) {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("mlflow.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE experiments (experiment_id INTEGER PRIMARY KEY, name TEXT, lifecycle_stage TEXT);
             CREATE TABLE runs (run_uuid TEXT PRIMARY KEY, name TEXT, status TEXT, start_time INTEGER, end_time INTEGER, experiment_id INTEGER);
             CREATE TABLE params (key TEXT, value TEXT, run_uuid TEXT);
             CREATE TABLE tags (key TEXT, value TEXT, run_uuid TEXT);
             CREATE TABLE metrics (key TEXT, value REAL, timestamp INTEGER, step INTEGER, run_uuid TEXT);
             CREATE TABLE latest_metrics (key TEXT, value REAL, run_uuid TEXT);
             INSERT INTO experiments VALUES (1, 'my-experiment', 'active');
             INSERT INTO runs VALUES ('abc123', 'bold-fox-14', 'FINISHED', 1700000000000, 1700000005000, 1);
             INSERT INTO params VALUES ('lr', '0.001', 'abc123');
             INSERT INTO tags VALUES ('mlflow.runName', 'bold-fox-14', 'abc123');
             INSERT INTO metrics VALUES ('acc', 0.5, 1700000001000, 0, 'abc123');
             INSERT INTO metrics VALUES ('acc', 0.91, 1700000003000, 2, 'abc123');
             INSERT INTO latest_metrics VALUES ('acc', 0.91, 'abc123');",
        )
        .unwrap();
        (dir, path.to_string_lossy().to_string())
    }

    #[test]
    fn detect_is_false_for_a_db_without_the_mlflow_schema() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("empty.db");
        Connection::open(&path).unwrap();
        assert!(!detect(path.to_str().unwrap()));
    }

    #[test]
    fn detect_is_true_for_a_real_mlflow_schema() {
        let (_dir, path) = seed_db();
        assert!(detect(&path));
    }

    #[test]
    fn list_experiments_counts_runs_via_the_join() {
        let (_dir, path) = seed_db();
        let exps = list_experiments(&path).unwrap();
        assert_eq!(exps.len(), 1);
        assert_eq!(exps[0].name, "my-experiment");
        assert_eq!(exps[0].run_count, 1);
    }

    #[test]
    fn list_runs_reads_params_tags_and_latest_metrics() {
        let (_dir, path) = seed_db();
        let runs = list_runs(&path, "1").unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].name, "bold-fox-14");
        assert_eq!(runs[0].params.get("lr").unwrap(), "0.001");
        assert_eq!(runs[0].metrics.get("acc"), Some(&0.91));
        assert_eq!(runs[0].duration_ms, Some(5000));
    }

    #[test]
    fn list_runs_rejects_a_non_numeric_experiment_id() {
        let (_dir, path) = seed_db();
        let err = list_runs(&path, "not-a-number").unwrap_err();
        assert!(err.contains("invalid experiment id"));
    }

    #[test]
    fn run_detail_finds_a_run_by_uuid() {
        let (_dir, path) = seed_db();
        let run = run_detail(&path, "abc123").unwrap().unwrap();
        assert_eq!(run.experiment_id, "1");
    }

    #[test]
    fn run_detail_returns_none_for_an_unknown_run() {
        let (_dir, path) = seed_db();
        assert!(run_detail(&path, "ghost").unwrap().is_none());
    }

    #[test]
    fn metric_history_returns_points_ordered_by_step() {
        let (_dir, path) = seed_db();
        let hist = metric_history(&path, "abc123", "acc").unwrap();
        assert_eq!(hist.points.len(), 2);
        assert_eq!(hist.points[1].value, 0.91);
        assert_eq!(hist.points[1].step, 2);
    }

    #[test]
    fn read_latest_metrics_falls_back_to_max_step_when_latest_metrics_table_is_absent() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("old.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE experiments (experiment_id INTEGER PRIMARY KEY, name TEXT, lifecycle_stage TEXT);
             CREATE TABLE runs (run_uuid TEXT PRIMARY KEY, name TEXT, status TEXT, start_time INTEGER, end_time INTEGER, experiment_id INTEGER);
             CREATE TABLE params (key TEXT, value TEXT, run_uuid TEXT);
             CREATE TABLE tags (key TEXT, value TEXT, run_uuid TEXT);
             CREATE TABLE metrics (key TEXT, value REAL, timestamp INTEGER, step INTEGER, run_uuid TEXT);
             INSERT INTO experiments VALUES (1, 'old-exp', 'active');
             INSERT INTO runs VALUES ('r1', 'old-run', 'FINISHED', 1, 2, 1);
             INSERT INTO metrics VALUES ('acc', 0.5, 1, 0, 'r1');
             INSERT INTO metrics VALUES ('acc', 0.7, 2, 1, 'r1');",
        )
        .unwrap();
        let runs = list_runs(path.to_str().unwrap(), "1").unwrap();
        assert_eq!(runs[0].metrics.get("acc"), Some(&0.7));
    }

    #[test]
    fn artifacts_is_a_documented_empty_cut_for_the_sqlite_backend() {
        assert!(artifacts("ignored", "ignored").is_empty());
    }
}
