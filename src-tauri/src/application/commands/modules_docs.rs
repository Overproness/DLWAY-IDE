//! Tauri commands for documentation modules (Knowledge Base, API Docs, and
//! future Track-B modules: Code Docs, Runbooks, Onboarding, Docs Hub).

use crate::domain::indexing::ripgrep_search::SearchResult;
use crate::domain::modules::api_docs::{self, OpenApiModel, SpecCandidate, TryRequest, TryResponse};
use crate::domain::modules::code_docs::{self, DocCoverage, RunnerStatus, ScaffoldFile};
use crate::domain::modules::docs_hub::{self, DocsHubReport};
use crate::domain::modules::knowledge_base::{self, KbGraph, KbIndex};
use crate::domain::modules::onboarding::{self, OnboardingModel};
use crate::domain::modules::runbooks::{self, DrillState, RunbookMeta};
use std::path::Path;

#[tauri::command]
pub fn kb_init(root: String) -> Result<KbIndex, String> {
    knowledge_base::init(Path::new(&root))
}

#[tauri::command]
pub fn kb_index(root: String) -> Result<KbIndex, String> {
    let cfg = knowledge_base::read_config(Path::new(&root));
    knowledge_base::build_index(Path::new(&root), &cfg)
}

#[tauri::command]
pub fn kb_read_page(root: String, path: String) -> Result<serde_json::Value, String> {
    let (markdown, mtime) = knowledge_base::read_page(Path::new(&root), &path)?;
    Ok(serde_json::json!({ "path": path, "markdown": markdown, "mtime": mtime }))
}

#[tauri::command]
pub fn kb_write_page(root: String, path: String, markdown: String) -> Result<serde_json::Value, String> {
    let mtime = knowledge_base::write_page(Path::new(&root), &path, &markdown)?;
    Ok(serde_json::json!({ "mtime": mtime }))
}

#[tauri::command]
pub fn kb_create_page(root: String, dir: String, title: String, body: String) -> Result<serde_json::Value, String> {
    let path = knowledge_base::create_page(Path::new(&root), &dir, &title, &body)?;
    Ok(serde_json::json!({ "path": path }))
}

#[tauri::command]
pub fn kb_delete_page(root: String, path: String) -> Result<(), String> {
    knowledge_base::delete_page(Path::new(&root), &path)
}

#[tauri::command]
pub fn kb_rename_page(root: String, from: String, to_title: String, update_links: bool) -> Result<serde_json::Value, String> {
    let (path, rewritten) = knowledge_base::rename_page(Path::new(&root), &from, &to_title, update_links)?;
    Ok(serde_json::json!({ "path": path, "rewritten": rewritten }))
}

#[tauri::command]
pub fn kb_search(root: String, query: String) -> Result<Vec<SearchResult>, String> {
    knowledge_base::search(Path::new(&root), &query)
}

#[tauri::command]
pub fn kb_graph(root: String) -> Result<KbGraph, String> {
    knowledge_base::graph(Path::new(&root))
}

#[tauri::command]
pub fn apidocs_detect(root: String) -> Vec<SpecCandidate> {
    api_docs::detect(Path::new(&root))
}

#[tauri::command]
pub fn apidocs_parse(root: String, path: String) -> Result<OpenApiModel, String> {
    api_docs::parse_file(Path::new(&root), &path)
}

#[tauri::command]
pub fn apidocs_parse_text(text: String) -> Result<OpenApiModel, String> {
    api_docs::parse_text(&text)
}

#[tauri::command]
pub fn apidocs_read_text(root: String, path: String) -> Result<String, String> {
    api_docs::read_text(Path::new(&root), &path)
}

#[tauri::command]
pub fn apidocs_save(root: String, path: String, text: String) -> Result<serde_json::Value, String> {
    let mtime = api_docs::save_text(Path::new(&root), &path, &text)?;
    Ok(serde_json::json!({ "mtime": mtime }))
}

#[tauri::command]
pub async fn apidocs_try_request(req: TryRequest) -> Result<TryResponse, String> {
    api_docs::try_request(req).await
}

#[tauri::command]
pub fn apidocs_write_export(path: String, html: String) -> Result<(), String> {
    api_docs::write_export(&path, &html)
}

#[tauri::command]
pub fn codedocs_detect(root: String) -> Vec<RunnerStatus> {
    code_docs::detect(Path::new(&root))
}

#[tauri::command]
pub fn codedocs_scaffold(root: String, runner: String) -> Result<Vec<ScaffoldFile>, String> {
    code_docs::scaffold(Path::new(&root), &runner)
}

#[tauri::command]
pub fn codedocs_write_scaffold(root: String, files: Vec<ScaffoldFile>) -> Result<serde_json::Value, String> {
    let written = code_docs::write_scaffold(Path::new(&root), &files)?;
    Ok(serde_json::json!({ "written": written }))
}

#[tauri::command]
pub fn codedocs_count_pages(dir: String) -> serde_json::Value {
    serde_json::json!({ "pages": code_docs::count_pages(Path::new(&dir)) })
}

#[tauri::command]
pub fn codedocs_coverage(root: String) -> Vec<DocCoverage> {
    code_docs::coverage(Path::new(&root))
}

#[tauri::command]
pub fn runbooks_list(root: String) -> Result<Vec<RunbookMeta>, String> {
    runbooks::list(Path::new(&root))
}

#[tauri::command]
pub fn runbooks_read(root: String, path: String) -> Result<serde_json::Value, String> {
    let (markdown, mtime) = runbooks::read(Path::new(&root), &path)?;
    Ok(serde_json::json!({ "markdown": markdown, "mtime": mtime }))
}

#[tauri::command]
pub fn runbooks_write(root: String, path: String, markdown: String) -> Result<serde_json::Value, String> {
    let mtime = runbooks::write(Path::new(&root), &path, &markdown)?;
    Ok(serde_json::json!({ "mtime": mtime }))
}

#[tauri::command]
pub fn runbooks_create(root: String, title: String, body: String) -> Result<serde_json::Value, String> {
    let path = runbooks::create(Path::new(&root), &title, &body)?;
    Ok(serde_json::json!({ "path": path }))
}

#[tauri::command]
pub fn runbooks_drill_get(root: String) -> Result<Option<DrillState>, String> {
    runbooks::drill_get(Path::new(&root))
}

#[tauri::command]
pub fn runbooks_drill_save(root: String, state: Option<DrillState>) -> Result<(), String> {
    runbooks::drill_save(Path::new(&root), state.as_ref())
}

#[tauri::command]
pub fn runbooks_parse_steps(markdown: String) -> Vec<runbooks::DrillStep> {
    runbooks::parse_steps(&markdown)
}

#[tauri::command]
pub fn onboarding_analyze(root: String) -> OnboardingModel {
    onboarding::analyze(Path::new(&root))
}

#[tauri::command]
pub fn onboarding_model_get(root: String) -> Result<Option<OnboardingModel>, String> {
    onboarding::model_get(Path::new(&root))
}

#[tauri::command]
pub fn onboarding_model_save(root: String, model: OnboardingModel) -> Result<(), String> {
    onboarding::model_save(Path::new(&root), &model)
}

#[tauri::command]
pub fn onboarding_write(root: String, files: Vec<(String, String)>) -> Result<serde_json::Value, String> {
    let written = onboarding::write_files(Path::new(&root), &files)?;
    Ok(serde_json::json!({ "written": written }))
}

#[tauri::command]
pub fn onboarding_read_existing(root: String) -> Result<Option<String>, String> {
    onboarding::read_existing(Path::new(&root))
}

#[tauri::command]
pub fn docshub_report(root: String) -> DocsHubReport {
    docs_hub::report(Path::new(&root))
}
