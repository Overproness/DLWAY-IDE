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

// ── Schedules without the Studio (docs/mvs/decisions.md D-26) ───────────────────────────────────────────────────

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
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                // A file appeared in a folder a trigger watches: a short quiet time, then a look.
                _ = native_wake().notified() => tokio::time::sleep(Duration::from_millis(400)).await,
            }
        }
    });
}

fn native_wake() -> &'static Arc<tokio::sync::Notify> {
    static WAKE: OnceLock<Arc<tokio::sync::Notify>> = OnceLock::new();
    WAKE.get_or_init(|| Arc::new(tokio::sync::Notify::new()))
}

/// The folders the native clock watches for files arriving (file-arrival triggers of the plans), and the watcher on them.
static NATIVE_WATCH: Mutex<Option<(Vec<PathBuf>, RecommendedWatcher)>> = Mutex::new(None);

/// Watches `folders` (each alone, not what is under it) to wake the native clock when a file appears or changes in one.
fn watch_for_arrivals(folders: Vec<PathBuf>) {
    let mut slot = NATIVE_WATCH.lock().unwrap_or_else(|p| p.into_inner());
    if slot.as_ref().map(|(there, _)| there == &folders).unwrap_or(folders.is_empty()) {
        return;
    }
    if folders.is_empty() {
        *slot = None;
        return;
    }
    let wake = native_wake().clone();
    let made = RecommendedWatcher::new(
        move |event: notify::Result<notify::Event>| {
            if matches!(event, Ok(ref e) if matches!(e.kind, EventKind::Create(_) | EventKind::Modify(_))) {
                wake.notify_one();
            }
        },
        notify::Config::default(),
    );
    *slot = match made {
        Ok(mut watcher) => {
            for folder in &folders {
                if let Err(error) = watcher.watch(folder, RecursiveMode::NonRecursive) {
                    eprintln!("[pipelines] {} is not watched for arriving files: {error}", folder.display());
                }
            }
            Some((folders, watcher))
        }
        Err(error) => {
            eprintln!("[pipelines] arriving files are not watched: {error}");
            None
        }
    };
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
    let (wait, folders) = tauri::async_runtime::spawn_blocking(move || {
        let mut folders = Vec::new();
        let wait = native_pass_in(&app, &jobs, &root, &mut folders);
        (wait, folders)
    })
    .await
    .unwrap_or((NATIVE_IDLE, Vec::new()));
    watch_for_arrivals(folders);
    wait
}

/// One look at the folder's plans: runs the first that is due (one run a pass, as the frame's scheduler), notes the
/// missed times a schedule skips, and says how long to wait.
fn native_pass_in(app: &AppHandle, jobs: &Arc<crate::domain::jobs::Jobs>, root: &Path, watch: &mut Vec<PathBuf>) -> Duration {
    use crate::domain::pipelines::clock::{self, ClockState, Due};
    use crate::domain::pipelines::{files, plan, run};
    let now = now_ms();
    let mut soonest: Option<i64> = None;
    for plan in plan::list(root).into_iter().flatten() {
        if plan.blocked.is_some() {
            continue;
        }
        if let Some(trigger) = files::file_trigger(&plan) {
            match file_arrival_pass(app, jobs, root, &plan, &trigger, watch) {
                FilePass::Ran => return Duration::from_millis(500),
                FilePass::Frame => return NATIVE_IDLE,
                FilePass::Wait(wait) => soonest = Some(soonest.map_or(now + wait.as_millis() as i64, |s| s.min(now + wait.as_millis() as i64))),
                FilePass::Nothing => {}
            }
            continue;
        }
        if let Some(trigger) = crate::domain::pipelines::versions::version_trigger(&plan) {
            match version_pass(app, jobs, root, &plan, &trigger, watch) {
                FilePass::Ran => return Duration::from_millis(500),
                FilePass::Frame => return NATIVE_IDLE,
                FilePass::Wait(wait) => soonest = Some(soonest.map_or(now + wait.as_millis() as i64, |s| s.min(now + wait.as_millis() as i64))),
                FilePass::Nothing => {}
            }
            continue;
        }
        let Some(schedule) = &plan.schedule else { continue };
        let handled = clock::handled(&plan, clock::load_state(root, &plan.pipeline_id).as_ref());
        match clock::due(schedule, handled, now) {
            Due::Wait(next) => soonest = next.map(|n| soonest.map_or(n, |s| s.min(n))).or(soonest),
            Due::Skip(at) => {
                let state = ClockState { last_due_at: at, last_run_at: now, last_status: "skipped".into(), last_message: "Skipped, its time passed while DLWAY wasn't running.".into() };
                let _ = clock::save_state(root, &plan.pipeline_id, &state);
            }
            Due::Run(at) => {
                // A run of it is going on (the window's, or a terminal's): this time is not lost, the look comes again.
                if run::busy(root, &plan.pipeline_id).ok().flatten().is_some() {
                    soonest = Some(soonest.map_or(now + BUSY_RETRY.as_millis() as i64, |s| s.min(now + BUSY_RETRY.as_millis() as i64)));
                    continue;
                }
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

/// How long to wait before looking again at a plan whose pipeline is being run by someone else.
const BUSY_RETRY: Duration = Duration::from_secs(5);

enum FilePass {
    /// A run was made.
    Ran,
    /// The frame's scheduler started while this one looked.
    Frame,
    /// Look again in this long (a file is still being written, or the pipeline is busy).
    Wait(Duration),
    Nothing,
}

/// One look at a plan's file-arrival trigger (docs/mvs/decisions.md D-30): runs the plan for the first new file (one run a pass, as a schedule's),
/// or once for all the new files when the plan does not read the file. The file is recorded as seen before its run starts, so a crash does not run
/// it twice, and the Studio takes the record over when it starts (`pipelines_native_files`).
fn file_arrival_pass(app: &AppHandle, jobs: &Arc<crate::domain::jobs::Jobs>, root: &Path, plan: &crate::domain::pipelines::plan::Plan, trigger: &crate::domain::pipelines::files::FileTrigger, watch: &mut Vec<PathBuf>) -> FilePass {
    use crate::domain::pipelines::files::{self, FileState, Look, RunNote};
    use crate::domain::pipelines::{plan as plans, run};
    let Ok(segments) = plans::folder_segments(&trigger.folder) else { return FilePass::Nothing };
    let folder = segments.iter().fold(root.to_path_buf(), |path, s| path.join(s));
    if folder.is_dir() && !watch.contains(&folder) {
        watch.push(folder);
    }
    let listing = match files::list_folder(root, &trigger.folder) {
        Ok(listing) => listing,
        Err(error) => {
            eprintln!("[pipelines] the folder of {}'s trigger could not be looked into: {error}", plan.name);
            return FilePass::Nothing;
        }
    };
    let mut state = files::load_state(root, &plan.pipeline_id).unwrap_or_default();
    if state.folder != trigger.folder || state.pattern != trigger.pattern {
        state = FileState { folder: trigger.folder.clone(), pattern: trigger.pattern.clone(), ..Default::default() };
    }
    let basis = state.seen.clone().or_else(|| trigger.seen.clone());
    let keep = |state: &FileState| {
        if let Err(error) = files::save_state(root, &plan.pipeline_id, state) {
            eprintln!("[pipelines] what the native clock saw for {} was not kept: {error}", plan.name);
        }
    };
    let (new, seen, waiting) = match files::look(trigger, basis.as_deref(), &listing, now_ms()) {
        Look::First { seen } => {
            state.seen = Some(seen);
            keep(&state);
            return FilePass::Nothing;
        }
        Look::Looked { new, seen, waiting } => (new, seen, waiting),
    };
    let wait = if waiting { FilePass::Wait(Duration::from_millis(files::SETTLE_MS as u64)) } else { FilePass::Nothing };
    if new.is_empty() {
        // Files that went are forgotten, so putting one back counts as arriving again.
        if basis.as_ref() != Some(&seen) {
            state.seen = Some(seen);
            keep(&state);
        }
        return wait;
    }
    if run::busy(root, &plan.pipeline_id).ok().flatten().is_some() {
        return FilePass::Wait(BUSY_RETRY);
    }
    // A plan that reads the file runs for one file; one that does not runs once for all that arrived.
    let (file, now_seen) = if plan.reads_trigger_file() {
        let first = new[0].clone();
        let mut so_far = basis.clone().unwrap_or_default();
        so_far.push(first.clone());
        (Some(first), so_far)
    } else {
        (None, seen)
    };
    state.seen = Some(now_seen);
    keep(&state);

    NATIVE_RUNNING.store(true, Ordering::SeqCst);
    if frame_running() {
        NATIVE_RUNNING.store(false, Ordering::SeqCst);
        return FilePass::Frame;
    }
    let imports = crate::domain::studio::dlway_home().join("cache").join("imports");
    let outcome = run::run_as_job_for(jobs, root, &plan.pipeline_id, &imports, file.as_deref(), |_| {}, |_| {});
    let what = file.as_deref().map(|f| format!(" for {f}")).unwrap_or_default();
    let (status, message) = match &outcome {
        Ok(report) => ("succeeded", format!("Ran without the Studio{what}: saved {}.", report.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>().join(", "))),
        Err(error) => ("failed", format!("Ran without the Studio{what} and failed: {error}")),
    };
    state.note = Some(RunNote { at: now_ms(), status: status.into(), message: message.clone() });
    keep(&state);
    NATIVE_RUNNING.store(false, Ordering::SeqCst);
    let _ = app.emit("pipelines-native-run", serde_json::json!({ "pipelineId": plan.pipeline_id, "name": plan.name, "file": file, "status": status, "message": message }));
    FilePass::Ran
}

/// One look at a plan's dataset-version trigger (docs/native-port/19 T2, docs/mvs/decisions.md D-39): the watched dataset's newest version is read from the
/// project's records (`.dlway/project.db`, as the last window left it or as another process wrote it) and compared with the version seen last. A new one
/// runs the plan, whose steps that read the newest version of the dataset read this one's file; one a pipeline wrote on top of the last version seen is only noted.
/// The version is recorded as seen before its run starts, so a crash does not run it twice; one a native run cannot read (a kind of file the plan was not made for,
/// partitions, a remote source) is left unrecorded, so the Studio runs it when a module opens.
fn version_pass(app: &AppHandle, jobs: &Arc<crate::domain::jobs::Jobs>, root: &Path, plan: &crate::domain::pipelines::plan::Plan, trigger: &crate::domain::pipelines::versions::VersionTrigger, watch: &mut Vec<PathBuf>) -> FilePass {
    use crate::domain::pipelines::files::{self, FileState, RunNote};
    use crate::domain::pipelines::run::Target;
    use crate::domain::pipelines::versions::{self, Look};
    use crate::domain::pipelines::run;
    // A change of the records file wakes the clock (a copy of the folder synchronised from elsewhere, another process).
    let records_folder = root.join(".dlway");
    if records_folder.is_dir() && !watch.contains(&records_folder) {
        watch.push(records_folder);
    }
    let Some(reader) = crate::domain::studio::records::Reader::open(root) else { return FilePass::Nothing };
    let mut state = files::load_state(root, &plan.pipeline_id).unwrap_or_default();
    if state.dataset != trigger.dataset_id {
        state = FileState { dataset: trigger.dataset_id.clone(), ..Default::default() };
    }
    let basis = state.version.clone().or_else(|| trigger.last_version_id.clone());
    let keep = |state: &FileState| {
        if let Err(error) = files::save_state(root, &plan.pipeline_id, state) {
            eprintln!("[pipelines] what the native clock saw for {} was not kept: {error}", plan.name);
        }
    };
    let newest = versions::newest(&reader, &trigger.dataset_id);
    let version = match versions::look(basis.as_deref(), newest.as_ref()) {
        Look::Gone | Look::Same => return FilePass::Nothing,
        Look::First(version) | Look::Noted(version) => {
            state.version = Some(version);
            keep(&state);
            return FilePass::Nothing;
        }
        Look::New(version) => version,
    };
    if run::busy(root, &plan.pipeline_id).ok().flatten().is_some() {
        return FilePass::Wait(BUSY_RETRY);
    }
    // The files a run reads, when its plan follows the dataset's newest version.
    let files_of = if plan.follows_newest_of(&trigger.dataset_id) { Some(versions::files_of(root, &reader, &trigger.dataset_id, &version)) } else { None };
    if let Some(Err(why)) = &files_of {
        // Said once for the version; the Studio runs it when it opens.
        let message = format!("A new version ({version}) of the dataset came, and a run without the Studio cannot read it: {why}");
        if state.note.as_ref().map(|n| n.message != message).unwrap_or(true) {
            state.note = Some(RunNote { at: now_ms(), status: "failed".into(), message: message.clone() });
            keep(&state);
            let _ = app.emit("pipelines-native-run", serde_json::json!({ "pipelineId": plan.pipeline_id, "name": plan.name, "version": version, "status": "failed", "message": message }));
        }
        return FilePass::Nothing;
    }
    drop(reader);
    state.version = Some(version.clone());
    keep(&state);

    NATIVE_RUNNING.store(true, Ordering::SeqCst);
    if frame_running() {
        NATIVE_RUNNING.store(false, Ordering::SeqCst);
        return FilePass::Frame;
    }
    let imports = crate::domain::studio::dlway_home().join("cache").join("imports");
    let target = files_of.as_ref().and_then(|f| f.as_ref().ok()).map(Target::Version);
    let outcome = run::run_as_job_on(jobs, root, &plan.pipeline_id, &imports, target, |_| {}, |_| {});
    let (status, message) = match &outcome {
        Ok(report) => ("succeeded", format!("Ran without the Studio for the new version of its dataset: saved {}.", report.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>().join(", "))),
        Err(error) => ("failed", format!("Ran without the Studio for the new version of its dataset and failed: {error}")),
    };
    state.note = Some(RunNote { at: now_ms(), status: status.into(), message: message.clone() });
    keep(&state);
    NATIVE_RUNNING.store(false, Ordering::SeqCst);
    let _ = app.emit("pipelines-native-run", serde_json::json!({ "pipelineId": plan.pipeline_id, "name": plan.name, "version": version, "status": status, "message": message }));
    FilePass::Ran
}

/// What the native clock saw and ran for each pipeline's file trigger, until the frame takes it over.
#[tauri::command]
pub fn pipelines_native_files(host: tauri::State<'_, crate::domain::studio::StudioHost>, root: String) -> Result<std::collections::HashMap<String, crate::domain::pipelines::files::FileState>, String> {
    let root = host.fsx.resolve(&root)?;
    Ok(crate::domain::pipelines::files::states(&root))
}

/// The frame has taken over what the native clock kept for a pipeline's file trigger.
#[tauri::command]
pub fn pipelines_native_files_taken(host: tauri::State<'_, crate::domain::studio::StudioHost>, root: String, pipeline_id: String) -> Result<(), String> {
    let root = host.fsx.resolve(&root)?;
    crate::domain::pipelines::files::clear_state(&root, &pipeline_id)
}

/// Who is running a pipeline now (a run without the Studio, or the window's), if anyone: `by`, the process and when it started.
#[tauri::command]
pub fn pipelines_plan_busy(host: tauri::State<'_, crate::domain::studio::StudioHost>, root: String, pipeline_id: String) -> Result<Option<crate::domain::pipelines::run::Busy>, String> {
    let root = host.fsx.resolve(&root)?;
    crate::domain::pipelines::run::busy(&root, &pipeline_id)
}

/// The pipelines the window is running now, so a terminal's `dlway run-pipeline` and the native clock leave them alone (`frame.lock`).
#[tauri::command]
pub fn pipelines_studio_runs(host: tauri::State<'_, crate::domain::studio::StudioHost>, root: String, running: Vec<String>) -> Result<(), String> {
    let root = host.fsx.resolve(&root)?;
    crate::domain::pipelines::run::mark_studio_runs(&root, &running)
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
