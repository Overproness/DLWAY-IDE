//! Database Query Optimizer — shared types, the SQL statement classifier,
//! the unified EXPLAIN-plan model + warning heuristics, the index advisor,
//! and connection-profile storage. Engine-specific live I/O lives in
//! `db_optimizer_sqlite.rs` (rusqlite, always available) and
//! `db_optimizer_postgres.rs` (sqlx).
//!
//! **MySQL is not implemented in this build.** `sqlx`'s MySQL driver needs
//! `rsa` (for `caching_sha2_password` auth), which needs `rand`'s 0.9 API —
//! incompatible with this workspace's hard `rand = 0.8.5` git-patch pin
//! (kept for `candle-core`/`half` ML-crate compatibility elsewhere; verified
//! empirically, not a guess — see the Cargo.toml comment on `sqlx`). The
//! `engine` field still accepts `"mysql"` for forward compatibility, but
//! every live-I/O function rejects it with a clear, typed error, and the
//! connection dialog disables it.

use crate::domain::extensions::module_registry;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

// --- wire types -----------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbConn {
    pub id: String,
    pub engine: String, // "postgres" | "sqlite" | "mysql" (mysql: rejected at runtime — see module docs)
    pub label: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub user: Option<String>,
    pub ssl: bool,
    pub file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlowQuery {
    pub query_id: String,
    pub text: String,
    pub calls: i64,
    pub mean_ms: f64,
    pub total_ms: f64,
    pub rows: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlowQueriesResult {
    pub available: bool,
    pub queries: Vec<SlowQuery>,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanCost {
    pub startup: f64,
    pub total: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanNode {
    pub id: String,
    pub node_type: String,
    pub relation: Option<String>,
    pub cost: PlanCost,
    pub rows: f64,
    pub actual_ms: Option<f64>,
    pub actual_rows: Option<f64>,
    pub loops: Option<f64>,
    pub extra: serde_json::Value,
    pub children: Vec<PlanNode>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExplainResult {
    pub plan: PlanNode,
    pub raw: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexRec {
    pub severity: String, // "high" | "medium" | "low"
    pub rationale: String,
    pub ddl: String,
    pub table: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchemaColumn {
    pub name: String,
    pub r#type: String,
    pub nullable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchemaIndex {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub scans: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchemaTable {
    pub name: String,
    pub schema: String,
    pub columns: Vec<SchemaColumn>,
    pub indexes: Vec<SchemaIndex>,
    pub approx_rows: Option<i64>,
    pub size_bytes: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbTestResult {
    pub ok: bool,
    pub server_version: Option<String>,
    pub slow_source: Option<String>,
    pub error: Option<String>,
}

// --- statement classifier ---------------------------------------------

/// A single `SELECT`/`WITH … SELECT` statement is the only thing ANALYZE
/// (which executes) may run. Anything else — multiple statements, a
/// mutating statement, DDL, a parse failure — is refused. Uses a real SQL
/// AST (`sqlparser`) rather than regex, since regex-based "is this a
/// SELECT" checks are trivially wrong on comments/strings containing
/// keywords.
pub fn is_single_select(sql: &str) -> Result<bool, String> {
    let dialect = sqlparser::dialect::GenericDialect {};
    let statements = sqlparser::parser::Parser::parse_sql(&dialect, sql).map_err(|e| format!("couldn't parse SQL: {e}"))?;
    if statements.len() != 1 {
        return Ok(false);
    }
    Ok(matches!(statements[0], sqlparser::ast::Statement::Query(_)))
}

// --- plan warning heuristics --------------------------------------------

const SEQ_SCAN_ROW_THRESHOLD: f64 = 10_000.0;
const ESTIMATE_MISMATCH_RATIO: f64 = 10.0;

/// Walks a unified plan tree bottom-up and attaches human-readable
/// warnings per node — the same heuristics regardless of which engine
/// produced the tree, since by this point everything is normalized into
/// `PlanNode`.
pub fn annotate_plan_warnings(node: &mut PlanNode) {
    for child in &mut node.children {
        annotate_plan_warnings(child);
    }

    let node_type_lower = node.node_type.to_lowercase();
    let mut warnings = Vec::new();
    let is_full_scan = node_type_lower.contains("scan") && !node_type_lower.contains("index");

    if is_full_scan && node.rows >= SEQ_SCAN_ROW_THRESHOLD {
        warnings.push(format!("sequential scan over an estimated {} rows", node.rows as i64));
    }

    if let Some(sort_method) = node.extra.get("Sort Method").and_then(|v| v.as_str()) {
        if sort_method.to_lowercase().contains("external") {
            warnings.push("sort spilled to disk (external sort) — consider work_mem or an index avoiding the sort".to_string());
        }
    }

    if let (Some(actual_rows), true) = (node.actual_rows, node.rows > 0.0) {
        let ratio = if actual_rows > node.rows { actual_rows / node.rows } else { node.rows / actual_rows.max(0.001) };
        if ratio >= ESTIMATE_MISMATCH_RATIO {
            warnings.push(format!("row estimate off by {:.0}x from actual ({} estimated vs {} actual)", ratio, node.rows as i64, actual_rows as i64));
        }
    }

    if node_type_lower.contains("nested loop") {
        if let Some(big_child) = node.children.iter().find(|c| c.rows >= SEQ_SCAN_ROW_THRESHOLD) {
            warnings.push(format!("nested loop with a large inner relation ({} est. rows)", big_child.rows as i64));
        }
    }

    node.warnings = warnings;
}

// --- index advisor -----------------------------------------------------

/// Pulls column references out of a `WHERE`/`ORDER BY` expression tree.
/// Deliberately conservative: it doesn't try to resolve which table a
/// column belongs to (no per-column table binding is available from
/// `sqlparser` without a schema catalog), so multi-table joins can
/// over-attribute a column to the wrong table's scan node. Fine for the
/// common single-table case; documented as a v1 limitation for joins.
fn collect_expr_columns(expr: &sqlparser::ast::Expr, out: &mut Vec<String>) {
    use sqlparser::ast::Expr;
    match expr {
        Expr::Identifier(ident) => out.push(ident.value.clone()),
        Expr::CompoundIdentifier(idents) => {
            if let Some(last) = idents.last() {
                out.push(last.value.clone());
            }
        }
        Expr::BinaryOp { left, right, .. } => {
            collect_expr_columns(left, out);
            collect_expr_columns(right, out);
        }
        Expr::UnaryOp { expr, .. } | Expr::Nested(expr) | Expr::IsNull(expr) | Expr::IsNotNull(expr) => collect_expr_columns(expr, out),
        Expr::InList { expr, .. } | Expr::Between { expr, .. } | Expr::Like { expr, .. } => collect_expr_columns(expr, out),
        _ => {}
    }
}

fn parsed_query(sql: &str) -> Option<sqlparser::ast::Query> {
    let dialect = sqlparser::dialect::GenericDialect {};
    let statements = sqlparser::parser::Parser::parse_sql(&dialect, sql).ok()?;
    match statements.into_iter().next()? {
        sqlparser::ast::Statement::Query(query) => Some(*query),
        _ => None,
    }
}

/// Columns referenced in the statement's `WHERE` clause — engine-agnostic
/// (unlike scraping Postgres's "Filter" text or SQLite's free-text scan
/// "detail" string, which don't even exist for a plain unindexed scan).
pub fn extract_where_columns(sql: &str) -> Vec<String> {
    let Some(query) = parsed_query(sql) else { return vec![] };
    let mut cols = Vec::new();
    if let sqlparser::ast::SetExpr::Select(select) = query.body.as_ref() {
        if let Some(selection) = &select.selection {
            collect_expr_columns(selection, &mut cols);
        }
    }
    cols
}

/// Columns referenced in the statement's `ORDER BY` clause.
pub fn extract_order_by_columns(sql: &str) -> Vec<String> {
    let Some(query) = parsed_query(sql) else { return vec![] };
    let mut cols = Vec::new();
    if let Some(order_by) = &query.order_by {
        for item in &order_by.exprs {
            collect_expr_columns(&item.expr, &mut cols);
        }
    }
    cols
}

/// `existing_indexed_columns` is the set of columns already covered by an
/// index on `table` (any position — a conservative "don't suggest a
/// duplicate" check, not full leftmost-prefix reasoning).
fn table_already_indexed(existing_indexed_columns: &[String], column: &str) -> bool {
    existing_indexed_columns.iter().any(|c| c.eq_ignore_ascii_case(column))
}

/// Recommends indexes from a plan tree + the query's WHERE/ORDER BY
/// columns + the target table's existing index columns — full scans on a
/// filtered, unindexed column, and sorts on unindexed keys. Never touches
/// the database; DDL is copy-only.
pub fn recommend_indexes(node: &PlanNode, where_columns: &[String], order_by_columns: &[String], existing_indexed_columns: &[String]) -> Vec<IndexRec> {
    let mut recs = Vec::new();
    recommend_indexes_rec(node, where_columns, order_by_columns, existing_indexed_columns, &mut recs);
    recs
}

fn recommend_indexes_rec(node: &PlanNode, where_columns: &[String], order_by_columns: &[String], existing_indexed_columns: &[String], out: &mut Vec<IndexRec>) {
    let node_type_lower = node.node_type.to_lowercase();
    let table = node.relation.clone().unwrap_or_default();
    let is_full_scan = node_type_lower.contains("scan") && !node_type_lower.contains("index");

    if is_full_scan && !table.is_empty() {
        for col in where_columns {
            if !table_already_indexed(existing_indexed_columns, col) {
                let severity = if node.rows >= SEQ_SCAN_ROW_THRESHOLD {
                    "high"
                } else if node.rows >= 1000.0 {
                    "medium"
                } else {
                    "low"
                };
                out.push(IndexRec {
                    severity: severity.to_string(),
                    rationale: format!("full scan on `{table}` filtering by `{col}` ({} est. rows)", node.rows as i64),
                    ddl: format!("CREATE INDEX ix_{table}_{col} ON {table}({col});"),
                    table: table.clone(),
                });
            }
        }
    }

    if node_type_lower.contains("sort") && !table.is_empty() {
        let missing: Vec<String> = order_by_columns.iter().filter(|c| !table_already_indexed(existing_indexed_columns, c)).cloned().collect();
        if !missing.is_empty() {
            out.push(IndexRec {
                severity: "low".to_string(),
                rationale: format!("sort on `{table}` without a supporting index on ({})", missing.join(", ")),
                ddl: format!("CREATE INDEX ix_{table}_{} ON {table}({});", missing.join("_"), missing.join(", ")),
                table: table.clone(),
            });
        }
    }

    for child in &node.children {
        recommend_indexes_rec(child, where_columns, order_by_columns, existing_indexed_columns, out);
    }
}

// --- connection profile storage (global — passwords plaintext-at-rest,
// warned about in the UI per master plan §3.6) ------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct StoredDbConn {
    conn: DbConn,
    password: Option<String>,
}

fn connections_path() -> PathBuf {
    module_registry::module_data_dir_global("db-query-optimizer").join("connections.json")
}

fn load_stored_connections() -> Vec<StoredDbConn> {
    std::fs::read_to_string(connections_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_stored_connections(items: &[StoredDbConn]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    std::fs::write(connections_path(), json).map_err(|e| e.to_string())
}

fn merge_stored_connection(mut items: Vec<StoredDbConn>, conn: DbConn, password: Option<String>) -> Vec<StoredDbConn> {
    let existing_password = items.iter().find(|s| s.conn.id == conn.id).and_then(|s| s.password.clone());
    let password = password.or(existing_password);
    items.retain(|s| s.conn.id != conn.id);
    items.push(StoredDbConn { conn, password });
    items
}

pub fn conn_list() -> Vec<DbConn> {
    load_stored_connections().into_iter().map(|s| s.conn).collect()
}

pub fn conn_save(conn: DbConn, password: Option<String>) -> Result<DbConn, String> {
    let items = merge_stored_connection(load_stored_connections(), conn.clone(), password);
    save_stored_connections(&items)?;
    Ok(conn)
}

pub fn conn_delete(id: &str) -> Result<(), String> {
    let mut items = load_stored_connections();
    items.retain(|s| s.conn.id != id);
    save_stored_connections(&items)
}

pub(super) fn find_stored(conn_id: &str) -> Option<StoredDbConn> {
    load_stored_connections().into_iter().find(|s| s.conn.id == conn_id)
}

impl StoredDbConn {
    pub(super) fn conn(&self) -> &DbConn {
        &self.conn
    }
    pub(super) fn password(&self) -> Option<&str> {
        self.password.as_deref()
    }
}

pub const MYSQL_UNSUPPORTED_MSG: &str =
    "MySQL isn't supported in this build (sqlx's MySQL auth driver conflicts with a pinned dependency version used elsewhere in DLWAY). Use Postgres or SQLite.";

// --- dispatch (routes a saved profile's engine to its live implementation) --

fn resolve(conn_id: &str) -> Result<StoredDbConn, String> {
    find_stored(conn_id).ok_or_else(|| format!("connection '{conn_id}' not found"))
}

pub async fn dispatch_test(profile: &DbConn, password: Option<&str>) -> DbTestResult {
    match profile.engine.as_str() {
        "sqlite" => super::db_optimizer_sqlite::test_connection(profile),
        "postgres" => super::db_optimizer_postgres::test_connection(profile, password).await,
        _ => DbTestResult { ok: false, server_version: None, slow_source: None, error: Some(MYSQL_UNSUPPORTED_MSG.to_string()) },
    }
}

pub async fn dispatch_slow_queries(conn_id: &str, root: &std::path::Path, limit: i64) -> Result<SlowQueriesResult, String> {
    let stored = resolve(conn_id)?;
    match stored.conn().engine.as_str() {
        "sqlite" => Ok(super::db_optimizer_sqlite::slow_query_candidates(root)),
        "postgres" => super::db_optimizer_postgres::slow_queries(stored.conn(), stored.password(), limit).await,
        _ => Err(MYSQL_UNSUPPORTED_MSG.to_string()),
    }
}

pub async fn dispatch_explain(conn_id: &str, sql: &str, analyze: bool) -> Result<ExplainResult, String> {
    let stored = resolve(conn_id)?;
    match stored.conn().engine.as_str() {
        "sqlite" => super::db_optimizer_sqlite::explain(stored.conn(), sql, analyze),
        "postgres" => super::db_optimizer_postgres::explain(stored.conn(), stored.password(), sql, analyze).await,
        _ => Err(MYSQL_UNSUPPORTED_MSG.to_string()),
    }
}

pub async fn dispatch_recommendations(conn_id: &str, sql: &str) -> Result<Vec<IndexRec>, String> {
    let stored = resolve(conn_id)?;
    match stored.conn().engine.as_str() {
        "sqlite" => super::db_optimizer_sqlite::recommendations(stored.conn(), sql),
        "postgres" => super::db_optimizer_postgres::recommendations(stored.conn(), stored.password(), sql).await,
        _ => Err(MYSQL_UNSUPPORTED_MSG.to_string()),
    }
}

pub async fn dispatch_schema(conn_id: &str) -> Result<Vec<SchemaTable>, String> {
    let stored = resolve(conn_id)?;
    match stored.conn().engine.as_str() {
        "sqlite" => super::db_optimizer_sqlite::schema(stored.conn()),
        "postgres" => super::db_optimizer_postgres::schema(stored.conn(), stored.password()).await,
        _ => Err(MYSQL_UNSUPPORTED_MSG.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_single_select_accepts_plain_select() {
        assert_eq!(is_single_select("SELECT * FROM orders WHERE customer_id = 1"), Ok(true));
    }

    #[test]
    fn is_single_select_accepts_cte() {
        assert_eq!(is_single_select("WITH recent AS (SELECT * FROM orders) SELECT * FROM recent"), Ok(true));
    }

    #[test]
    fn is_single_select_rejects_insert_update_delete() {
        assert_eq!(is_single_select("INSERT INTO orders (id) VALUES (1)"), Ok(false));
        assert_eq!(is_single_select("UPDATE orders SET status = 'x'"), Ok(false));
        assert_eq!(is_single_select("DELETE FROM orders"), Ok(false));
    }

    #[test]
    fn is_single_select_rejects_ddl() {
        assert_eq!(is_single_select("DROP TABLE orders"), Ok(false));
        assert_eq!(is_single_select("CREATE INDEX ix ON orders(id)"), Ok(false));
    }

    #[test]
    fn is_single_select_rejects_multiple_statements() {
        assert_eq!(is_single_select("SELECT 1; SELECT 2;"), Ok(false));
        assert_eq!(is_single_select("SELECT 1; DROP TABLE orders;"), Ok(false));
    }

    #[test]
    fn is_single_select_errors_on_unparseable_sql() {
        assert!(is_single_select("SELEKT * FRM orders").is_err());
    }

    fn leaf_node(node_type: &str, relation: Option<&str>, rows: f64, extra: serde_json::Value) -> PlanNode {
        PlanNode {
            id: "n1".to_string(),
            node_type: node_type.to_string(),
            relation: relation.map(|s| s.to_string()),
            cost: PlanCost { startup: 0.0, total: 100.0 },
            rows,
            actual_ms: None,
            actual_rows: None,
            loops: None,
            extra,
            children: vec![],
            warnings: vec![],
        }
    }

    #[test]
    fn annotate_plan_warnings_flags_large_seq_scan() {
        let mut node = leaf_node("Seq Scan", Some("orders"), 50_000.0, serde_json::json!({}));
        annotate_plan_warnings(&mut node);
        assert!(node.warnings.iter().any(|w| w.contains("sequential scan")));
    }

    #[test]
    fn annotate_plan_warnings_does_not_flag_small_seq_scan() {
        let mut node = leaf_node("Seq Scan", Some("small_table"), 20.0, serde_json::json!({}));
        annotate_plan_warnings(&mut node);
        assert!(node.warnings.is_empty());
    }

    #[test]
    fn annotate_plan_warnings_flags_external_sort() {
        let mut node = leaf_node("Sort", Some("orders"), 100.0, serde_json::json!({ "Sort Method": "external merge" }));
        annotate_plan_warnings(&mut node);
        assert!(node.warnings.iter().any(|w| w.contains("spilled to disk")));
    }

    #[test]
    fn annotate_plan_warnings_flags_row_estimate_mismatch() {
        let mut node = leaf_node("Index Scan", Some("orders"), 10.0, serde_json::json!({}));
        node.actual_rows = Some(500.0);
        annotate_plan_warnings(&mut node);
        assert!(node.warnings.iter().any(|w| w.contains("off by")));
    }

    #[test]
    fn annotate_plan_warnings_flags_nested_loop_over_large_inner() {
        let mut inner = leaf_node("Seq Scan", Some("line_items"), 200_000.0, serde_json::json!({}));
        annotate_plan_warnings(&mut inner);
        let mut outer = leaf_node("Nested Loop", None, 200_000.0, serde_json::json!({}));
        outer.children = vec![inner];
        annotate_plan_warnings(&mut outer);
        assert!(outer.warnings.iter().any(|w| w.contains("nested loop")));
    }

    #[test]
    fn extract_where_columns_reads_simple_equality() {
        assert_eq!(extract_where_columns("SELECT * FROM orders WHERE customer_id = 5"), vec!["customer_id".to_string()]);
    }

    #[test]
    fn extract_where_columns_reads_and_or_between_in_like() {
        let cols = extract_where_columns(
            "SELECT * FROM orders WHERE status = 'open' AND amount BETWEEN 1 AND 100 OR customer_id IN (1,2) OR name LIKE 'a%'",
        );
        for expected in ["status", "amount", "customer_id", "name"] {
            assert!(cols.contains(&expected.to_string()), "missing {expected} in {cols:?}");
        }
    }

    #[test]
    fn extract_where_columns_is_empty_without_a_where_clause() {
        assert!(extract_where_columns("SELECT * FROM orders").is_empty());
    }

    #[test]
    fn extract_where_columns_is_empty_for_unparseable_sql() {
        assert!(extract_where_columns("not sql").is_empty());
    }

    #[test]
    fn extract_order_by_columns_reads_sort_keys() {
        assert_eq!(extract_order_by_columns("SELECT * FROM orders ORDER BY created_at DESC"), vec!["created_at".to_string()]);
    }

    #[test]
    fn extract_order_by_columns_is_empty_without_order_by() {
        assert!(extract_order_by_columns("SELECT * FROM orders WHERE id = 1").is_empty());
    }

    #[test]
    fn recommend_indexes_suggests_ddl_for_unindexed_filter_column() {
        let node = leaf_node("Seq Scan", Some("orders"), 12_000.0, serde_json::json!({}));
        let recs = recommend_indexes(&node, &["customer_id".to_string()], &[], &[]);
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].severity, "high");
        assert_eq!(recs[0].ddl, "CREATE INDEX ix_orders_customer_id ON orders(customer_id);");
    }

    #[test]
    fn recommend_indexes_skips_already_indexed_column() {
        let node = leaf_node("Seq Scan", Some("orders"), 12_000.0, serde_json::json!({}));
        let recs = recommend_indexes(&node, &["customer_id".to_string()], &[], &["customer_id".to_string()]);
        assert!(recs.is_empty());
    }

    #[test]
    fn recommend_indexes_scales_severity_by_row_count() {
        let small = leaf_node("Seq Scan", Some("t"), 50.0, serde_json::json!({}));
        let medium = leaf_node("Seq Scan", Some("t"), 5_000.0, serde_json::json!({}));
        assert_eq!(recommend_indexes(&small, &["a".to_string()], &[], &[])[0].severity, "low");
        assert_eq!(recommend_indexes(&medium, &["a".to_string()], &[], &[])[0].severity, "medium");
    }

    #[test]
    fn recommend_indexes_works_for_a_generic_scan_node_type_too() {
        // SQLite's node_type is just "SCAN"/"SEARCH" (from EXPLAIN QUERY
        // PLAN's detail text), not "Seq Scan" — the advisor must not be
        // hardcoded to Postgres's naming.
        let node = leaf_node("Scan", Some("orders"), 500.0, serde_json::json!({}));
        let recs = recommend_indexes(&node, &["customer_id".to_string()], &[], &[]);
        assert_eq!(recs.len(), 1);
    }

    #[test]
    fn recommend_indexes_suggests_for_sort_without_supporting_index() {
        let node = leaf_node("Sort", Some("orders"), 100.0, serde_json::json!({}));
        let recs = recommend_indexes(&node, &[], &["created_at".to_string()], &[]);
        assert_eq!(recs.len(), 1);
        assert!(recs[0].ddl.contains("created_at"));
    }

    #[test]
    fn recommend_indexes_recurses_into_children() {
        let child = leaf_node("Seq Scan", Some("orders"), 20_000.0, serde_json::json!({}));
        let mut root = leaf_node("Nested Loop", None, 20_000.0, serde_json::json!({}));
        root.children = vec![child];
        let recs = recommend_indexes(&root, &["status".to_string()], &[], &[]);
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].table, "orders");
    }

    #[test]
    fn merge_stored_connection_keeps_password_when_not_resupplied() {
        let conn = DbConn {
            id: "c1".to_string(),
            engine: "postgres".to_string(),
            label: "prod".to_string(),
            host: Some("localhost".to_string()),
            port: Some(5432),
            database: Some("app".to_string()),
            user: Some("app".to_string()),
            ssl: false,
            file: None,
        };
        let existing = vec![StoredDbConn { conn: conn.clone(), password: Some("secret".to_string()) }];
        let mut renamed = conn.clone();
        renamed.label = "prod-replica".to_string();
        let merged = merge_stored_connection(existing, renamed, None);
        assert_eq!(merged[0].conn.label, "prod-replica");
        assert_eq!(merged[0].password.as_deref(), Some("secret"));
    }
}
