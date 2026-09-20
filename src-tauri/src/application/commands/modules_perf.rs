//! Tauri commands for performance modules (Bundle Analyzer, Image Optimizer,
//! Caching Strategy Tester, Database Query Optimizer, CDN Configurator,
//! Lighthouse CI, and the Performance Hub).

use crate::domain::modules::bundle_analyzer::{self, BudgetRule, BundleAnalysis, BundleSnapshot, SourceCandidate};
#[cfg(feature = "module-caching-tester")]
use crate::domain::modules::caching_tester::{self, BenchResult, CacheConn, ScanPage, TestResult, ValueResult, Workload};
use crate::domain::modules::cdn_configurator::{self, CachePolicy, GeneratedFile, LiveCheckResult, ParsedExisting};
#[cfg(feature = "module-db-optimizer")]
use crate::domain::modules::db_optimizer::{self as dbopt, DbConn, DbTestResult, ExplainResult, IndexRec, SchemaTable, SlowQueriesResult};
#[cfg(feature = "module-imageopt")]
use crate::domain::modules::image_optimizer::{self, CompareResult, ConvertRequest, ImageEstimate, ImgOptState, ScanResult};
use crate::domain::modules::lighthouse::{self, CiFile, LhCapabilities, LhRun};
use crate::domain::modules::perf_hub::{self, PerfHubReport, RuntimeSummary};
use crate::EditorState;
use std::path::Path;
use tauri::State;

#[tauri::command]
pub fn bundle_detect(root: String) -> Vec<SourceCandidate> {
    bundle_analyzer::detect(Path::new(&root))
}

#[tauri::command]
pub fn bundle_parse_stats(root: String, path: String) -> Result<BundleAnalysis, String> {
    bundle_analyzer::parse_webpack_stats(Path::new(&root), &path)
}

#[tauri::command]
pub fn bundle_parse_visualizer(root: String, path: String) -> Result<BundleAnalysis, String> {
    bundle_analyzer::parse_visualizer(Path::new(&root), &path)
}

#[tauri::command]
pub fn bundle_scan_dist(root: String, dir: String) -> Result<BundleAnalysis, String> {
    bundle_analyzer::scan_dist(Path::new(&root), &dir)
}

#[tauri::command]
pub fn bundle_budgets_get(root: String) -> Result<Vec<BudgetRule>, String> {
    bundle_analyzer::budgets_get(Path::new(&root))
}

#[tauri::command]
pub fn bundle_budgets_save(root: String, rules: Vec<BudgetRule>) -> Result<(), String> {
    bundle_analyzer::budgets_save(Path::new(&root), &rules)
}

#[tauri::command]
pub fn bundle_build_snapshot(analysis: BundleAnalysis, label: Option<String>) -> BundleSnapshot {
    bundle_analyzer::build_snapshot(&analysis, label)
}

#[tauri::command]
pub fn bundle_snapshot_add(root: String, snapshot: BundleSnapshot) -> Result<(), String> {
    bundle_analyzer::snapshot_add(Path::new(&root), &snapshot)
}

#[tauri::command]
pub fn bundle_snapshots(root: String) -> Result<Vec<BundleSnapshot>, String> {
    bundle_analyzer::snapshots(Path::new(&root))
}

#[cfg(feature = "module-imageopt")]
#[tauri::command]
pub fn imgopt_scan(root: String) -> ScanResult {
    image_optimizer::scan(Path::new(&root))
}

#[cfg(feature = "module-imageopt")]
#[tauri::command]
pub fn imgopt_estimate(root: String, path: String, format: String, quality: u8, lossless: bool) -> Result<ImageEstimate, String> {
    image_optimizer::estimate(Path::new(&root), &path, &format, quality, lossless)
}

#[cfg(feature = "module-imageopt")]
#[tauri::command]
pub async fn imgopt_convert(app: tauri::AppHandle, root: String, request: ConvertRequest) -> Result<(), String> {
    tauri::async_runtime::spawn(image_optimizer::convert(app, std::path::PathBuf::from(root), request));
    Ok(())
}

#[cfg(feature = "module-imageopt")]
#[tauri::command]
pub fn imgopt_cancel() {
    image_optimizer::cancel_convert();
}

#[cfg(feature = "module-imageopt")]
#[tauri::command]
pub fn imgopt_compare(root: String, path: String, format: String, quality: u8, avif_speed: u8) -> Result<CompareResult, String> {
    image_optimizer::compare(Path::new(&root), &path, &format, quality, avif_speed)
}

#[cfg(feature = "module-imageopt")]
#[tauri::command]
pub fn imgopt_state_get(root: String) -> ImgOptState {
    image_optimizer::state_get(Path::new(&root))
}

#[cfg(feature = "module-imageopt")]
#[tauri::command]
pub fn imgopt_state_save(root: String, state: ImgOptState) -> Result<(), String> {
    image_optimizer::state_save(Path::new(&root), &state)
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub fn cache_conn_list() -> Vec<CacheConn> {
    caching_tester::conn_list()
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub fn cache_conn_save(conn: CacheConn, password: Option<String>) -> Result<CacheConn, String> {
    caching_tester::conn_save(conn, password)
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub fn cache_conn_delete(id: String) -> Result<(), String> {
    caching_tester::conn_delete(&id)
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_test(profile: CacheConn, password: Option<String>) -> TestResult {
    caching_tester::test_connection(&profile, password.as_deref()).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_connect(conn_id: String) -> Result<(), String> {
    caching_tester::connect(&conn_id).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_disconnect(conn_id: String) -> Result<(), String> {
    caching_tester::disconnect(&conn_id).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_sample_start(app: tauri::AppHandle, conn_id: String, interval_ms: u64) -> Result<(), String> {
    caching_tester::sample_start(app, conn_id, interval_ms).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_sample_stop(conn_id: String) -> Result<(), String> {
    caching_tester::sample_stop(&conn_id).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_scan(conn_id: String, pattern: String, cursor: u64, count: u32) -> Result<ScanPage, String> {
    caching_tester::scan(&conn_id, &pattern, cursor, count).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_get_value(conn_id: String, key: String) -> Result<ValueResult, String> {
    caching_tester::get_value(&conn_id, &key).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_del(conn_id: String, key: String) -> Result<(), String> {
    caching_tester::delete_key(&conn_id, &key).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_bench(app: tauri::AppHandle, conn_id: String, root: String, workload: Workload) -> Result<(), String> {
    caching_tester::bench(app, conn_id, root, workload).await
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub fn cache_bench_history(root: String) -> Result<Vec<BenchResult>, String> {
    caching_tester::bench_history_get(Path::new(&root))
}

#[cfg(feature = "module-caching-tester")]
#[tauri::command]
pub async fn cache_raw(conn_id: String, argv: Vec<String>) -> Result<String, String> {
    caching_tester::raw_command(&conn_id, argv).await
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub fn dbopt_conn_list() -> Vec<DbConn> {
    dbopt::conn_list()
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub fn dbopt_conn_save(conn: DbConn, password: Option<String>) -> Result<DbConn, String> {
    dbopt::conn_save(conn, password)
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub fn dbopt_conn_delete(id: String) -> Result<(), String> {
    dbopt::conn_delete(&id)
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub async fn dbopt_test(profile: DbConn, password: Option<String>) -> DbTestResult {
    dbopt::dispatch_test(&profile, password.as_deref()).await
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub async fn dbopt_slow_queries(conn_id: String, root: String, limit: i64) -> Result<SlowQueriesResult, String> {
    dbopt::dispatch_slow_queries(&conn_id, Path::new(&root), limit).await
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub async fn dbopt_explain(conn_id: String, sql: String, analyze: bool) -> Result<ExplainResult, String> {
    dbopt::dispatch_explain(&conn_id, &sql, analyze).await
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub async fn dbopt_recommendations(conn_id: String, sql: String) -> Result<Vec<IndexRec>, String> {
    dbopt::dispatch_recommendations(&conn_id, &sql).await
}

#[cfg(feature = "module-db-optimizer")]
#[tauri::command]
pub async fn dbopt_schema(conn_id: String) -> Result<Vec<SchemaTable>, String> {
    dbopt::dispatch_schema(&conn_id).await
}

#[tauri::command]
pub fn cdn_policy_get(root: String) -> CachePolicy {
    cdn_configurator::policy_get(Path::new(&root))
}

#[tauri::command]
pub fn cdn_policy_save(root: String, policy: CachePolicy) -> Result<(), String> {
    cdn_configurator::policy_save(Path::new(&root), &policy)
}

#[tauri::command]
pub fn cdn_write_files(root: String, files: Vec<GeneratedFile>) -> Result<Vec<String>, String> {
    cdn_configurator::write_files(Path::new(&root), &files)
}

#[tauri::command]
pub fn cdn_parse_existing(root: String, path: String) -> Result<ParsedExisting, String> {
    cdn_configurator::read_existing(Path::new(&root), &path)
}

#[tauri::command]
pub async fn cdn_live_check(url: String) -> Result<LiveCheckResult, String> {
    cdn_configurator::live_check(&url).await
}

#[tauri::command]
pub fn lhci_detect(root: String) -> LhCapabilities {
    lighthouse::detect_capabilities(Path::new(&root))
}

#[tauri::command]
pub fn lhci_parse_report(path: String, form_factor: String) -> Result<LhRun, String> {
    lighthouse::parse_report(Path::new(&path), &form_factor)
}

#[tauri::command]
pub fn lhci_runs(root: String) -> Result<Vec<LhRun>, String> {
    lighthouse::runs_get(Path::new(&root))
}

#[tauri::command]
pub fn lhci_run_save(root: String, run: LhRun) -> Result<(), String> {
    lighthouse::run_save(Path::new(&root), &run)
}

#[tauri::command]
pub fn lhci_write_ci(root: String, files: Vec<CiFile>) -> Result<Vec<String>, String> {
    lighthouse::write_ci(Path::new(&root), &files)
}

#[tauri::command]
pub async fn perfhub_report(root: String, state: State<'_, EditorState>) -> Result<PerfHubReport, String> {
    let runtime = state.services.perf_monitor.get_stats().await.map(|s| RuntimeSummary {
        cpu_pct: s.cpu_usage as f64,
        mem_used_gb: (s.total_ram_gb.saturating_sub(s.available_ram_gb)) as f64,
        mem_total_gb: s.total_ram_gb as f64,
        ide_rss_mb: s.memory_mb,
    });
    Ok(perf_hub::build_report(Path::new(&root), runtime))
}
