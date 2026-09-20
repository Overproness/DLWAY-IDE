//! SQLite engine for the Database Query Optimizer — via the already-present
//! `rusqlite` (bundled sqlite3), so this path works with zero external
//! setup. Every connection is opened `SQLITE_OPEN_READ_ONLY`; that's the
//! actual safety guarantee for "EXPLAIN ANALYZE" here (there's no need for
//! a transaction/rollback dance — the OS-level file handle can't write).

use super::db_optimizer::{
    self, DbConn, DbTestResult, ExplainResult, IndexRec, PlanCost, PlanNode, SchemaColumn, SchemaIndex, SchemaTable, SlowQueriesResult, SlowQuery,
};
use rusqlite::{Connection, OpenFlags};
use std::collections::HashSet;
use std::path::Path;

fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn open_ro(conn_meta: &DbConn) -> Result<Connection, String> {
    let path = conn_meta.file.as_ref().ok_or_else(|| "SQLite connection is missing a file path".to_string())?;
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())
}

pub fn test_connection(conn_meta: &DbConn) -> DbTestResult {
    match open_ro(conn_meta) {
        Ok(db) => {
            let version: String = db.query_row("SELECT sqlite_version()", [], |r| r.get(0)).unwrap_or_default();
            DbTestResult { ok: true, server_version: Some(version), slow_source: Some("workspace .sql scan".to_string()), error: None }
        }
        Err(e) => DbTestResult { ok: false, server_version: None, slow_source: None, error: Some(e) },
    }
}

pub fn schema(conn_meta: &DbConn) -> Result<Vec<SchemaTable>, String> {
    let db = open_ro(conn_meta)?;

    let mut table_stmt = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .map_err(|e| e.to_string())?;
    let table_names: Vec<String> = table_stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    drop(table_stmt);

    let mut tables = Vec::with_capacity(table_names.len());
    for name in table_names {
        let quoted = quote_ident(&name);

        let mut col_stmt = db.prepare(&format!("PRAGMA table_info({quoted})")).map_err(|e| e.to_string())?;
        let columns: Vec<SchemaColumn> = col_stmt
            .query_map([], |r| {
                Ok(SchemaColumn { name: r.get::<_, String>(1)?, r#type: r.get::<_, String>(2)?, nullable: r.get::<_, i64>(3)? == 0 })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        drop(col_stmt);

        let mut idx_stmt = db.prepare(&format!("PRAGMA index_list({quoted})")).map_err(|e| e.to_string())?;
        let idx_rows: Vec<(String, i64)> = idx_stmt
            .query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        drop(idx_stmt);

        let mut indexes = Vec::with_capacity(idx_rows.len());
        for (idx_name, unique) in idx_rows {
            let mut info_stmt = db.prepare(&format!("PRAGMA index_info({})", quote_ident(&idx_name))).map_err(|e| e.to_string())?;
            let cols: Vec<String> = info_stmt
                .query_map([], |r| r.get::<_, String>(2))
                .map_err(|e| e.to_string())?
                .collect::<Result<_, _>>()
                .map_err(|e| e.to_string())?;
            indexes.push(SchemaIndex { name: idx_name, columns: cols, unique: unique != 0, scans: None });
        }

        let approx_rows: Option<i64> = db.query_row(&format!("SELECT COUNT(*) FROM {quoted}"), [], |r| r.get(0)).ok();

        tables.push(SchemaTable { name, schema: "main".to_string(), columns, indexes, approx_rows, size_bytes: None });
    }

    Ok(tables)
}

/// SQLite's `EXPLAIN QUERY PLAN` doesn't have engine-assigned "root" node —
/// it's a flat `(id, parent, detail)` table forming a tree by `parent`
/// membership. Builds the same `PlanNode` shape the Postgres path produces
/// so the UI's tree renderer doesn't need to know which engine ran.
fn build_query_plan_tree(rows: Vec<(i64, i64, String)>) -> PlanNode {
    let ids: HashSet<i64> = rows.iter().map(|r| r.0).collect();
    let mut children_of: std::collections::HashMap<i64, Vec<(i64, i64, String)>> = std::collections::HashMap::new();
    for r in &rows {
        children_of.entry(r.1).or_default().push(r.clone());
    }

    fn build(id: i64, detail: &str, children_of: &std::collections::HashMap<i64, Vec<(i64, i64, String)>>) -> PlanNode {
        let node_type = detail.split_whitespace().next().unwrap_or("NODE").to_string();
        let children = children_of
            .get(&id)
            .map(|kids| kids.iter().map(|(cid, _, cdetail)| build(*cid, cdetail, children_of)).collect())
            .unwrap_or_default();
        PlanNode {
            id: id.to_string(),
            node_type,
            relation: extract_table_name(detail),
            cost: PlanCost { startup: 0.0, total: 0.0 },
            rows: 0.0,
            actual_ms: None,
            actual_rows: None,
            loops: None,
            extra: serde_json::json!({ "detail": detail }),
            children,
            warnings: vec![],
        }
    }

    let roots: Vec<&(i64, i64, String)> = rows.iter().filter(|r| !ids.contains(&r.1)).collect();

    match roots.as_slice() {
        [] if rows.is_empty() => PlanNode {
            id: "root".to_string(),
            node_type: "QUERY PLAN".to_string(),
            relation: None,
            cost: PlanCost { startup: 0.0, total: 0.0 },
            rows: 0.0,
            actual_ms: None,
            actual_rows: None,
            loops: None,
            extra: serde_json::json!({}),
            children: vec![],
            warnings: vec![],
        },
        [(id, _, detail)] => build(*id, detail, &children_of),
        many => PlanNode {
            id: "root".to_string(),
            node_type: "QUERY PLAN".to_string(),
            relation: None,
            cost: PlanCost { startup: 0.0, total: 0.0 },
            rows: 0.0,
            actual_ms: None,
            actual_rows: None,
            loops: None,
            extra: serde_json::json!({}),
            children: many.iter().map(|(id, _, detail)| build(*id, detail, &children_of)).collect(),
            warnings: vec![],
        },
    }
}

fn extract_table_name(detail: &str) -> Option<String> {
    let mut parts = detail.split_whitespace();
    let first = parts.next()?;
    if first.eq_ignore_ascii_case("SCAN") || first.eq_ignore_ascii_case("SEARCH") {
        parts.next().map(|s| s.to_string())
    } else {
        None
    }
}

pub fn explain(conn_meta: &DbConn, sql: &str, analyze: bool) -> Result<ExplainResult, String> {
    if analyze && !db_optimizer::is_single_select(sql)? {
        return Err("EXPLAIN ANALYZE only runs a single SELECT/CTE statement".to_string());
    }

    let db = open_ro(conn_meta)?;

    let mut stmt = db.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).map_err(|e| e.to_string())?;
    let rows: Vec<(i64, i64, String)> = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(3)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);

    let mut plan = build_query_plan_tree(rows);

    if analyze {
        let started = std::time::Instant::now();
        // The connection is opened read-only, so this can't persist
        // anything regardless of what the query does — no transaction
        // guard needed on top of that (unlike Postgres/MySQL sockets,
        // there's no separate "read-only session" vs. "file is read-only"
        // distinction to worry about here).
        let actual_rows: i64 = db
            .query_row(&format!("SELECT COUNT(*) FROM ({sql})"), [], |r| r.get(0))
            .map_err(|e| format!("ANALYZE execution failed: {e}"))?;
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        plan.actual_ms = Some(elapsed_ms);
        plan.actual_rows = Some(actual_rows as f64);
        plan.warnings.push(
            "SQLite's EXPLAIN QUERY PLAN has no per-node cost/timing — actual_ms/actual_rows reflect the whole query and are shown on the root node only."
                .to_string(),
        );
    }

    db_optimizer::annotate_plan_warnings(&mut plan);
    let raw = serde_json::to_string_pretty(&plan).map_err(|e| e.to_string())?;
    Ok(ExplainResult { plan, raw })
}

fn collect_relations(node: &PlanNode, out: &mut HashSet<String>) {
    if let Some(r) = &node.relation {
        out.insert(r.clone());
    }
    for c in &node.children {
        collect_relations(c, out);
    }
}

pub fn recommendations(conn_meta: &DbConn, sql: &str) -> Result<Vec<IndexRec>, String> {
    let explained = explain(conn_meta, sql, false)?;
    let tables = schema(conn_meta)?;
    let where_cols = db_optimizer::extract_where_columns(sql);
    let order_cols = db_optimizer::extract_order_by_columns(sql);

    let mut referenced = HashSet::new();
    collect_relations(&explained.plan, &mut referenced);

    let mut recs = Vec::new();
    for table_name in referenced {
        let Some(t) = tables.iter().find(|t| t.name == table_name) else { continue };
        let indexed_cols: Vec<String> = t.indexes.iter().flat_map(|i| i.columns.clone()).collect();
        recs.extend(
            db_optimizer::recommend_indexes(&explained.plan, &where_cols, &order_cols, &indexed_cols).into_iter().filter(|r| r.table == table_name),
        );
    }
    Ok(recs)
}

/// SQLite has no server-side query stats, so the "slow queries" tab
/// becomes candidate discovery: SELECT statements found in the
/// workspace's `.sql` files, untimed.
pub fn slow_query_candidates(root: &Path) -> SlowQueriesResult {
    let mut queries = Vec::new();
    let walker = ignore::WalkBuilder::new(root).standard_filters(true).max_depth(Some(12)).build();

    'outer: for entry in walker.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("sql") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(path) else { continue };
        for (i, stmt) in text.split(';').enumerate() {
            let trimmed = stmt.trim();
            if trimmed.is_empty() || !trimmed.to_uppercase().contains("SELECT") {
                continue;
            }
            queries.push(SlowQuery {
                query_id: format!("{}:{}", path.display(), i),
                text: trimmed.to_string(),
                calls: 0,
                mean_ms: 0.0,
                total_ms: 0.0,
                rows: 0,
            });
            if queries.len() >= 200 {
                break 'outer;
            }
        }
    }

    SlowQueriesResult {
        available: true,
        queries,
        hint: Some("SQLite has no server-side query stats — these are candidate SELECTs found in workspace .sql files, not timed.".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_db() -> (tempfile::TempDir, DbConn) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fixture.sqlite");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, status TEXT, created_at TEXT);
             CREATE TABLE small (id INTEGER PRIMARY KEY);",
        )
        .unwrap();
        {
            let mut stmt = db.prepare("INSERT INTO orders (customer_id, status, created_at) VALUES (?1, 'open', '2026-01-01')").unwrap();
            for i in 0..500 {
                stmt.execute([i % 50]).unwrap();
            }
        }
        drop(db);

        let conn = DbConn {
            id: "fixture".to_string(),
            engine: "sqlite".to_string(),
            label: "fixture".to_string(),
            host: None,
            port: None,
            database: None,
            user: None,
            ssl: false,
            file: Some(path.to_string_lossy().to_string()),
        };
        (dir, conn)
    }

    #[test]
    fn test_connection_reports_sqlite_version() {
        let (_dir, conn) = fixture_db();
        let result = test_connection(&conn);
        assert!(result.ok);
        assert!(result.server_version.is_some());
    }

    #[test]
    fn test_connection_errors_without_a_file_path() {
        let conn = DbConn {
            id: "x".to_string(),
            engine: "sqlite".to_string(),
            label: "x".to_string(),
            host: None,
            port: None,
            database: None,
            user: None,
            ssl: false,
            file: None,
        };
        let result = test_connection(&conn);
        assert!(!result.ok);
    }

    #[test]
    fn schema_lists_tables_columns_and_row_counts() {
        let (_dir, conn) = fixture_db();
        let tables = schema(&conn).unwrap();
        let orders = tables.iter().find(|t| t.name == "orders").unwrap();
        assert_eq!(orders.approx_rows, Some(500));
        assert!(orders.columns.iter().any(|c| c.name == "customer_id"));
        assert!(tables.iter().any(|t| t.name == "small"));
    }

    #[test]
    fn explain_flags_a_full_scan_and_advisor_suggests_matching_index() {
        let (_dir, conn) = fixture_db();
        let explained = explain(&conn, "SELECT * FROM orders WHERE customer_id = 5", false).unwrap();
        assert_eq!(explained.plan.node_type.to_uppercase(), "SCAN");
        assert_eq!(explained.plan.relation.as_deref(), Some("orders"));

        let recs = recommendations(&conn, "SELECT * FROM orders WHERE customer_id = 5").unwrap();
        assert!(recs.iter().any(|r| r.ddl.contains("customer_id") && r.table == "orders"));
    }

    #[test]
    fn creating_the_recommended_index_turns_the_scan_into_a_search_and_clears_the_recommendation() {
        let (_dir, conn) = fixture_db();
        let sql = "SELECT * FROM orders WHERE customer_id = 5";

        let before = recommendations(&conn, sql).unwrap();
        assert!(!before.is_empty(), "expected a recommendation before the index exists");

        {
            let path = conn.file.as_ref().unwrap();
            let db = Connection::open(path).unwrap();
            db.execute_batch("CREATE INDEX ix_orders_customer_id ON orders(customer_id);").unwrap();
        }

        let explained_after = explain(&conn, sql, false).unwrap();
        assert_eq!(explained_after.plan.node_type.to_uppercase(), "SEARCH");

        let after = recommendations(&conn, sql).unwrap();
        assert!(after.is_empty(), "expected no recommendation once the index exists");
    }

    #[test]
    fn explain_analyze_executes_and_reports_actual_row_count() {
        let (_dir, conn) = fixture_db();
        let explained = explain(&conn, "SELECT * FROM orders WHERE customer_id = 5", true).unwrap();
        // 500 rows, customer_id cycles 0..49 => 10 rows match customer_id=5.
        assert_eq!(explained.plan.actual_rows, Some(10.0));
        assert!(explained.plan.actual_ms.is_some());
    }

    #[test]
    fn explain_analyze_rejects_non_select_statements() {
        let (_dir, conn) = fixture_db();
        let err = explain(&conn, "DELETE FROM orders", true).unwrap_err();
        assert!(err.contains("single SELECT"));
    }

    #[test]
    fn explain_analyze_never_mutates_the_database() {
        let (_dir, conn) = fixture_db();
        let before: i64 = {
            let db = open_ro(&conn).unwrap();
            db.query_row("SELECT COUNT(*) FROM orders", [], |r| r.get(0)).unwrap()
        };
        // Even a query that looks like it could have side effects (it
        // doesn't here, but exercises the same guarded path) can't persist
        // anything against a read-only file handle.
        let _ = explain(&conn, "SELECT * FROM orders WHERE id = 1", true);
        let after: i64 = {
            let db = open_ro(&conn).unwrap();
            db.query_row("SELECT COUNT(*) FROM orders", [], |r| r.get(0)).unwrap()
        };
        assert_eq!(before, after);
    }

    #[test]
    fn extract_table_name_reads_scan_and_search_details() {
        assert_eq!(extract_table_name("SCAN orders"), Some("orders".to_string()));
        assert_eq!(extract_table_name("SEARCH orders USING INDEX ix (customer_id=?)"), Some("orders".to_string()));
        assert_eq!(extract_table_name("USE TEMP B-TREE FOR ORDER BY"), None);
    }

    #[test]
    fn slow_query_candidates_finds_select_statements_in_sql_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("queries.sql"), "SELECT * FROM orders; -- comment\nUPDATE orders SET x=1; SELECT id FROM small;").unwrap();
        let result = slow_query_candidates(dir.path());
        assert!(result.available);
        assert_eq!(result.queries.len(), 2);
        assert!(result.queries.iter().all(|q| q.text.to_uppercase().contains("SELECT")));
    }

    #[test]
    fn slow_query_candidates_is_empty_for_a_workspace_with_no_sql_files() {
        let dir = tempfile::tempdir().unwrap();
        let result = slow_query_candidates(dir.path());
        assert!(result.queries.is_empty());
    }
}
