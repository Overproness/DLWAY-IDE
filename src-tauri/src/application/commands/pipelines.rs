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
