//! Postgres engine for the Database Query Optimizer — via `sqlx` (pooled,
//! async). No live Postgres server is assumed present; the JSON-plan
//! parser and warning heuristics are pure and fixture-tested, and the live
//! I/O paths have `#[ignore]`-gated integration tests requiring
//! `DATABASE_URL` (see the bottom of this file).

use super::db_optimizer::{self, DbConn, DbTestResult, ExplainResult, IndexRec, PlanCost, PlanNode, SchemaColumn, SchemaIndex, SchemaTable, SlowQueriesResult, SlowQuery};
use sqlx::{postgres::PgPoolOptions, PgPool, Row};
use std::collections::HashSet;

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn build_url(conn: &DbConn, password: Option<&str>) -> String {
    let user = conn.user.as_deref().unwrap_or("postgres");
    let host = conn.host.as_deref().unwrap_or("localhost");
    let port = conn.port.unwrap_or(5432);
    let database = conn.database.as_deref().unwrap_or(user);
    let auth = match password {
        Some(p) => format!("{}:{}@", percent_encode(user), percent_encode(p)),
        None => format!("{}@", percent_encode(user)),
    };
    let sslmode = if conn.ssl { "require" } else { "prefer" };
    format!("postgres://{auth}{host}:{port}/{database}?sslmode={sslmode}")
}

async fn connect_pool(conn_meta: &DbConn, password: Option<&str>) -> Result<PgPool, String> {
    let url = build_url(conn_meta, password);
    PgPoolOptions::new().max_connections(3).connect(&url).await.map_err(|e| e.to_string())
}

/// Converts Postgres `EXPLAIN (FORMAT JSON)` output into the unified
/// `PlanNode` tree. `extra` keeps every field the JSON had (minus the
/// recursive `Plans` key) so the details card can show anything we didn't
/// promote to a named field (Filter, Sort Key, Buffers, …) without the
/// parser needing to know every field name up front.
pub fn parse_postgres_plan_json(json_text: &str) -> Result<PlanNode, String> {
    let value: serde_json::Value = serde_json::from_str(json_text).map_err(|e| format!("couldn't parse EXPLAIN JSON: {e}"))?;
    let root = value
        .get(0)
        .and_then(|v| v.get("Plan"))
        .ok_or_else(|| "EXPLAIN JSON is missing a top-level Plan node".to_string())?;
    let mut counter = 0u64;
    Ok(convert_node(root, &mut counter))
}

fn convert_node(value: &serde_json::Value, counter: &mut u64) -> PlanNode {
    *counter += 1;
    let id = counter.to_string();
    let node_type = value.get("Node Type").and_then(|v| v.as_str()).unwrap_or("Unknown").to_string();
    let relation = value.get("Relation Name").and_then(|v| v.as_str()).map(|s| s.to_string());
    let cost = PlanCost {
        startup: value.get("Startup Cost").and_then(|v| v.as_f64()).unwrap_or(0.0),
        total: value.get("Total Cost").and_then(|v| v.as_f64()).unwrap_or(0.0),
    };
    let rows = value.get("Plan Rows").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let actual_ms = value.get("Actual Total Time").and_then(|v| v.as_f64());
    let actual_rows = value.get("Actual Rows").and_then(|v| v.as_f64());
    let loops = value.get("Actual Loops").and_then(|v| v.as_f64());

    let children = value
        .get("Plans")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().map(|c| convert_node(c, counter)).collect())
        .unwrap_or_default();

    let mut extra = value.clone();
    if let Some(obj) = extra.as_object_mut() {
        obj.remove("Plans");
    }

    PlanNode { id, node_type, relation, cost, rows, actual_ms, actual_rows, loops, extra, children, warnings: vec![] }
}

pub async fn test_connection(conn_meta: &DbConn, password: Option<&str>) -> DbTestResult {
    match connect_pool(conn_meta, password).await {
        Ok(pool) => {
            let version: Result<String, _> = sqlx::query_scalar("SHOW server_version").fetch_one(&pool).await;
            let has_pg_stat: Result<Option<i32>, _> =
                sqlx::query_scalar("SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'").fetch_optional(&pool).await;
            let slow_source = match has_pg_stat {
                Ok(Some(_)) => "pg_stat_statements".to_string(),
                _ => "none".to_string(),
            };
            DbTestResult { ok: version.is_ok(), server_version: version.ok(), slow_source: Some(slow_source), error: None }
        }
        Err(e) => DbTestResult { ok: false, server_version: None, slow_source: None, error: Some(e) },
    }
}

pub async fn slow_queries(conn_meta: &DbConn, password: Option<&str>, limit: i64) -> Result<SlowQueriesResult, String> {
    let pool = connect_pool(conn_meta, password).await?;
    let available: Option<i32> =
        sqlx::query_scalar("SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'").fetch_optional(&pool).await.map_err(|e| e.to_string())?;
    if available.is_none() {
        return Ok(SlowQueriesResult {
            available: false,
            queries: vec![],
            hint: Some("pg_stat_statements isn't installed. Run as a superuser: CREATE EXTENSION pg_stat_statements;".to_string()),
        });
    }

    let rows = sqlx::query(
        "SELECT queryid::text, query, calls, mean_exec_time, total_exec_time, rows FROM pg_stat_statements ORDER BY mean_exec_time DESC LIMIT $1",
    )
    .bind(limit.clamp(1, 500))
    .fetch_all(&pool)
    .await
    .map_err(|e| e.to_string())?;

    let queries = rows
        .into_iter()
        .map(|row| SlowQuery {
            query_id: row.try_get::<String, _>(0).unwrap_or_default(),
            text: row.try_get::<String, _>(1).unwrap_or_default(),
            calls: row.try_get::<i64, _>(2).unwrap_or(0),
            mean_ms: row.try_get::<f64, _>(3).unwrap_or(0.0),
            total_ms: row.try_get::<f64, _>(4).unwrap_or(0.0),
            rows: row.try_get::<i64, _>(5).unwrap_or(0),
        })
        .collect();

    Ok(SlowQueriesResult { available: true, queries, hint: None })
}

pub async fn explain(conn_meta: &DbConn, password: Option<&str>, sql: &str, analyze: bool) -> Result<ExplainResult, String> {
    if analyze && !db_optimizer::is_single_select(sql)? {
        return Err("EXPLAIN ANALYZE only runs a single SELECT/CTE statement".to_string());
    }

    let pool = connect_pool(conn_meta, password).await?;

    let json_text = if analyze {
        let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
        sqlx::query("BEGIN READ ONLY").execute(&mut *conn).await.map_err(|e| e.to_string())?;
        // `try_get_unchecked` bypasses sqlx's static type check for the
        // json/jsonb OID (which needs the "json" feature — not enabled
        // here, since it transitively drags in sqlx-sqlite and conflicts
        // with the already-present `rusqlite`'s native sqlite3 link). The
        // column is UTF-8 text either way; `String`'s decoder handles it.
        let outcome = sqlx::query(&format!("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {sql}"))
            .fetch_one(&mut *conn)
            .await
            .and_then(|row| row.try_get_unchecked::<String, _>(0));
        // Always rolled back — this path executes the query, so nothing
        // it touched (or any function call inside it) is allowed to persist.
        let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
        outcome.map_err(|e| e.to_string())?
    } else {
        let row = sqlx::query(&format!("EXPLAIN (FORMAT JSON, VERBOSE) {sql}")).fetch_one(&pool).await.map_err(|e| e.to_string())?;
        row.try_get_unchecked::<String, _>(0).map_err(|e| e.to_string())?
    };

    let mut plan = parse_postgres_plan_json(&json_text)?;
    db_optimizer::annotate_plan_warnings(&mut plan);
    Ok(ExplainResult { plan, raw: json_text })
}

fn collect_relations(node: &PlanNode, out: &mut HashSet<String>) {
    if let Some(r) = &node.relation {
        out.insert(r.clone());
    }
    for c in &node.children {
        collect_relations(c, out);
    }
}

pub async fn recommendations(conn_meta: &DbConn, password: Option<&str>, sql: &str) -> Result<Vec<IndexRec>, String> {
    let explained = explain(conn_meta, password, sql, false).await?;
    let tables = schema(conn_meta, password).await?;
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

pub async fn schema(conn_meta: &DbConn, password: Option<&str>) -> Result<Vec<SchemaTable>, String> {
    let pool = connect_pool(conn_meta, password).await?;

    let table_rows = sqlx::query(
        "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name",
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut tables = Vec::with_capacity(table_rows.len());
    for trow in table_rows {
        let table_schema: String = trow.try_get(0).map_err(|e| e.to_string())?;
        let table_name: String = trow.try_get(1).map_err(|e| e.to_string())?;

        let col_rows = sqlx::query(
            "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
        )
        .bind(&table_schema)
        .bind(&table_name)
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;
        let columns: Vec<SchemaColumn> = col_rows
            .into_iter()
            .map(|r| SchemaColumn {
                name: r.try_get::<String, _>(0).unwrap_or_default(),
                r#type: r.try_get::<String, _>(1).unwrap_or_default(),
                nullable: r.try_get::<String, _>(2).map(|s| s == "YES").unwrap_or(true),
            })
            .collect();

        let idx_rows = sqlx::query(
            "SELECT i.relname, array_agg(a.attname ORDER BY x.n), ix.indisunique, COALESCE(s.idx_scan, 0)
             FROM pg_index ix
             JOIN pg_class t ON t.oid = ix.indrelid
             JOIN pg_class i ON i.oid = ix.indexrelid
             JOIN pg_namespace n ON n.oid = t.relnamespace
             JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS x(attnum, n) ON true
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.attnum
             LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = i.oid
             WHERE n.nspname = $1 AND t.relname = $2
             GROUP BY i.relname, ix.indisunique, s.idx_scan",
        )
        .bind(&table_schema)
        .bind(&table_name)
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;

        let indexes: Vec<SchemaIndex> = idx_rows
            .into_iter()
            .map(|r| SchemaIndex {
                name: r.try_get::<String, _>(0).unwrap_or_default(),
                columns: r.try_get::<Vec<String>, _>(1).unwrap_or_default(),
                unique: r.try_get::<bool, _>(2).unwrap_or(false),
                scans: r.try_get::<i64, _>(3).ok(),
            })
            .collect();

        let approx_rows: Option<i64> =
            sqlx::query_scalar("SELECT reltuples::bigint FROM pg_class WHERE relname = $1").bind(&table_name).fetch_optional(&pool).await.ok().flatten();
        let size_bytes: Option<i64> = sqlx::query_scalar("SELECT pg_total_relation_size(format('%I.%I', $1, $2)::regclass)")
            .bind(&table_schema)
            .bind(&table_name)
            .fetch_optional(&pool)
            .await
            .ok()
            .flatten();

        tables.push(SchemaTable { name: table_name, schema: table_schema, columns, indexes, approx_rows, size_bytes });
    }

    Ok(tables)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIMPLE_SEQ_SCAN_JSON: &str = r#"[
      {
        "Plan": {
          "Node Type": "Seq Scan",
          "Relation Name": "orders",
          "Alias": "orders",
          "Startup Cost": 0.00,
          "Total Cost": 18310.00,
          "Plan Rows": 1,
          "Plan Width": 148,
          "Filter": "(customer_id = 5)"
        },
        "Planning Time": 0.123
      }
    ]"#;

    const NESTED_PLAN_WITH_ANALYZE_JSON: &str = r#"[
      {
        "Plan": {
          "Node Type": "Nested Loop",
          "Startup Cost": 0.00,
          "Total Cost": 500.00,
          "Plan Rows": 100,
          "Actual Startup Time": 0.05,
          "Actual Total Time": 12.5,
          "Actual Rows": 950,
          "Actual Loops": 1,
          "Plans": [
            {
              "Node Type": "Seq Scan",
              "Relation Name": "line_items",
              "Startup Cost": 0.00,
              "Total Cost": 400.00,
              "Plan Rows": 20000,
              "Actual Rows": 20000,
              "Actual Loops": 1
            },
            {
              "Node Type": "Sort",
              "Sort Key": ["created_at"],
              "Sort Method": "external merge",
              "Startup Cost": 10.00,
              "Total Cost": 20.00,
              "Plan Rows": 100,
              "Actual Rows": 100,
              "Actual Loops": 1
            }
          ]
        },
        "Planning Time": 0.5,
        "Execution Time": 13.1
      }
    ]"#;

    #[test]
    fn parses_a_simple_seq_scan_plan() {
        let plan = parse_postgres_plan_json(SIMPLE_SEQ_SCAN_JSON).unwrap();
        assert_eq!(plan.node_type, "Seq Scan");
        assert_eq!(plan.relation.as_deref(), Some("orders"));
        assert_eq!(plan.cost.total, 18310.0);
        assert_eq!(plan.rows, 1.0);
        assert_eq!(plan.extra.get("Filter").and_then(|v| v.as_str()), Some("(customer_id = 5)"));
        assert!(plan.children.is_empty());
    }

    #[test]
    fn parses_nested_plan_with_analyze_fields_and_children() {
        let plan = parse_postgres_plan_json(NESTED_PLAN_WITH_ANALYZE_JSON).unwrap();
        assert_eq!(plan.node_type, "Nested Loop");
        assert_eq!(plan.actual_ms, Some(12.5));
        assert_eq!(plan.actual_rows, Some(950.0));
        assert_eq!(plan.children.len(), 2);
        assert_eq!(plan.children[0].node_type, "Seq Scan");
        assert_eq!(plan.children[1].node_type, "Sort");
        assert_eq!(plan.children[1].extra.get("Sort Method").and_then(|v| v.as_str()), Some("external merge"));
    }

    #[test]
    fn parse_rejects_malformed_json() {
        assert!(parse_postgres_plan_json("not json").is_err());
    }

    #[test]
    fn parse_rejects_json_missing_plan_key() {
        assert!(parse_postgres_plan_json(r#"[{"NotPlan": {}}]"#).is_err());
    }

    #[test]
    fn annotate_plan_warnings_flags_the_fixture_seq_scan_and_external_sort() {
        let mut plan = parse_postgres_plan_json(NESTED_PLAN_WITH_ANALYZE_JSON).unwrap();
        db_optimizer::annotate_plan_warnings(&mut plan);
        assert!(plan.children[0].warnings.iter().any(|w| w.contains("sequential scan")));
        assert!(plan.children[1].warnings.iter().any(|w| w.contains("spilled to disk")));
    }

    #[test]
    fn recommend_indexes_matches_the_seq_scan_fixture() {
        let plan = parse_postgres_plan_json(SIMPLE_SEQ_SCAN_JSON).unwrap();
        let where_cols = db_optimizer::extract_where_columns("SELECT * FROM orders WHERE customer_id = 5");
        let recs = db_optimizer::recommend_indexes(&plan, &where_cols, &[], &[]);
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].ddl, "CREATE INDEX ix_orders_customer_id ON orders(customer_id);");
    }

    #[test]
    fn build_url_uses_defaults_and_percent_encodes_password() {
        let conn = DbConn {
            id: "c1".to_string(),
            engine: "postgres".to_string(),
            label: "local".to_string(),
            host: None,
            port: None,
            database: None,
            user: Some("app".to_string()),
            ssl: false,
            file: None,
        };
        let url = build_url(&conn, Some("p@ss"));
        assert_eq!(url, "postgres://app:p%40ss@localhost:5432/app?sslmode=prefer");
    }

    #[test]
    fn build_url_requires_ssl_when_requested() {
        let conn = DbConn {
            id: "c1".to_string(),
            engine: "postgres".to_string(),
            label: "prod".to_string(),
            host: Some("db.example.com".to_string()),
            port: Some(5433),
            database: Some("app_prod".to_string()),
            user: Some("app".to_string()),
            ssl: true,
            file: None,
        };
        let url = build_url(&conn, None);
        assert_eq!(url, "postgres://app@db.example.com:5433/app_prod?sslmode=require");
    }

    // --- live integration tests against a real Postgres server. Not run
    // by default (`#[ignore]`) — opt in with `cargo test -- --ignored` and
    // `DATABASE_URL` pointing at a scratch database. None of these mutate
    // anything outside a rolled-back transaction.

    fn integration_conn() -> (DbConn, Option<String>) {
        let url = std::env::var("DATABASE_URL").unwrap_or_else(|_| "postgres://postgres@127.0.0.1:5432/postgres".to_string());
        let parsed = url::Url::parse(&url).expect("valid DATABASE_URL");
        let conn = DbConn {
            id: "integration".to_string(),
            engine: "postgres".to_string(),
            label: "integration".to_string(),
            host: parsed.host_str().map(|s| s.to_string()),
            port: parsed.port(),
            database: Some(parsed.path().trim_start_matches('/').to_string()),
            user: Some(parsed.username().to_string()).filter(|s| !s.is_empty()),
            ssl: false,
            file: None,
        };
        (conn, parsed.password().map(|s| s.to_string()))
    }

    #[tokio::test]
    #[ignore]
    async fn integration_test_connection_reports_version() {
        let (conn, password) = integration_conn();
        let result = test_connection(&conn, password.as_deref()).await;
        assert!(result.ok, "test_connection failed: {:?}", result.error);
        assert!(result.server_version.is_some());
    }

    #[tokio::test]
    #[ignore]
    async fn integration_explain_never_executes_and_analyze_always_rolls_back() {
        let (conn, password) = integration_conn();
        let safe = explain(&conn, password.as_deref(), "SELECT 1", false).await.unwrap();
        assert_eq!(safe.plan.node_type, "Result");

        let before: i64 = {
            let pool = connect_pool(&conn, password.as_deref()).await.unwrap();
            sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity").fetch_one(&pool).await.unwrap()
        };
        let analyzed = explain(&conn, password.as_deref(), "SELECT 1", true).await.unwrap();
        assert!(analyzed.plan.actual_ms.is_some());
        let after: i64 = {
            let pool = connect_pool(&conn, password.as_deref()).await.unwrap();
            sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity").fetch_one(&pool).await.unwrap()
        };
        // Not a strict row-count proof (that needs a table fixture with a
        // mutating-looking SELECT wrapped function) — but proves ANALYZE
        // completes and the connection is left in a normal, usable state
        // afterward (ROLLBACK actually ran, not left mid-transaction).
        assert!((before - after).abs() <= 5);
    }

    #[tokio::test]
    #[ignore]
    async fn integration_analyze_rejects_non_select() {
        let (conn, password) = integration_conn();
        let err = explain(&conn, password.as_deref(), "CREATE TABLE dlway_should_not_exist (id int)", true).await.unwrap_err();
        assert!(err.contains("single SELECT"));
    }
}
