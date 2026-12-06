//! When the Studio's pipelines run (docs/native-port/07 step 3): Rust owns the clock and watches the project folder,
//! and tells the Studio frame when to look at its schedules. The frame still decides what is due and runs it
//! (`lib/pipelines/runtime/scheduler.ts` `schedulerTick`), but no longer depends on page timers, which the WebView
//! slows down when the window is hidden, nor on polling a folder: a schedule fires at its time and a file that arrives
//! in a watched folder starts its pipeline within a second or two.
//!
//! Events: `pipelines-tick` (the regular pass, and at the next due time the frame asked for) and `pipelines-files`
//! (paths that appeared or changed in the project folder, relative to it).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

/// The regular pass, as the frame's own scheduler had it.
const TICK: Duration = Duration::from_secs(30);

struct Clock {
    started: AtomicBool,
    /// Epoch milliseconds of the next due time the frame asked to be woken for (0: none).
    wake_at: AtomicI64,
    changed: tokio::sync::Notify,
    watcher: Mutex<Option<(PathBuf, RecommendedWatcher)>>,
}

fn clock() -> &'static Arc<Clock> {
    static CLOCK: OnceLock<Arc<Clock>> = OnceLock::new();
    CLOCK.get_or_init(|| Arc::new(Clock { started: AtomicBool::new(false), wake_at: AtomicI64::new(0), changed: tokio::sync::Notify::new(), watcher: Mutex::new(None) }))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Starts the clock once: a tick every 30 seconds, and one at the due time the frame asked for.
#[tauri::command]
pub fn pipelines_clock_start(app: AppHandle) {
    let c = clock().clone();
    if c.started.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let wake = c.wake_at.load(Ordering::SeqCst);
            let until_wake = if wake > 0 { Duration::from_millis((wake - now_ms()).max(0) as u64) } else { TICK };
            let wait = until_wake.min(TICK);
            tokio::select! {
                _ = tokio::time::sleep(wait) => {
                    if wake > 0 && now_ms() >= wake {
                        c.wake_at.store(0, Ordering::SeqCst);
                    }
                    let _ = app.emit("pipelines-tick", ());
                }
                // A new due time: work out the wait again.
                _ = c.changed.notified() => {}
            }
        }
    });
}

/// The frame's next due time (epoch milliseconds); an earlier one replaces a later one, 0 clears it.
#[tauri::command]
pub fn pipelines_wake_at(at: i64) {
    let c = clock();
    c.wake_at.store(at.max(0), Ordering::SeqCst);
    c.changed.notify_one();
}

// ── Schedules without the Studio (docs/native-port/17 step J5) ───────────────────────────────────────────────────

/// When the frame's scheduler last made a pass (epoch milliseconds; 0 when it stopped or never started).
static FRAME_SEEN: AtomicI64 = AtomicI64::new(0);
/// The frame's scheduler passes every 30 seconds: this long without one, it is not running.
const FRAME_GONE_AFTER_MS: i64 = 90_000;
/// The native clock's longest wait between two looks.
const NATIVE_IDLE: Duration = Duration::from_secs(30);

/// Whether the native clock is running a plan now.
static NATIVE_RUNNING: AtomicBool = AtomicBool::new(false);

/// The frame's scheduler is about to make a pass (`true`), or stopped (`false`). While it runs, the native clock
/// leaves schedules to it. True when the native clock is running a plan right now: the frame waits for it
/// (`pipelines-native-run` says when it is done) and adopts what it did, so the same time is not run twice.
#[tauri::command]
pub fn pipelines_frame(active: bool) -> bool {
    FRAME_SEEN.store(if active { now_ms() } else { 0 }, Ordering::SeqCst);
    NATIVE_RUNNING.load(Ordering::SeqCst)
}

fn frame_running() -> bool {
    now_ms() - FRAME_SEEN.load(Ordering::SeqCst) < FRAME_GONE_AFTER_MS
}

/// What the native clock did for each pipeline of the folder, by id (the frame adopts it when its scheduler starts).
#[tauri::command]
pub fn pipelines_native_clock(host: tauri::State<'_, crate::domain::studio::StudioHost>, root: String) -> Result<std::collections::HashMap<String, crate::domain::pipelines::clock::ClockState>, String> {
    let root = host.fsx.resolve(&root)?;
    Ok(crate::domain::pipelines::clock::states(&root))
}

/// Starts the native clock (once, at start-up): it runs the plans of the open folder whose schedule comes due, when
/// the folder is trusted and the frame's scheduler is not running.
pub fn start_native_clock(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // The window opens the folder, and a Studio module opened at once starts the frame's scheduler.
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            let wait = native_pass(&app).await;
            tokio::time::sleep(wait).await;
        }
    });
}

async fn native_pass(app: &AppHandle) -> Duration {
    use tauri::Manager;
    if frame_running() {
        return NATIVE_IDLE;
    }
    let root = {
        let state = app.state::<crate::state::EditorState>();
        let root = state.editor.active_root.lock().await.clone();
        root
    };
    let Some(root) = root.filter(|r| r.is_dir()) else { return NATIVE_IDLE };
    if !crate::domain::workspace::trust::is_trusted(&root) {
        return NATIVE_IDLE;
    }
    let jobs = app.state::<Arc<crate::domain::jobs::Jobs>>().inner().clone();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || native_pass_in(&app, &jobs, &root)).await.unwrap_or(NATIVE_IDLE)
}

/// One look at the folder's plans: runs the first that is due (one run a pass, as the frame's scheduler), notes the
/// missed times a schedule skips, and says how long to wait.
fn native_pass_in(app: &AppHandle, jobs: &Arc<crate::domain::jobs::Jobs>, root: &Path) -> Duration {
    use crate::domain::pipelines::clock::{self, ClockState, Due};
    use crate::domain::pipelines::{plan, run};
    let now = now_ms();
    let mut soonest: Option<i64> = None;
    for plan in plan::list(root).into_iter().flatten() {
        let (None, Some(schedule)) = (&plan.blocked, &plan.schedule) else { continue };
        let handled = clock::handled(&plan, clock::load_state(root, &plan.pipeline_id).as_ref());
        match clock::due(schedule, handled, now) {
            Due::Wait(next) => soonest = next.map(|n| soonest.map_or(n, |s| s.min(n))).or(soonest),
            Due::Skip(at) => {
                let state = ClockState { last_due_at: at, last_run_at: now, last_status: "skipped".into(), last_message: "Skipped, its time passed while DLWAY wasn't running.".into() };
                let _ = clock::save_state(root, &plan.pipeline_id, &state);
            }
            Due::Run(at) => {
                // The frame's scheduler may have started meanwhile; marked as running before the last look, so
                // the frame either sees this run or this look sees the frame.
                NATIVE_RUNNING.store(true, Ordering::SeqCst);
                if frame_running() {
                    NATIVE_RUNNING.store(false, Ordering::SeqCst);
                    return NATIVE_IDLE;
                }
                let imports = crate::domain::studio::dlway_home().join("cache").join("imports");
                let outcome = run::run_as_job(jobs, root, &plan.pipeline_id, &imports, |_| {}, |_| {});
                let (status, message) = match &outcome {
                    Ok(report) => ("succeeded", format!("Ran without the Studio: saved {}.", report.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>().join(", "))),
                    Err(error) => ("failed", format!("Ran without the Studio and failed: {error}")),
                };
                let state = ClockState { last_due_at: at, last_run_at: now_ms(), last_status: status.into(), last_message: message.clone() };
                if let Err(error) = clock::save_state(root, &plan.pipeline_id, &state) {
                    eprintln!("[pipelines] what the native clock did for {} was not kept: {error}", plan.name);
                }
                NATIVE_RUNNING.store(false, Ordering::SeqCst);
                let _ = app.emit("pipelines-native-run", serde_json::json!({ "pipelineId": plan.pipeline_id, "name": plan.name, "dueAt": at, "status": status, "message": message }));
                return Duration::from_millis(500);
            }
        }
    }
    soonest.map(|next| Duration::from_millis((next - now_ms() - crate::domain::pipelines::clock::DUE_SLACK_MS + 50).clamp(500, NATIVE_IDLE.as_millis() as i64) as u64)).unwrap_or(NATIVE_IDLE)
}

/// The folders whose changes never start a pipeline: version control and the app's own state.
fn ignored(relative: &Path) -> bool {
    relative.components().next().map(|first| {
        let name = first.as_os_str().to_string_lossy();
        matches!(name.as_ref(), ".git" | ".dlway" | "node_modules" | ".aim" | ".kortex" | "__pycache__" | ".venv")
    }).unwrap_or(true)
}

/// Watches the project folder for new and changed files (`null` stops watching). Debounced: one event per burst.
#[tauri::command]
pub fn pipelines_watch(app: AppHandle, root: Option<String>) -> Result<(), String> {
    let c = clock();
    let mut slot = c.watcher.lock().unwrap_or_else(|p| p.into_inner());
    let Some(root) = root.filter(|r| !r.trim().is_empty()) else {
        *slot = None;
        return Ok(());
    };
    let root = PathBuf::from(root);
    if slot.as_ref().map(|(r, _)| r == &root).unwrap_or(false) {
        return Ok(());
    }
    if !root.is_dir() {
        return Err(format!("{} is not a folder.", root.display()));
    }
    let pending: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let base = root.clone();
    let mut watcher = RecommendedWatcher::new(
        move |event: notify::Result<notify::Event>| {
            let Ok(event) = event else { return };
            if !matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_)) {
                return;
            }
            let paths: Vec<String> = event
                .paths
                .iter()
                .filter_map(|p| p.strip_prefix(&base).ok())
                .filter(|p| !ignored(p))
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .collect();
            if paths.is_empty() {
                return;
            }
            let mut queue = pending.lock().unwrap_or_else(|p| p.into_inner());
            let first = queue.is_empty();
            for p in paths {
                if !queue.contains(&p) {
                    queue.push(p);
                }
            }
            if first {
                // The first change of a burst sends, after a short quiet time, everything the burst touched.
                let pending = pending.clone();
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                    let paths: Vec<String> = std::mem::take(&mut *pending.lock().unwrap_or_else(|p| p.into_inner()));
                    let _ = app.emit("pipelines-files", paths);
                });
            }
        },
        notify::Config::default(),
    )
    .map_err(|e| format!("The project folder could not be watched: {e}"))?;
    watcher.watch(&root, RecursiveMode::Recursive).map_err(|e| format!("The project folder could not be watched: {e}"))?;
    *slot = Some((root, watcher));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_in_the_apps_own_folders_are_ignored() {
        assert!(ignored(Path::new(".git/index")));
        assert!(ignored(Path::new(".dlway/store/x")));
        assert!(!ignored(Path::new("incoming/new.csv")));
        assert!(!ignored(Path::new("data.csv")));
    }
}
