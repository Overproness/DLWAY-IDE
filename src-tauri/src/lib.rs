use std::fs;
use tauri::Manager;
use tracing_subscriber::{fmt, layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

mod state;
pub mod enterprise_governance;
pub use state::EditorState;
pub mod infrastructure;
// ── Overhaul shims (services/workspace/compat batch) — deleted in A1 cleanup.
pub use domain::services::account;
pub(crate) use domain::services::ai_auth;
pub(crate) use infrastructure::airi_bridge;
pub(crate) use domain::compat::antigravity_compat;
pub(crate) use domain::workspace::attachment_manager;
pub use domain::services::auth;
pub(crate) use infrastructure::claurst_bridge;
pub(crate) use domain::compat::cursor_compat;
pub use domain::services::enterprise_audit;
pub(crate) use infrastructure::ghost_runtime;
pub(crate) use infrastructure::hermes_gateway;
pub(crate) use domain::extensions::hermes_skills;
pub(crate) use domain::workspace::ide_shell;
pub use application::jobs;
pub(crate) use domain::workspace::kairos;
pub(crate) use infrastructure::opencode_bridge;
pub(crate) use domain::ai::ml_studio;
pub(crate) use domain::extensions::module_jobs;
pub(crate) use domain::extensions::module_registry;
pub(crate) use domain::modules::findings_store;
pub(crate) use domain::extensions::skill_audit;
pub(crate) use domain::extensions::skill_store;
pub use domain::workspace::specs_db;
pub(crate) use domain::workspace::stop_hooks;
pub use infrastructure::system_profile;
pub(crate) use domain::workspace::test_runner_service;
pub(crate) use domain::workspace::visual_lab;
pub(crate) use domain::workspace::workers;
pub(crate) use domain::compat::workspace_compat;
pub mod application;
// ── Overhaul shims (commands batch) — deleted in the A1 cleanup commit.
pub(crate) use application::commands::ai as ai_commands;
pub(crate) use application::commands::ai_agent as ai_agent_commands;
pub(crate) use application::commands::ai_patch as ai_patch_commands;
pub(crate) use application::commands::ai_project as ai_project_commands;
pub(crate) use application::commands::ane as ane_commands;
pub(crate) use application::commands::antigravity as antigravity_commands;
pub use application::commands::auth as auth_commands;
pub(crate) use application::commands::cursor as cursor_commands;
pub(crate) use application::commands::debug as debug_commands;
pub(crate) use application::commands::editor as editor_commands;
pub(crate) use application::commands::extensions as extensions_commands;
pub(crate) use application::commands::file as file_commands;
pub use application::commands::git as git_commands;
pub(crate) use application::commands::inference as inference_commands;
pub(crate) use application::commands::kortex as kortex_commands;
pub(crate) use application::commands::lsp as lsp_commands;
pub(crate) use application::commands::mcp as mcp_commands;
pub(crate) use application::commands::model as model_commands;
pub(crate) use application::commands::module as module_commands;
pub(crate) use application::commands::modules_compliance as modules_compliance_commands;
pub(crate) use application::commands::modules_docs as modules_docs_commands;
pub(crate) use application::commands::modules_ml as modules_ml_commands;
pub(crate) use application::commands::modules_perf as modules_perf_commands;
pub(crate) use application::commands::modules_shared as modules_shared_commands;
pub(crate) use application::commands::performance as performance_commands;
pub(crate) use application::commands::port as port_commands;
pub(crate) use application::commands::portable as portable_commands;
pub(crate) use application::commands::pytorch as pytorch_commands;
pub(crate) use application::commands::remote as remote_commands;
pub(crate) use application::commands::specs as specs_commands;
pub(crate) use application::commands::studio as studio_commands;
pub(crate) use application::commands::pyenv as pyenv_commands;
pub(crate) use application::commands::system as system_commands;
pub(crate) use application::commands::terminal as terminal_commands;
pub(crate) use application::commands::test as test_commands;
pub(crate) use application::commands::vector as vector_commands;
pub(crate) use application::commands::visual as visual_commands;
pub(crate) use application::commands::voice as voice_commands;
pub(crate) use application::commands::web as web_commands;
pub(crate) use application::commands::window as window_commands;
pub(crate) use application::commands::workspace as workspace_commands;
pub(crate) use application::commands::workspace_settings as workspace_settings_commands;
// ── Overhaul shims (infrastructure batch) — deleted in the A1 cleanup commit.
pub use infrastructure::browser_actuation;
pub use infrastructure::process_ext;
pub(crate) use infrastructure::browser;
pub(crate) use infrastructure::mcp_client;
pub(crate) use infrastructure::mcp_registry;
pub(crate) use infrastructure::mcp_resolver;
pub(crate) use infrastructure::mcp_server;
pub(crate) use infrastructure::performance;
pub(crate) use infrastructure::vfs_bridge;

pub mod domain;
// ── Overhaul shims: old flat-module paths re-exported from their new DDD homes.
// Deleted in the A1 cleanup commit. See docs/overhaul/CONVENTIONS.md §3.
pub(crate) use domain::vcs::git;
pub(crate) use domain::vcs::git_checkpoints;
pub(crate) use domain::vcs::patch_engine;
pub(crate) use domain::vcs::shadow_workspace;
pub use domain::memory::aim_store;
pub use domain::memory::context_quantizer;
pub use domain::memory::memory_offload;
pub use domain::memory::memory_optimizer;
pub(crate) use domain::memory::memory_layer;
pub(crate) use domain::memory::memory_store;
pub(crate) use domain::indexing::ann_index;
pub(crate) use domain::indexing::architecture_imports;
pub(crate) use domain::indexing::context_indexer;
pub(crate) use domain::indexing::embeddings;
pub(crate) use domain::indexing::knowledge_distiller;
pub(crate) use domain::indexing::ripgrep_search;
pub(crate) use domain::indexing::symbols;
pub(crate) use domain::indexing::vector_indexer;
pub(crate) use domain::editor::debug_adapter;
pub(crate) use domain::editor::lsp;
pub(crate) use domain::editor::lsp_bundle;
pub(crate) use domain::editor::lsp_catalog;
pub(crate) use domain::editor::lsp_manager;
pub(crate) use domain::editor::lsp_router;
pub(crate) use domain::editor::lsp_store;
pub(crate) use domain::extensions::activation;
pub(crate) use domain::extensions::context_key;
pub(crate) use domain::extensions::extension_host;
pub(crate) use domain::extensions::keybindings;
pub(crate) use domain::extensions::marketplace;
pub use domain::ai::engine as ai_engine;
pub use domain::tools as ai_tools;
pub use domain::ai::ane;
pub use domain::ai::ane_inference;
pub use domain::ai::model_manager;
pub use domain::ai::ollama_offload;
pub use domain::ai::optimized_inference;
pub use domain::ai::tool_aliases;
pub(crate) use domain::ai::agent_harness;
pub(crate) use domain::ai::ai_prompts;
pub(crate) use domain::ai::dlway_harness;
pub(crate) use domain::ai::dlway_vision;
pub(crate) use domain::ai::image_gen;
pub(crate) use domain::ai::rules_engine;
pub(crate) use domain::ai::streaming_tool_executor;
pub(crate) use domain::ai::task_planner;
pub(crate) use domain::ai::tool_invoker;
pub(crate) use domain::ai::vision;
pub(crate) use domain::ai::vision_bridge;
pub(crate) use domain::ai::vision_sidecar;
pub(crate) use domain::ai::workflow_engine;
pub mod kortex_gac;
pub mod kortex_kvcache;

// ═══ APEX Intelligence Framework ═══
mod architecture;

#[cfg(target_os = "windows")]
extern "system" {
    fn GetCurrentProcess() -> isize;
    fn SetProcessWorkingSetSize(
        hProcess: isize,
        dwMinimumWorkingSetSize: usize,
        dwMaximumWorkingSetSize: usize,
    ) -> i32;
}

/// Turns off WebView2's browser shortcuts for `window` (find bar, print, reload,
/// back/forward, zoom, DevTools); the page still receives every key. Text-editing
/// keys such as copy and paste are not affected.
#[cfg(windows)]
fn disable_browser_accelerator_keys(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows_core::Interface;

    let scheduled = window.with_webview(|webview| unsafe {
        let applied = webview
            .controller()
            .CoreWebView2()
            .and_then(|core| core.Settings())
            .and_then(|settings| settings.cast::<ICoreWebView2Settings3>())
            .and_then(|settings| settings.SetAreBrowserAcceleratorKeysEnabled(false));
        if let Err(error) = applied {
            tracing::warn!("could not turn off WebView2 browser shortcuts: {error}");
        }
    });
    if let Err(error) = scheduled {
        tracing::warn!("could not reach the WebView2 settings: {error}");
    }
}

pub fn run() {
    ide_shell::add_own_git_to_path();
    let filter = EnvFilter::from_default_env().add_directive(tracing::Level::INFO.into());

    // Logs also go to <DLWAY home>/logs (docs/native-port/15 item 6), and a panic is written there before the app ends.
    let daily = crate::domain::services::diagnostics::DailyLog::new(&crate::domain::studio::dlway_home());
    tracing_subscriber::registry()
        .with(filter)
        .with(fmt::layer())
        .with(fmt::layer().with_ansi(false).with_writer(daily))
        .init();
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        tracing::error!(target: "panic", "{info}");
        previous_hook(info);
    }));

    infrastructure::legacy_identifier::migrate();

    tauri::Builder::default()
        // Must be the first plugin: a second launch (a dlway:// link clicked while the app is open) is handed to the running app instead of starting another. With the plugin's
        // "deep-link" feature the link itself reaches the deep-link plugin's open-url handler below; a launch without one only brings the window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_fs::init())
        // "Help: Check for Updates". Where it looks and which signature it accepts: tauri.conf.json, plugins.updater.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            app.manage(EditorState::new(app.handle()));
            app.manage(std::sync::Arc::new(jobs::JobManager::new()));
            app.manage(domain::studio::StudioHost::new());
            app.manage(pyenv_commands::PyenvState::default());

            // "Open in Desktop" (M3, D-3): dlway://open?project=<id>[&run=<id>] from the web Studio. The link carries ids, never a path; the page resolves the id through the folder registry.
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                // An installed build registers the scheme through its bundle; a build run from a folder (a dev build, a portable copy) registers itself for this user.
                // A test instance (DLWAY_TEST_INSTANCE) must not take the scheme away from the installed or dev app.
                #[cfg(any(windows, target_os = "linux"))]
                if std::env::var_os("DLWAY_TEST_INSTANCE").is_none() {
                    if let Err(error) = app.deep_link().register_all() {
                        tracing::warn!("could not register the dlway:// scheme: {error}");
                    }
                }
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    for url in urls {
                        portable_commands::handle_link(app.handle(), url.as_str());
                    }
                }
                let link_handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        portable_commands::handle_link(&link_handle, url.as_str());
                    }
                });
            }
            let state = app.state::<EditorState>();
            let _app_handle = app.handle().clone();

            // Re-hide console if on windows and not debug
            #[cfg(all(windows, not(debug_assertions)))]
            {
                use windows::Win32::System::Console::FreeConsole;
                unsafe {
                    let _ = FreeConsole();
                }
            }

            // Ensure config dir exists
            if !state.config_dir.exists() {
                fs::create_dir_all(&state.config_dir).ok();
            }

            // Potato mode: <9GB RAM (or DLWAY_LITE=1) defers/disables non-essential boot work.
            let profile = system_profile::get();
            println!(
                "[profile] RAM {:.1}GB → {} mode ({})",
                profile.total_ram_gb,
                if profile.lite_mode { "LITE/potato" } else { "full" },
                profile.source
            );
            let lite = profile.lite_mode;

            // On first launch: download Git if the computer has none, and put ripgrep into %LOCALAPPDATA%\\DLWAY\\.
            // Lite: defer 90s so the disk/CPU spike never lands on boot.
            tauri::async_runtime::spawn(async move {
                if lite {
                    tokio::time::sleep(tokio::time::Duration::from_secs(90)).await;
                }
                match ide_shell::ensure_portable_git_installed().await {
                    Ok(true) => println!("[ide_shell] Git downloaded to DLWAY home."),
                    Ok(false) => {}
                    Err(e) => eprintln!("[ide_shell] Git download: {e}"),
                }
                match tauri::async_runtime::spawn_blocking(ide_shell::ensure_ripgrep_installed).await {
                    Ok(Ok(true)) => println!("[ide_shell] ripgrep installed to DLWAY home."),
                    Ok(Ok(false)) => {}
                    Ok(Err(e)) => eprintln!("[ide_shell] ripgrep install: {e}"),
                    Err(e) => eprintln!("[ide_shell] ensure_ripgrep task failed: {e}"),
                }
            });

            // ChatGPT bridge: lazy-init on first use — a hidden webview costs ~40–80MB RSS.

            // ANE warms on first inference / deferred offline stack — not at boot (saves RSS).

            // Start background OAuth listener. Lite: defer 30s off the boot path.
            let oauth_app_handle = _app_handle.clone();
            tauri::async_runtime::spawn(async move {
                if lite {
                    tokio::time::sleep(tokio::time::Duration::from_secs(30)).await;
                }
                if let Err(e) = auth_commands::start_oauth_listener(14285, oauth_app_handle).await {
                    eprintln!("Failed to start OAuth listener: {}", e);
                }
            });

            // Initial working set trim on Windows — drops paged-out memory immediately.
            #[cfg(target_os = "windows")]
            unsafe {
                let handle = GetCurrentProcess();
                let _ = SetProcessWorkingSetSize(handle, usize::MAX, usize::MAX);
            }

            // Periodic working set trim: reclaim unused pages every 5 minutes.
            // After heavy indexing or long agent loops, Rust may hold large amounts
            // of paged-out heap. This forces Windows to reclaim those pages.
            #[cfg(target_os = "windows")]
            tauri::async_runtime::spawn(async {
                loop {
                    tokio::time::sleep(tokio::time::Duration::from_secs(300)).await;
                    unsafe {
                        let handle = GetCurrentProcess();
                        let _ = SetProcessWorkingSetSize(handle, usize::MAX, usize::MAX);
                    }
                }
            });

            // Dev builds: native fullscreen (hides macOS Dock / uses full display).
            // Release builds keep the normal resizable window from tauri.conf.json.
            #[cfg(debug_assertions)]
            if std::env::var_os("DLWAY_TEST_INSTANCE").is_none() {
              if let Some(w) = app.get_webview_window("main") {
                if let Err(e) = w.set_fullscreen(true) {
                    eprintln!("[dev] set_fullscreen failed: {e}");
                }
              }
            }

            // Release builds: keys reach the IDE's own shortcuts instead of WebView2's
            // browser features (Ctrl+F find bar, Ctrl+P print, F5 reload, Alt+Left back).
            // Dev builds keep them so F12 / Ctrl+Shift+I still open DevTools.
            #[cfg(windows)]
            if !cfg!(debug_assertions) {
                if let Some(w) = app.get_webview_window("main") {
                    disable_browser_accelerator_keys(&w);
                }
            }

            // The paths of files dropped on the window or chosen in a file input (docs/native-port/03 step 2b).
            if let Some(w) = app.get_webview_window("main") {
                application::picked_paths::install(&w);
            }

            // Memory watchdog — soft trim ~90MB, hard trim ~150MB (lean idle target 54MB when panels closed).
            let perf_monitor = state.services.perf_monitor.clone();
            let engine_for_trim = state.ai.engine.clone();
            let mem_opt = state.memory.optimizer.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;
                    if let Some(stats) = perf_monitor.get_stats().await {
                        let mb = stats.memory_mb;
                        if mb > 150 {
                            println!("[Memory Watchdog] RSS={mb}MB — hard trim");
                            let _ = engine_for_trim.optimize_memory().await;
                            let _ = mem_opt.optimize().await;
                        } else if mb > 90 {
                            let _ = mem_opt.optimize().await;
                        }
                        #[cfg(target_os = "windows")]
                        if mb > 90 {
                            unsafe {
                                let handle = GetCurrentProcess();
                                let _ = SetProcessWorkingSetSize(handle, usize::MAX, usize::MAX);
                            }
                        }
                        #[cfg(target_os = "macos")]
                        if mb > 90 {
                            crate::performance_commands::macos_pressure_relief();
                        }
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // ═══ Managed Python and the Studio kernels ═══
            pyenv_commands::pyenv_cancel,
            pyenv_commands::pyenv_status,
            pyenv_commands::pyenv_gpu,
            pyenv_commands::pyenv_amd_gpu,
            pyenv_commands::pyenv_env_list,
            pyenv_commands::pyenv_env_current,
            pyenv_commands::pyenv_python_available,
            pyenv_commands::pyenv_python_install,
            pyenv_commands::pyenv_env_create,
            pyenv_commands::pyenv_env_select,
            pyenv_commands::pyenv_env_clear,
            pyenv_commands::pyenv_env_remove,
            pyenv_commands::pyenv_selection,
            pyenv_commands::pyenv_packages,
            pyenv_commands::pyenv_outdated,
            pyenv_commands::pyenv_install,
            pyenv_commands::pyenv_uninstall,
            pyenv_commands::pyenv_install_requirements,
            pyenv_commands::pyenv_install_torch,
            pyenv_commands::pyenv_package_info,
            pyenv_commands::pyenv_run,
            pyenv_commands::kernel_start,
            pyenv_commands::kernel_send,
            pyenv_commands::kernel_stop,
            pyenv_commands::jupyter_start,
            pyenv_commands::jupyter_stop,
            pyenv_commands::accel_get,
            pyenv_commands::accel_set,
            pyenv_commands::accel_status,
            // ═══ Workspace trust (docs/native-port/13 step 2) ═══
            crate::application::commands::trust::workspace_trust_status,
            crate::application::commands::trust::workspace_trust_list,
            crate::application::commands::trust::workspace_trust_request,
            crate::application::commands::trust::workspace_trust_revoke,
            // ═══ Viewers for files that are not text (docs/native-port/15 item 1) ═══
            crate::application::commands::viewer::file_probe,
            crate::application::commands::viewer::file_head,
            crate::application::commands::viewer::table_page,
            crate::application::commands::viewer::model_summary,
            // ═══ Logs, Report Issue, unsaved files (docs/native-port/15 item 6) ═══
            crate::application::commands::diagnostics::log_write,
            crate::application::commands::diagnostics::logs_tail,
            crate::application::commands::diagnostics::logs_folder,
            crate::application::commands::diagnostics::logs_open,
            crate::application::commands::diagnostics::backup_write,
            crate::application::commands::diagnostics::backup_remove,
            crate::application::commands::diagnostics::backup_list,
            crate::application::commands::diagnostics::backup_clear,
            // ═══ New Project (docs/native-port/15 item 7) ═══
            crate::application::commands::new_project::project_create,
            crate::application::commands::new_project::project_default_parent,
            // ═══ Studio: project files, secrets, network ═══
            studio_commands::fsx_allow,
            studio_commands::fsx_allow_file,
            studio_commands::fsx_hash,
            studio_commands::fsx_copy_hashed,
            studio_commands::fsx_stat,
            studio_commands::fsx_list,
            studio_commands::fsx_read,
            studio_commands::fsx_mkdir,
            studio_commands::fsx_remove,
            studio_commands::fsx_write_open,
            studio_commands::fsx_write,
            studio_commands::fsx_write_truncate,
            studio_commands::fsx_write_close,
            studio_commands::fsx_write_abort,
            studio_commands::fsx_disk_free,
            studio_commands::secret_backend,
            studio_commands::secret_set,
            studio_commands::secret_has,
            studio_commands::secret_delete,
            studio_commands::egress_fetch,
            studio_commands::egress_stream,
            studio_commands::egress_allow_host,
            studio_commands::egress_download,
            studio_commands::egress_cancel,
            studio_commands::engine_open,
            studio_commands::engine_query,
            studio_commands::engine_profile,
            studio_commands::engine_cancel,
            crate::application::commands::infer::infer_runtime,
            crate::application::commands::infer::infer_runtime_install,
            crate::application::commands::infer::infer_score,
            crate::application::commands::infer::infer_embed,
            crate::application::commands::infer::infer_embed_table,
            crate::application::commands::infer::classical_train_records,
            crate::application::commands::infer::serve_onnx_start,
            crate::application::commands::infer::serve_onnx_stop,
            crate::application::commands::infer::serve_onnx_list,
            crate::application::commands::pipelines::pipelines_clock_start,
            crate::application::commands::pipelines::pipelines_wake_at,
            crate::application::commands::pipelines::pipelines_watch,
            studio_commands::engine_close,
            studio_commands::engine_register,
            studio_commands::engine_copy_in,
            studio_commands::engine_convert_parquet,
            studio_commands::engine_drop,
            studio_commands::engine_read,
            studio_commands::records_open,
            studio_commands::records_index,
            studio_commands::records_read,
            studio_commands::records_apply,
            studio_commands::records_release,
            studio_commands::db_test,
            studio_commands::db_query,
            studio_commands::db_forget,
            // ═══ AI Auth & API Keys ═══
            ai_auth::get_api_keys,
            ai_auth::save_api_keys,
            ai_auth::save_api_key,
            ai_auth::set_api_keys,
            ai_auth::hunt_api_keys,
            ai_auth::save_ai_session,
            ai_auth::capture_ai_session,
            ai_auth::capture_ai_session_now,
            ai_auth::provider_login_capabilities,
            auth_commands::start_webui_login,
            auth_commands::list_webui_sessions,
            auth_commands::switch_webui_session,
            auth_commands::delete_webui_session,
            auth_commands::check_login_status,
            auth_commands::get_stored_token,
            auth_commands::send_webui_prompt,
            auth_commands::save_webui_response,
            auth_commands::webui_agent_run,
            auth_commands::toggle_webui_window_visibility,
            // ═══ Auth (Supabase) ═══
            auth::auth_sign_up,
            auth::auth_sign_in,
            auth::auth_session,
            auth::auth_sign_out,
            // ═══ Account / Subscription / ToS ═══
            // ═══ Enterprise (audit + org policy) ═══
            enterprise_audit::enterprise_get_policy,
            enterprise_audit::enterprise_set_policy,
            enterprise_audit::enterprise_audit_list,
            enterprise_audit::enterprise_audit_export,
            enterprise_audit::enterprise_audit_log,
            enterprise_audit::enterprise_seed_cyber_policy,
            enterprise_audit::enterprise_init_engagement,
            enterprise_audit::enterprise_export_sarif,
            // ═══ AI Commands ═══
            ai_commands::ai_chat,
            ai_commands::aim_inspect,
            ai_commands::ai_chat_fast,
            ai_commands::ai_chat_oneshot,
            ai_commands::ai_debug_code,
            ai_commands::ai_document_code,
            ai_commands::ai_execute_command,
            ai_commands::ai_explain_code,
            ai_commands::ai_generate_code,
            ai_commands::ai_get_context,
            ai_commands::ai_inline_complete,
            ai_commands::predict_next_edit,
            claurst_bridge::claurst_status,
            claurst_bridge::claurst_run,
            opencode_bridge::opencode_status,
            opencode_bridge::opencode_run,
            opencode_bridge::opencode_stop,
            ide_shell::ide_shell_status,
            ide_shell::ide_git_bash_path,
            ide_shell::ide_ensure_portable_git,
            ide_shell::ide_git_info,
            ide_shell::ide_ensure_ripgrep,
            hermes_skills::hermes_integration_status,
            hermes_skills::hermes_skills_list,
            hermes_skills::hermes_skills_get,
            hermes_skills::hermes_skills_search,
            skill_store::skill_store_status,
            skill_store::skill_store_list,
            skill_store::skill_store_install,
            skill_store::skill_store_uninstall,
            skill_store::skill_store_audit,
            skill_store::skill_store_refresh,
            ai_commands::ai_modify_file,
            ai_commands::ai_multi_cursor_edit,
            ai_commands::ai_pr_review,
            ai_commands::ai_refactor_code,
            ai_commands::set_ai_status,
            ai_commands::ai_tool_result,
            ai_commands::ai_tool_requests_drain,
            ai_commands::airi_broadcast,
            ai_commands::call_tool,
            ai_commands::grep_files,
            ai_commands::propose_file_change,
            ai_commands::preview_search_replace,
            ai_commands::set_ollama_url,
            ai_commands::list_workspace_rules,
            ai_commands::reindex_workspace,
            ai_commands::check_ollama_status,
            ai_commands::pull_ollama_model,
            ai_commands::unload_ollama_model,
            ai_commands::get_ollama_ps,
            ai_commands::diagnose_ollama,
            ai_commands::list_provider_models,
            ai_commands::search_ollama_library,
            ai_commands::ollama_native_get,
            ai_commands::ollama_native_post,
            ai_commands::set_ai_model,
            ai_commands::set_advisor_model,
            ai_commands::get_agent_messages,
            ai_commands::get_brain_telemetry,
            ai_commands::store_message,
            ai_commands::sync_agent_messages,
            ai_commands::list_chat_sessions,
            ai_commands::load_chat_session,
            ai_commands::archive_chat_session,
            ai_commands::create_new_session,
            ai_commands::agent_activity_drain,
            cursor_commands::cursor_scan_project,
            cursor_commands::cursor_init_project,
            cursor_commands::cursor_append_debug_log,
            cursor_commands::cursor_list_worktrees,
            cursor_commands::cursor_create_worktree,
            cursor_commands::cursor_reload_workspace,
            workspace_commands::workspace_scan,
            workspace_commands::workspace_architecture_layout,
            workspace_commands::workspace_architecture_graph,
            workspace_commands::workspace_init,
            workspace_commands::workspace_reload,
            workspace_commands::workspace_get_steering,
            workspace_commands::workspace_steering_prompt,
            workspace_commands::workspace_dispatch_hooks,
            workspace_commands::workspace_list_hooks,
            workspace_commands::workspace_save_hook,
            workspace_commands::workspace_delete_hook,
            workspace_commands::workspace_list_agent_runs,
            workspace_commands::workspace_save_agent_run,
            ai_commands::chat_stream_drain,
            ai_commands::agent_proposals_drain,
            ai_commands::revert_file_content,
            ai_commands::compress_session_data,
            // ═══ AI Project & Memory ═══
            ai_project_commands::mount_project,
            ai_project_commands::unmount_project,
            ai_project_commands::get_project_memory,
            ai_project_commands::clear_project_memory,
            // ═══ AI Agents ═══
            ai_agent_commands::stop_ai_agent,
            ai_agent_commands::pause_ai_agent,
            ai_agent_commands::resume_ai_agent,
            // ═══ Antigravity Workflow Engine ═══
            antigravity_commands::ag_list_all_tasks,
            antigravity_commands::ag_get_next_task,
            antigravity_commands::ag_mark_task_done,
            antigravity_commands::ag_create_spec,
            antigravity_commands::ag_phase_wrap,
            antigravity_commands::ag_get_workflows,
            antigravity_commands::ag_get_rules,
            antigravity_commands::ag_init_layout,
            antigravity_commands::ag_brain_list,
            antigravity_commands::ag_brain_list_cascades,
            antigravity_commands::ag_brain_save_artifact,
            antigravity_commands::ag_brain_save_media,
            antigravity_commands::ag_list_trajectories,
            antigravity_commands::ag_get_trajectory,
            antigravity_commands::ag_save_trajectory,
            antigravity_commands::ag_append_trajectory_step,
            antigravity_commands::ag_export_trajectory_jsonl,
            antigravity_commands::ag_upsert_subagent,
            antigravity_commands::ag_load_lifecycle_hooks,
            antigravity_commands::ag_save_lifecycle_hooks,
            antigravity_commands::ag_dispatch_lifecycle_hooks,
            antigravity_commands::ag_get_autonomy_policies,
            antigravity_commands::ag_save_autonomy_policies,
            antigravity_commands::ag_apply_autonomy_preset,
            // ═══ AI Patching ═══
            ai_patch_commands::accept_sentient_patch,
            ai_patch_commands::reject_sentient_patch,
            ai_patch_commands::propose_fast_edit,
            // ═══ Background Jobs ═══
            jobs::get_background_jobs,
            jobs::register_background_job,
            jobs::update_background_job,
            jobs::remove_background_job,
            // ═══ ANE Inference Acceleration (M1/M2/M3/M4) ═══
            ane_commands::ane_get_status,
            ane_commands::ane_init_inference,
            ane_commands::ane_can_accelerate,
            ane_commands::ane_update_metrics,
            ane_commands::ane_diagnostics,
            // ═══ Model Management (Dynamic Ollama selection) ═══
            model_commands::list_ollama_models,
            model_commands::get_current_model,
            model_commands::set_current_model,
            model_commands::get_model_info,
            model_commands::detect_best_model,
            model_commands::apply_model_to_all_engines,
            // ═══ Optimized Inference (ANE + Memory + MoE) ═══
            inference_commands::inference_get_status,
            inference_commands::inference_prepare_model,
            inference_commands::inference_get_setup_recommendation,
            test_commands::test_sniff_framework,
            test_commands::test_discover,
            test_commands::test_run_file,
            test_commands::test_run_all,
            pytorch_commands::pytorch_detect,
            pytorch_commands::pytorch_install,
            pytorch_commands::pytorch_verify,
            // ═══ Portable projects: Open in Desktop (M3) ═══
            portable_commands::portable_open,
            portable_commands::portable_pick_folder,
            portable_commands::portable_open_zip,
            portable_commands::portable_pick_zip,
            portable_commands::portable_registry_list,
            portable_commands::portable_resolve,
            portable_commands::portable_forget,
            portable_commands::portable_take_link,
            portable_commands::portable_peek_link,
            portable_commands::portable_deliver_link,
            portable_commands::portable_parse_link,
            portable_commands::portable_web_url,
            portable_commands::portable_runs,
            portable_commands::portable_events,
            portable_commands::portable_env_check,
            portable_commands::portable_env_install,
            portable_commands::portable_run_start,
            portable_commands::portable_run_prepare,
            portable_commands::portable_run_record,
            portable_commands::portable_probe_memory,
            portable_commands::portable_run_stop,
            portable_commands::portable_run_kill,
            portable_commands::portable_running,
            ml_studio::ml_studio_init,
            ml_studio::ml_studio_get_config,
            ml_studio::ml_studio_save_config,
            ml_studio::ml_studio_list_data,
            ml_studio::ml_studio_prepare_dataset,
            ml_studio::ml_studio_train,
            ml_studio::ml_studio_list_runs,
            ml_studio::ml_studio_get_run_metrics,
            ml_studio::ml_studio_get_active_run,
            ml_studio::ml_studio_validate_model_file,
            ml_studio::ml_studio_infer,
            ml_studio::ml_studio_install_deps,
            ml_studio::ml_studio_dataset_stats,
            ml_studio::ml_studio_model_summary,
            ml_studio::ml_studio_export_model,
            ml_studio::ml_studio_pretrained_gallery,
            ml_studio::ml_studio_hpo,
            ml_studio::ml_studio_lr_finder,
            ml_studio::ml_studio_grad_check,
            ml_studio::ml_studio_benchmark,
            ml_studio::ml_studio_list_experiments,
            ml_studio::ml_studio_export_report,
            ml_studio::ml_studio_cancel_train,
            ml_studio::ml_studio_model_graph,
            ml_studio::ml_studio_augment_preview,
            ml_studio::ml_studio_load_pretrained,
            ml_studio::ml_studio_compare_runs,
            ml_studio::ml_studio_list_workers,
            ml_studio::ml_studio_save_worker,
            ml_studio::ml_studio_export_onnx,
            ml_studio::ml_studio_netron_url,
            stop_hooks::stop_hooks_get,
            stop_hooks::stop_hooks_save,
            stop_hooks::stop_hooks_run,
            // ═══ Vision System ═══
            vision::airi_vision_analyze_screen,
            vision::airi_vision_capture_screen,
            dlway_vision::dlway_vision_get_current_view,
            dlway_vision::dlway_vision_get_temporal_analysis,
            dlway_vision::dlway_vision_switch_to_cloud,
            dlway_vision::dlway_vision_switch_to_local,
            vision_bridge::capture_preview_screenshot,
            // ═══ Editor Commands ═══
            editor_commands::get_settings,
            editor_commands::update_settings,
            editor_commands::ui_settings_get_all,
            editor_commands::ui_settings_set,
            editor_commands::resolve_keybinding,
            editor_commands::list_keybindings,
            editor_commands::update_keybinding,
            editor_commands::switch_to_buffer,
            editor_commands::get_highlights,
            editor_commands::set_context_key,
            editor_commands::evaluate_when_clause,
            editor_commands::set_active_root,
            editor_commands::get_active_root,
            editor_commands::path_exists,
            extensions_commands::ext_host_init,
            extensions_commands::ext_host_send,
            extensions_commands::ext_host_sync_workspace,
            // ═══ File Commands ═══
            file_commands::open_file,
            file_commands::save_file,
            file_commands::read_file,
            file_commands::write_file,
            file_commands::write_file_content,
            file_commands::create_file,
            file_commands::create_dir,
            file_commands::create_directory,
            file_commands::delete_path,
            file_commands::rename_path,
            file_commands::list_directory,
            file_commands::list_dir_flat,
            file_commands::list_project_files,
            file_commands::get_directory_contents,
            file_commands::get_directory_tree,
            file_commands::editor_get_active_file,
            file_commands::replace_in_files,
            file_commands::glob_files,
            ai_project_commands::update_project_memory,
            file_commands::get_file_tree,
            file_commands::validate_path,
            // ═══ Extensions ═══
            extensions_commands::install_extension,
            extensions_commands::uninstall_extension,
            extensions_commands::get_installed_extensions,
            extensions_commands::get_running_extensions,
            extensions_commands::get_popular_extensions,
            extensions_commands::get_extension_details,
            extensions_commands::install_vsix,
            extensions_commands::get_extension_safety,
            extensions_commands::get_extension_blocklist,
            extensions_commands::get_installed_themes,
            extensions_commands::get_icon_theme_mapping,
            extensions_commands::get_extension_contributions,
            extensions_commands::load_extension_theme,
            extensions_commands::search_extensions,
            extensions_commands::install_extension,
            extensions_commands::uninstall_extension,
            extensions_commands::get_installed_extensions,
            extensions_commands::get_running_extensions,
            extensions_commands::ext_host_init,
            extensions_commands::ext_host_send,
            extensions_commands::ext_host_sync_workspace,
            extensions_commands::refresh_popular_extensions,
            extensions_commands::refresh_installed_extensions,
            extensions_commands::check_activation_event,
            // ═══ Git Commands ═══
            git_commands::git_status,
            git_commands::git_project_state,
            git_commands::git_diff,
            git_commands::get_git_diff,
            git_commands::git_diff_file,
            git_commands::git_stage,
            git_commands::git_unstage,
            git_commands::git_get_unmerged,
            git_commands::git_commit,
            git_commands::git_revert,
            git_commands::git_stash,
            git_commands::git_stash_pop,
            git_commands::git_clone,
            git_commands::git_push,
            git_commands::git_pull,
            git_commands::git_fetch,
            git_commands::git_blame,
            git_commands::get_git_branch,
            git_commands::get_git_file_hunks,
            git_commands::git_get_history,
            git_commands::git_auto_checkpoint,
            git_commands::git_create_checkpoint,
            git_commands::git_delete_checkpoint,
            git_commands::git_list_checkpoints,
            git_commands::git_get_checkpoint_diff,
            git_commands::git_rollback_checkpoint,
            // ═══ Terminal ═══
            terminal_commands::spawn_terminal,
            terminal_commands::close_terminal,
            terminal_commands::terminal_send_data,
            terminal_commands::resize_terminal,
            terminal_commands::terminal_get_status,
            terminal_commands::terminal_read_output,
            terminal_commands::terminal_take_pending,
            terminal_commands::terminal_terminate,
            terminal_commands::terminal_toggle,
            terminal_commands::get_available_shells,
            // ═══ File Commands ═══
            file_commands::refresh_file_tree,
            // ═══ MCP ═══
            mcp_commands::add_mcp_server,
            mcp_commands::remove_mcp_server,
            mcp_commands::list_mcp_servers,
            mcp_commands::set_mcp_server_enabled,
            mcp_commands::get_mcp_config_path,
            mcp_commands::list_mcp_tools,
            mcp_commands::read_mcp_config,
            mcp_commands::write_mcp_config,
            // ═══ System ═══
            system_commands::backend_ping,
            system_commands::respond_tool_permission,
            system_commands::get_config_path,
            system_commands::open_ai_login,
            system_commands::get_yolo_mode,
            system_commands::set_yolo_mode,
            // ═══ Performance ═══
            system_profile::get_system_profile,
            ollama_offload::ollama_doctor,
            performance_commands::get_system_health,
            performance_commands::get_process_stats,
            performance_commands::benchmark_ane,
            performance_commands::query_performance_history,
            performance_commands::optimize_memory,
            performance_commands::get_memory_savings,
            // ═══ Debug ═══
            debug_commands::debug_start,
            debug_commands::debug_start_python,
            crate::application::commands::lsp::lsp_restart_python,
            debug_commands::debug_stop,
            debug_commands::debug_send,
            debug_commands::analyze_file_symbols,
            // ═══ Web ═══
            web_commands::web_fetch,
            web_commands::web_search,
            web_commands::http_probe,
            web_commands::embed_text,
            // ═══ Visual Lab ═══
            visual_commands::get_visual_graph,
            visual_commands::get_neural_omni_graph,
            visual_commands::get_all_memory_slots,
            visual_commands::generate_visual_graph,
            // ═══ Voice ═══
            voice_commands::elevenlabs_get_voices,
            // ═══ Workspace ═══
            attachment_manager::select_and_process_attachment,
            vision_sidecar::discover_vision_models_cmd,
            vision_sidecar::vision_sidecar_process_attachments,
            kortex_commands::save_kortex_memory,
            kortex_commands::load_kortex_memory,
            kortex_commands::load_kortex_metadata,
            kortex_commands::aim_trust_manifest,
            kortex_commands::aim_query_spans,
            kortex_commands::aim_load_telemetry,
            kortex_commands::aim_append_telemetry,
            kortex_commands::aim_telemetry_snapshot,
            kortex_commands::aim_flush_telemetry,
            kortex_commands::aim_clear_telemetry_samples,
            kortex_commands::aim_set_bound_model,
            kortex_commands::kortex_resolve_ollama_gguf,
            kortex_commands::aim_upsert_gist,
            kortex_commands::aim_load_gists,
            kortex_commands::aim_invalidate_stale,
            kortex_commands::vfs_write_atomic,
            kortex_commands::vfs_apply_patch,
            kortex_commands::aim_pack_context,
            kortex_commands::trigger_workspace_index,
            // ═══ Kortex GAC: geometry-aware inference scheduling ═══
            kortex_gac::kortex_gac_profile,
            kortex_gac::kortex_gac_load_profile,
            kortex_gac::kortex_gac_plan,
            kortex_gac::kortex_gac_render_args,
            kortex_gac::kortex_gac_quickplan,
            kortex_gac::kortex_gac_launch,
            kortex_gac::kortex_gac_stop,
            kortex_gac::kortex_gac_status,
            kortex_gac::kortex_gac_default_profile_path,
            // ═══ Kortex KV Cache: ds4-style disk-persistent prefix reuse ═══
            kortex_kvcache::kortex_kvcache_start,
            kortex_kvcache::kortex_kvcache_stop,
            kortex_kvcache::kortex_kvcache_stats,
            kortex_kvcache::kortex_kvcache_status,
            kortex_kvcache::kortex_kvcache_clear,
            // ═══ Browser ═══
            browser::browser_open,
            browser::browser_set_headless,
            browser::browser_close,
            browser::browser_navigate,
            browser::browser_read_dom,
            browser::browser_type,
            browser::browser_click,
            browser::browser_screenshot,
            browser::browser_get_content_summary,
            browser::browser_status,
            browser::browser_capture_vision_context,
            // ═══ Remote SSH ═══
            remote_commands::remote_ssh_probe,
            remote_commands::remote_ssh_list_dir,
            remote_commands::remote_ssh_mount,
            remote_commands::remote_ssh_sync_pull,
            remote_commands::remote_ssh_sync_push,
            remote_commands::remote_ssh_disconnect,
            remote_commands::remote_ssh_status,
            remote_commands::remote_ssh_exec,
            remote_commands::remote_ssh_read_file,
            remote_commands::remote_ssh_write_file,
            // ═══ Hermes gateway (:8642) ═══
            hermes_gateway::hermes_gateway_start,
            hermes_gateway::hermes_gateway_stop,
            hermes_gateway::hermes_gateway_status,
            // ═══ Vector Search ═══
            vector_commands::vector_index_codebase,
            vector_commands::vector_search_codebase,
            vector_commands::vector_find_symbol,
            vector_commands::vector_get_file_chunks,
            vector_commands::vector_get_index_stats,
            vector_commands::vector_get_indexing_progress,
            // ═══ Specs ═══
            specs_commands::cmd_specs_get_projects,
            specs_commands::cmd_specs_create_project,
            specs_commands::cmd_specs_delete_project,
            specs_commands::cmd_specs_get_project_by_name,
            specs_commands::cmd_specs_get_project_files,
            specs_commands::cmd_specs_get_project_tasks,
            specs_commands::cmd_specs_delete_task,
            specs_commands::cmd_specs_retry_task,
            specs_commands::cmd_specs_set_project_provider,
            specs_commands::cmd_specs_generate_layout,
            specs_commands::cmd_specs_get_extended_project_layout,
            specs_commands::cmd_specs_clear_history,
            // ═══ LSP Commands ═══
            lsp_commands::lsp_start,
            lsp_commands::lsp_auto_start,
            lsp_commands::lsp_ensure_for_file,
            lsp_commands::lsp_detect_workspace,
            lsp_commands::lsp_start_server,
            lsp_commands::lsp_bundle_status,
            lsp_commands::lsp_ensure_bundle,
            lsp_commands::lsp_send_request,
            lsp_commands::lsp_stop,
            lsp_commands::lsp_initialized,
            lsp_commands::lsp_did_open,
            lsp_commands::lsp_did_change,
            lsp_commands::lsp_did_save,
            lsp_commands::lsp_set_workspace,
            lsp_commands::lsp_change_workspace_folders,
            lsp_commands::lsp_get_diagnostics,
            lsp_commands::lsp_is_running,
            lsp_commands::lsp_completion,
            lsp_commands::lsp_hover,
            lsp_commands::lsp_goto_definition,
            lsp_commands::lsp_find_references,
            lsp_commands::lsp_rename_symbol,
            lsp_commands::lsp_format_document,
            lsp_commands::lsp_workspace_symbols,
            lsp_commands::lsp_code_lens,
            lsp_commands::lsp_document_symbols,
            lsp_store::lsp_store_status,
            lsp_store::lsp_store_list,
            lsp_store::lsp_store_catalog,
            lsp_store::lsp_store_scan_path,
            lsp_store::lsp_store_install_preset,
            lsp_store::lsp_store_install_path,
            lsp_store::lsp_store_set_enabled,
            lsp_store::lsp_store_uninstall,
            lsp_store::lsp_store_install_npm,
            module_commands::modules_fetch_catalog,
            module_commands::modules_list_installed,
            module_commands::modules_install,
            module_commands::modules_uninstall,
            module_commands::modules_set_enabled,
            module_commands::modules_launch,
            module_commands::modules_default_catalog_url,
            modules_shared_commands::module_job_start,
            modules_shared_commands::module_job_cancel,
            modules_shared_commands::module_job_status,
            modules_shared_commands::module_job_list,
            modules_shared_commands::module_job_tail,
            modules_shared_commands::findings_query,
            modules_shared_commands::findings_set_status,
            modules_shared_commands::findings_stats,
            modules_shared_commands::findings_export,
            modules_shared_commands::preview_serve_dir,
            modules_shared_commands::preview_stop,
            modules_docs_commands::kb_init,
            modules_docs_commands::kb_index,
            modules_docs_commands::kb_read_page,
            modules_docs_commands::kb_write_page,
            modules_docs_commands::kb_create_page,
            modules_docs_commands::kb_delete_page,
            modules_docs_commands::kb_rename_page,
            modules_docs_commands::kb_search,
            modules_docs_commands::kb_graph,
            modules_docs_commands::apidocs_detect,
            modules_docs_commands::apidocs_parse,
            modules_docs_commands::apidocs_parse_text,
            modules_docs_commands::apidocs_read_text,
            modules_docs_commands::apidocs_save,
            modules_docs_commands::apidocs_try_request,
            modules_docs_commands::apidocs_write_export,
            modules_docs_commands::codedocs_detect,
            modules_docs_commands::codedocs_scaffold,
            modules_docs_commands::codedocs_write_scaffold,
            modules_docs_commands::codedocs_count_pages,
            modules_docs_commands::codedocs_coverage,
            modules_docs_commands::runbooks_list,
            modules_docs_commands::runbooks_read,
            modules_docs_commands::runbooks_write,
            modules_docs_commands::runbooks_create,
            modules_docs_commands::runbooks_drill_get,
            modules_docs_commands::runbooks_drill_save,
            modules_docs_commands::runbooks_parse_steps,
            modules_docs_commands::onboarding_analyze,
            modules_docs_commands::onboarding_model_get,
            modules_docs_commands::onboarding_model_save,
            modules_docs_commands::onboarding_write,
            modules_docs_commands::onboarding_read_existing,
            modules_docs_commands::docshub_report,
            modules_perf_commands::bundle_detect,
            modules_perf_commands::bundle_parse_stats,
            modules_perf_commands::bundle_parse_visualizer,
            modules_perf_commands::bundle_scan_dist,
            modules_perf_commands::bundle_budgets_get,
            modules_perf_commands::bundle_budgets_save,
            modules_perf_commands::bundle_build_snapshot,
            modules_perf_commands::bundle_snapshot_add,
            modules_perf_commands::bundle_snapshots,
            #[cfg(feature = "module-imageopt")]
            modules_perf_commands::imgopt_scan,
            #[cfg(feature = "module-imageopt")]
            modules_perf_commands::imgopt_estimate,
            #[cfg(feature = "module-imageopt")]
            modules_perf_commands::imgopt_convert,
            #[cfg(feature = "module-imageopt")]
            modules_perf_commands::imgopt_cancel,
            #[cfg(feature = "module-imageopt")]
            modules_perf_commands::imgopt_compare,
            #[cfg(feature = "module-imageopt")]
            modules_perf_commands::imgopt_state_get,
            #[cfg(feature = "module-imageopt")]
            modules_perf_commands::imgopt_state_save,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_conn_list,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_conn_save,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_conn_delete,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_test,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_connect,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_disconnect,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_sample_start,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_sample_stop,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_scan,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_get_value,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_del,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_bench,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_bench_history,
            #[cfg(feature = "module-caching-tester")]
            modules_perf_commands::cache_raw,
            #[cfg(feature = "module-db-optimizer")]
            modules_perf_commands::dbopt_conn_list,
            #[cfg(feature = "module-db-optimizer")]
            modules_perf_commands::dbopt_conn_save,
            #[cfg(feature = "module-db-optimizer")]
            modules_perf_commands::dbopt_conn_delete,
            #[cfg(feature = "module-db-optimizer")]
            modules_perf_commands::dbopt_test,
            #[cfg(feature = "module-db-optimizer")]
            modules_perf_commands::dbopt_slow_queries,
            #[cfg(feature = "module-db-optimizer")]
            modules_perf_commands::dbopt_explain,
            #[cfg(feature = "module-db-optimizer")]
            modules_perf_commands::dbopt_recommendations,
            #[cfg(feature = "module-db-optimizer")]
            modules_perf_commands::dbopt_schema,
            modules_perf_commands::cdn_policy_get,
            modules_perf_commands::cdn_policy_save,
            modules_perf_commands::cdn_write_files,
            modules_perf_commands::cdn_parse_existing,
            modules_perf_commands::cdn_live_check,
            modules_perf_commands::lhci_detect,
            modules_perf_commands::lhci_parse_report,
            modules_perf_commands::lhci_runs,
            modules_perf_commands::lhci_run_save,
            modules_perf_commands::lhci_write_ci,
            modules_perf_commands::perfhub_report,
            modules_compliance_commands::a11y_scan,
            modules_compliance_commands::a11y_contrast_pairs,
            modules_compliance_commands::a11y_contrast_check,
            modules_compliance_commands::a11y_parse_axe,
            modules_compliance_commands::a11y_config_get,
            modules_compliance_commands::a11y_config_save,
            modules_compliance_commands::owasp_scan,
            modules_compliance_commands::owasp_secrets_only,
            modules_compliance_commands::owasp_suppress,
            modules_compliance_commands::owasp_a06_available,
            modules_compliance_commands::owasp_config_get,
            modules_compliance_commands::owasp_config_save,
            modules_compliance_commands::gdpr_scan,
            modules_compliance_commands::gdpr_pii_map,
            modules_compliance_commands::gdpr_where,
            modules_compliance_commands::gdpr_ropa_get,
            modules_compliance_commands::gdpr_ropa_save,
            modules_compliance_commands::gdpr_config_get,
            modules_compliance_commands::gdpr_config_save,
            modules_compliance_commands::pci_scan_evidence,
            modules_compliance_commands::pci_assessment_get,
            modules_compliance_commands::pci_assessment_save,
            modules_compliance_commands::pci_apply_evidence,
            modules_compliance_commands::pci_report,
            modules_compliance_commands::nist_assess,
            modules_compliance_commands::nist_crosswalk,
            modules_compliance_commands::nist_poam_get,
            modules_compliance_commands::nist_poam_save,
            modules_compliance_commands::nist_report,
            modules_compliance_commands::nist_profile_get,
            modules_compliance_commands::nist_profile_save,
            modules_compliance_commands::sca_detect,
            modules_compliance_commands::sca_scan,
            modules_compliance_commands::sca_licenses,
            modules_compliance_commands::sca_dc_status,
            modules_compliance_commands::sca_dc_parse,
            modules_compliance_commands::sca_snapshots,
            modules_compliance_commands::report_build_model,
            modules_compliance_commands::report_write,
            modules_compliance_commands::report_config_get,
            modules_compliance_commands::report_config_save,
            modules_compliance_commands::report_branding_get,
            modules_compliance_commands::report_branding_save,
            modules_compliance_commands::execsum_build,
            modules_compliance_commands::execsum_snapshot,
            modules_compliance_commands::execsum_config_get,
            modules_compliance_commands::execsum_config_save,
            modules_compliance_commands::execsum_write,
            modules_ml_commands::mlbuild_graph_get,
            modules_ml_commands::mlbuild_graph_save,
            modules_ml_commands::mlbuild_write_code,
            modules_ml_commands::mlbuild_list,
            modules_ml_commands::dvc_detect,
            modules_ml_commands::dvc_parse_local,
            modules_ml_commands::dvc_parse_json,
            modules_ml_commands::exp_detect,
            modules_ml_commands::exp_default_sqlite_path,
            modules_ml_commands::exp_list_experiments,
            modules_ml_commands::exp_list_runs,
            modules_ml_commands::exp_run_detail,
            modules_ml_commands::exp_metric_history,
            modules_ml_commands::exp_artifacts,
            modules_ml_commands::serve_detect,
            modules_ml_commands::serve_package,
            modules_ml_commands::serve_health,
            modules_ml_commands::serve_test,
            modules_ml_commands::serve_load,
            modules_ml_commands::serve_write_deploy,
            modules_ml_commands::serve_setup_save,
            modules_ml_commands::serve_setup_list,
            modules_ml_commands::serve_setup_delete,
            modules_ml_commands::feast_detect,
            modules_ml_commands::feast_registry,
            modules_ml_commands::feast_list_definition_files,
            modules_ml_commands::feast_read_definition_file,
            modules_ml_commands::feast_write_definition_file,
            modules_ml_commands::feast_write_snippet,
            modules_ml_commands::mon_create,
            modules_ml_commands::mon_list,
            modules_ml_commands::mon_build_baseline,
            modules_ml_commands::mon_get_baseline,
            modules_ml_commands::mon_score_batch,
            modules_ml_commands::mon_batches,
            modules_ml_commands::automl_detect,
            modules_ml_commands::automl_create_run,
            modules_ml_commands::automl_runs,
            modules_ml_commands::automl_run,
            modules_ml_commands::automl_write_script,
            modules_ml_commands::automl_read_generic_leaderboard,
            modules_ml_commands::automl_save_leaderboard,
            modules_ml_commands::automl_promote,
            modules_ml_commands::pipe_detect,
            modules_ml_commands::pipe_save,
            modules_ml_commands::pipe_get,
            modules_ml_commands::pipe_list,
            modules_ml_commands::pipe_delete,
            modules_ml_commands::pipe_write_generated_code,
            modules_ml_commands::pipe_save_run,
            modules_ml_commands::pipe_runs,
            modules_ml_commands::pipe_run,
            workspace_settings_commands::get_workspace_settings,
            workspace_settings_commands::update_workspace_settings,
            port_commands::list_listening_ports,
            port_commands::port_forward_add,
            port_commands::port_forward_remove,
            // ═══ Extra Commands ═══
            file_commands::open_folder,
            window_commands::win_minimize,
            window_commands::win_toggle_maximize,
            window_commands::win_close,
            window_commands::win_start_drag,
            window_commands::win_state,
            performance_commands::get_inference_history,
            ai_project_commands::search_project,
            ai_project_commands::query_workspace_memory,
            ai_project_commands::get_file_context,
            ai_project_commands::clear_ai_memory,
            ai_project_commands::search_codebase_files,
            airi_bridge::airi_event,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
