//! Native jobs (docs/native-port/17 step J1): long work that runs in Rust, not in the Studio frame — format
//! conversions, large-table conversions, native pipeline runs. A job has a kind, a title, a state, progress, the tail
//! of its log and a result, and is kept in `<DLWAY home>/jobs.db` (SQLite), so it outlives the frame and the app and
//! a run started from a terminal (`dlway-run`) shows in the app. A job left queued or running by a process that has
//! gone is marked interrupted when the store is next opened. Each job can be stopped: its work checks
//! [`Context::check`] and may register what stops it at once (a DuckDB interrupt, say) with [`Context::on_cancel`].
//!
//! At most [`RUNNING_AT_ONCE`] jobs run at a time; the others wait, queued, in the order they came.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension};

/// Jobs that run at once; later ones wait.
pub const RUNNING_AT_ONCE: usize = 2;
/// The error of a job that was stopped.
pub const STOPPED: &str = "Stopped.";
/// Lines of a job's log kept.
const LOG_LINES: usize = 200;
/// Finished jobs kept in the store.
const KEPT: usize = 500;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Interrupted,
}

impl JobState {
    fn as_str(self) -> &'static str {
        match self {
            JobState::Queued => "queued",
            JobState::Running => "running",
            JobState::Succeeded => "succeeded",
            JobState::Failed => "failed",
            JobState::Cancelled => "cancelled",
            JobState::Interrupted => "interrupted",
        }
    }

    fn parse(text: &str) -> JobState {
        match text {
            "queued" => JobState::Queued,
            "running" => JobState::Running,
            "succeeded" => JobState::Succeeded,
            "failed" => JobState::Failed,
            "cancelled" => JobState::Cancelled,
            _ => JobState::Interrupted,
        }
    }

    pub fn finished(self) -> bool {
        !matches!(self, JobState::Queued | JobState::Running)
    }
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    /// What it does, for code: `convert-file`, `convert-table`, `pipeline-run`, …
    pub kind: String,
    /// What it does, for people: "Reading sales.xlsx".
    pub title: String,
    /// The project folder it belongs to, if any.
    pub project: Option<String>,
    pub state: JobState,
    /// 0–100, when the job can say.
    pub percent: Option<f64>,
    pub stage: Option<String>,
    pub log: Vec<String>,
    pub result: Option<serde_json::Value>,
    pub error: Option<String>,
    pub created_ms: i64,
    pub started_ms: Option<i64>,
    pub finished_ms: Option<i64>,
    /// The process that runs it (`<pid>:<start time>`), to tell a job whose process has gone.
    #[serde(skip)]
    pub owner: String,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or_default()
}

/// This process, as the store names job owners.
pub(crate) fn this_owner() -> String {
    let pid = std::process::id();
    let mut system = sysinfo::System::new();
    let pid_ = sysinfo::Pid::from_u32(pid);
    system.refresh_process(pid_);
    format!("{pid}:{}", system.process(pid_).map(|p| p.start_time()).unwrap_or_default())
}

/// Whether the process named by an owner is still running.
pub(crate) fn owner_alive(owner: &str, system: &mut sysinfo::System) -> bool {
    let Some((pid, started)) = owner.split_once(':') else { return false };
    let Ok(pid) = pid.parse::<u32>() else { return false };
    let pid = sysinfo::Pid::from_u32(pid);
    system.refresh_process(pid);
    system.process(pid).is_some_and(|p| p.start_time().to_string() == started)
}

// ── The store ───────────────────────────────────────────────────────────────

pub struct JobStore {
    connection: Mutex<Connection>,
}

fn describe(e: rusqlite::Error) -> String {
    format!("The job store could not be used: {e}")
}

impl JobStore {
    /// The app's store: `<DLWAY home>/jobs.db`.
    pub fn default_path() -> PathBuf {
        crate::domain::studio::dlway_home().join("jobs.db")
    }

    /// Opens (or makes) a store; jobs left queued or running by a process that has gone become interrupted.
    pub fn open(path: &Path) -> Result<JobStore, String> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder).map_err(|e| format!("The job store's folder could not be made: {e}"))?;
        }
        let connection = Connection::open(path).map_err(describe)?;
        connection.busy_timeout(Duration::from_secs(5)).map_err(describe)?;
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, project TEXT, state TEXT NOT NULL,
                    percent REAL, stage TEXT, log TEXT NOT NULL, result TEXT, error TEXT, created_ms INTEGER NOT NULL,
                    started_ms INTEGER, finished_ms INTEGER, owner TEXT NOT NULL);
                 CREATE INDEX IF NOT EXISTS jobs_created ON jobs (created_ms);",
            )
            .map_err(describe)?;
        let store = JobStore { connection: Mutex::new(connection) };
        store.interrupt_orphans()?;
        Ok(store)
    }

    fn interrupt_orphans(&self) -> Result<(), String> {
        let connection = self.connection.lock().unwrap_or_else(|e| e.into_inner());
        let open: Vec<(String, String)> = connection
            .prepare("SELECT id, owner FROM jobs WHERE state IN ('queued', 'running')")
            .and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
            .map_err(describe)?;
        let mut system = sysinfo::System::new();
        for (id, owner) in open {
            if !owner_alive(&owner, &mut system) {
                connection
                    .execute(
                        "UPDATE jobs SET state = 'interrupted', error = 'The app closed before the job ended.', finished_ms = ?2 WHERE id = ?1",
                        params![id, now_ms()],
                    )
                    .map_err(describe)?;
            }
        }
        Ok(())
    }

    pub fn save(&self, job: &Job) -> Result<(), String> {
        let connection = self.connection.lock().unwrap_or_else(|e| e.into_inner());
        connection
            .execute(
                "INSERT INTO jobs (id, kind, title, project, state, percent, stage, log, result, error, created_ms, started_ms, finished_ms, owner)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                 ON CONFLICT(id) DO UPDATE SET state = ?5, percent = ?6, stage = ?7, log = ?8, result = ?9, error = ?10,
                    started_ms = ?12, finished_ms = ?13",
                params![
                    job.id,
                    job.kind,
                    job.title,
                    job.project,
                    job.state.as_str(),
                    job.percent,
                    job.stage,
                    job.log.join("\n"),
                    job.result.as_ref().map(|r| r.to_string()),
                    job.error,
                    job.created_ms,
                    job.started_ms,
                    job.finished_ms,
                    job.owner,
                ],
            )
            .map_err(describe)?;
        Ok(())
    }

    /// The newest jobs first.
    pub fn list(&self, limit: usize) -> Result<Vec<Job>, String> {
        let connection = self.connection.lock().unwrap_or_else(|e| e.into_inner());
        let mut statement = connection
            .prepare("SELECT id, kind, title, project, state, percent, stage, log, result, error, created_ms, started_ms, finished_ms, owner FROM jobs ORDER BY created_ms DESC, rowid DESC LIMIT ?1")
            .map_err(describe)?;
        let jobs = statement.query_map([limit as i64], row_to_job).map_err(describe)?.collect::<Result<Vec<_>, _>>().map_err(describe)?;
        Ok(jobs)
    }

    pub fn get(&self, id: &str) -> Result<Option<Job>, String> {
        let connection = self.connection.lock().unwrap_or_else(|e| e.into_inner());
        connection
            .query_row(
                "SELECT id, kind, title, project, state, percent, stage, log, result, error, created_ms, started_ms, finished_ms, owner FROM jobs WHERE id = ?1",
                [id],
                row_to_job,
            )
            .optional()
            .map_err(describe)
    }

    /// Removes finished jobs (all of them, or past the newest `keep`).
    pub fn clear_finished(&self, keep: usize) -> Result<(), String> {
        let connection = self.connection.lock().unwrap_or_else(|e| e.into_inner());
        connection
            .execute(
                "DELETE FROM jobs WHERE state NOT IN ('queued', 'running') AND id NOT IN
                    (SELECT id FROM jobs WHERE state NOT IN ('queued', 'running') ORDER BY created_ms DESC LIMIT ?1)",
                [keep as i64],
            )
            .map_err(describe)?;
        Ok(())
    }
}

fn row_to_job(r: &rusqlite::Row) -> rusqlite::Result<Job> {
    let log: String = r.get(7)?;
    let result: Option<String> = r.get(8)?;
    Ok(Job {
        id: r.get(0)?,
        kind: r.get(1)?,
        title: r.get(2)?,
        project: r.get(3)?,
        state: JobState::parse(&r.get::<_, String>(4)?),
        percent: r.get(5)?,
        stage: r.get(6)?,
        log: if log.is_empty() { Vec::new() } else { log.split('\n').map(str::to_string).collect() },
        result: result.and_then(|r| serde_json::from_str(&r).ok()),
        error: r.get(9)?,
        created_ms: r.get(10)?,
        started_ms: r.get(11)?,
        finished_ms: r.get(12)?,
        owner: r.get(13)?,
    })
}

// ── The queue ───────────────────────────────────────────────────────────────

type Hook = Box<dyn Fn() + Send + Sync>;

struct Live {
    job: Arc<Mutex<Job>>,
    cancelled: Arc<AtomicBool>,
    hooks: Arc<Mutex<Vec<Hook>>>,
}

pub struct Jobs {
    store: JobStore,
    owner: String,
    live: Mutex<HashMap<String, Live>>,
    running: Mutex<usize>,
    freed: Condvar,
    /// Queued jobs in the order they came: a job runs when it is first in line and a slot is free.
    line: Mutex<Vec<String>>,
    listener: Mutex<Option<Arc<dyn Fn(&Job) + Send + Sync>>>,
}

/// What a job's work sees: its progress, its log, whether it was stopped.
pub struct Context {
    jobs: Arc<Jobs>,
    job: Arc<Mutex<Job>>,
    cancelled: Arc<AtomicBool>,
    hooks: Arc<Mutex<Vec<Hook>>>,
    saved: Mutex<Instant>,
}

impl Context {
    /// Progress (0–100 when known) and what is happening. Saved at most four times a second.
    pub fn progress(&self, percent: Option<f64>, stage: impl Into<String>) {
        {
            let mut job = self.job.lock().unwrap_or_else(|e| e.into_inner());
            job.percent = percent.map(|p| p.clamp(0.0, 100.0));
            job.stage = Some(stage.into());
        }
        let mut saved = self.saved.lock().unwrap_or_else(|e| e.into_inner());
        if saved.elapsed() >= Duration::from_millis(250) {
            *saved = Instant::now();
            drop(saved);
            self.jobs.changed(&self.job);
        }
    }

    pub fn log(&self, line: impl Into<String>) {
        {
            let mut job = self.job.lock().unwrap_or_else(|e| e.into_inner());
            job.log.push(line.into());
            let extra = job.log.len().saturating_sub(LOG_LINES);
            job.log.drain(..extra);
        }
        self.jobs.changed(&self.job);
    }

    pub fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// `Err(STOPPED)` once the job was stopped: work returns it with `?`.
    pub fn check(&self) -> Result<(), String> {
        if self.cancelled() {
            Err(STOPPED.into())
        } else {
            Ok(())
        }
    }

    /// Something to call when the job is stopped (at once, if it already was).
    pub fn on_cancel(&self, hook: impl Fn() + Send + Sync + 'static) {
        if self.cancelled() {
            hook();
        } else {
            self.hooks.lock().unwrap_or_else(|e| e.into_inner()).push(Box::new(hook));
        }
    }
}

impl Jobs {
    pub fn new(store: JobStore) -> Arc<Jobs> {
        Arc::new(Jobs {
            store,
            owner: this_owner(),
            live: Mutex::new(HashMap::new()),
            running: Mutex::new(0),
            freed: Condvar::new(),
            line: Mutex::new(Vec::new()),
            listener: Mutex::new(None),
        })
    }

    /// The app's queue on `<DLWAY home>/jobs.db`; an in-memory store when that cannot be opened.
    pub fn open_default() -> Arc<Jobs> {
        let store = JobStore::open(&JobStore::default_path()).or_else(|error| {
            tracing::warn!("{error}; jobs are kept in memory for this session");
            JobStore::open(Path::new(":memory:"))
        });
        Jobs::new(store.expect("an in-memory job store opens"))
    }

    pub fn store(&self) -> &JobStore {
        &self.store
    }

    /// Called with a job each time it changes (the app sends it to the windows).
    pub fn set_listener(&self, listener: impl Fn(&Job) + Send + Sync + 'static) {
        *self.listener.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(listener));
    }

    fn changed(&self, job: &Arc<Mutex<Job>>) {
        let snapshot = job.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Err(error) = self.store.save(&snapshot) {
            tracing::warn!("{error}");
        }
        let listener = self.listener.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(listener) = listener {
            listener(&snapshot);
        }
    }

    /// Queues `work` and returns at once; `done` gets its outcome. The job's result is `work`'s value as JSON.
    pub fn submit<T, F>(self: &Arc<Self>, kind: &str, title: &str, project: Option<&Path>, work: F) -> (String, std::sync::mpsc::Receiver<Result<T, String>>)
    where
        T: serde::Serialize + Send + 'static,
        F: FnOnce(&Context) -> Result<T, String> + Send + 'static,
    {
        let id = uuid::Uuid::new_v4().to_string();
        let job = Arc::new(Mutex::new(Job {
            id: id.clone(),
            kind: kind.into(),
            title: title.into(),
            project: project.map(|p| p.to_string_lossy().to_string()),
            state: JobState::Queued,
            percent: None,
            stage: None,
            log: Vec::new(),
            result: None,
            error: None,
            created_ms: now_ms(),
            started_ms: None,
            finished_ms: None,
            owner: self.owner.clone(),
        }));
        let cancelled = Arc::new(AtomicBool::new(false));
        let hooks: Arc<Mutex<Vec<Hook>>> = Arc::new(Mutex::new(Vec::new()));
        self.live.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), Live { job: job.clone(), cancelled: cancelled.clone(), hooks: hooks.clone() });
        self.line.lock().unwrap_or_else(|e| e.into_inner()).push(id.clone());
        self.changed(&job);
        let (sender, receiver) = std::sync::mpsc::channel();
        let jobs = self.clone();
        let job_id = id.clone();
        std::thread::spawn(move || {
            let outcome = jobs.run_when_free(&job_id, &job, &cancelled, &hooks, work);
            let _ = sender.send(outcome);
        });
        (id, receiver)
    }

    /// `submit`, then waits for the outcome (call it off the async runtime).
    pub fn run<T, F>(self: &Arc<Self>, kind: &str, title: &str, project: Option<&Path>, work: F) -> Result<T, String>
    where
        T: serde::Serialize + Send + 'static,
        F: FnOnce(&Context) -> Result<T, String> + Send + 'static,
    {
        let (_, done) = self.submit(kind, title, project, work);
        done.recv().map_err(|_| "The job ended without an answer.".to_string())?
    }

    fn run_when_free<T, F>(self: &Arc<Self>, id: &str, job: &Arc<Mutex<Job>>, cancelled: &Arc<AtomicBool>, hooks: &Arc<Mutex<Vec<Hook>>>, work: F) -> Result<T, String>
    where
        T: serde::Serialize,
        F: FnOnce(&Context) -> Result<T, String>,
    {
        // Wait for a free slot and our turn, or for a stop.
        {
            let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if cancelled.load(Ordering::SeqCst) {
                    break;
                }
                let first = self.line.lock().unwrap_or_else(|e| e.into_inner()).first().is_some_and(|f| f == id);
                if *running < RUNNING_AT_ONCE && first {
                    *running += 1;
                    break;
                }
                running = self.freed.wait_timeout(running, Duration::from_millis(200)).unwrap_or_else(|e| e.into_inner()).0;
            }
        }
        self.line.lock().unwrap_or_else(|e| e.into_inner()).retain(|queued| queued != id);
        self.freed.notify_all();
        let outcome = if cancelled.load(Ordering::SeqCst) {
            Err(STOPPED.to_string())
        } else {
            {
                let mut job = job.lock().unwrap_or_else(|e| e.into_inner());
                job.state = JobState::Running;
                job.started_ms = Some(now_ms());
            }
            self.changed(job);
            let context = Context { jobs: self.clone(), job: job.clone(), cancelled: cancelled.clone(), hooks: hooks.clone(), saved: Mutex::new(Instant::now()) };
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&context))).unwrap_or_else(|_| Err("The job failed unexpectedly.".into()));
            *self.running.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
            self.freed.notify_all();
            outcome
        };
        {
            let mut job = job.lock().unwrap_or_else(|e| e.into_inner());
            job.finished_ms = Some(now_ms());
            match &outcome {
                Ok(value) => {
                    job.state = JobState::Succeeded;
                    job.percent = Some(100.0);
                    job.result = serde_json::to_value(value).ok();
                }
                Err(_) if cancelled.load(Ordering::SeqCst) => {
                    job.state = JobState::Cancelled;
                    job.error = Some(STOPPED.into());
                }
                Err(error) => {
                    job.state = JobState::Failed;
                    job.error = Some(error.clone());
                }
            }
        }
        self.changed(job);
        self.live.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        if let Err(error) = self.store.clear_finished(KEPT) {
            tracing::warn!("{error}");
        }
        outcome
    }

    /// Stops a queued or running job of this process. False when there is no such job.
    pub fn cancel(&self, id: &str) -> bool {
        let live = self.live.lock().unwrap_or_else(|e| e.into_inner());
        let Some(live) = live.get(id) else { return false };
        live.cancelled.store(true, Ordering::SeqCst);
        let hooks = std::mem::take(&mut *live.hooks.lock().unwrap_or_else(|e| e.into_inner()));
        let stage = live.job.lock().map(|mut j| {
            j.stage = Some("Stopping…".into());
            j.clone()
        });
        drop(live);
        for hook in hooks {
            hook();
        }
        if let Ok(job) = stage {
            let _ = self.store.save(&job);
        }
        self.freed.notify_all();
        true
    }

    /// The jobs of this process as they are now, then the store's other jobs (other processes' and finished ones),
    /// newest first.
    pub fn list(&self, limit: usize) -> Vec<Job> {
        let mut jobs: Vec<Job> = self.live.lock().unwrap_or_else(|e| e.into_inner()).values().map(|l| l.job.lock().unwrap_or_else(|e| e.into_inner()).clone()).collect();
        let ids: std::collections::HashSet<String> = jobs.iter().map(|j| j.id.clone()).collect();
        jobs.extend(self.store.list(limit).unwrap_or_default().into_iter().filter(|j| !ids.contains(&j.id)));
        jobs.sort_by(|a, b| b.created_ms.cmp(&a.created_ms));
        jobs.truncate(limit);
        jobs
    }

    pub fn clear_finished(&self) -> Result<(), String> {
        self.store.clear_finished(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue() -> (Arc<Jobs>, PathBuf) {
        let path = std::env::temp_dir().join(format!("dlway-jobs-{}.db", uuid::Uuid::new_v4()));
        (Jobs::new(JobStore::open(&path).unwrap()), path)
    }

    #[test]
    fn a_job_runs_and_keeps_its_result_progress_and_log() {
        let (jobs, path) = queue();
        let value = jobs
            .run("test", "Adding", None, |ctx| {
                ctx.progress(Some(50.0), "half way");
                ctx.log("first line");
                Ok(2 + 2)
            })
            .unwrap();
        assert_eq!(value, 4);
        let stored = &jobs.store().list(10).unwrap()[0];
        assert_eq!(stored.state, JobState::Succeeded);
        assert_eq!(stored.result, Some(serde_json::json!(4)));
        assert_eq!(stored.log, vec!["first line".to_string()]);
        assert_eq!(stored.percent, Some(100.0));
        let failed = jobs.run::<(), _>("test", "Failing", None, |_| Err("no luck".into()));
        assert_eq!(failed.unwrap_err(), "no luck");
        assert_eq!(jobs.list(10)[0].state, JobState::Failed);
        drop(jobs);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_running_job_is_stopped_and_its_hook_called() {
        let (jobs, path) = queue();
        let hooked = Arc::new(AtomicBool::new(false));
        let seen = hooked.clone();
        let (id, done) = jobs.submit("test", "Waiting", None, move |ctx| {
            ctx.on_cancel(move || seen.store(true, Ordering::SeqCst));
            loop {
                ctx.check()?;
                std::thread::sleep(Duration::from_millis(10));
            }
            #[allow(unreachable_code)]
            Ok(())
        });
        while jobs.list(10).iter().find(|j| j.id == id).map(|j| j.state) != Some(JobState::Running) {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(jobs.cancel(&id));
        assert_eq!(done.recv().unwrap().unwrap_err(), STOPPED);
        assert!(hooked.load(Ordering::SeqCst));
        assert_eq!(jobs.store().get(&id).unwrap().unwrap().state, JobState::Cancelled);
        assert!(!jobs.cancel(&id));
        drop(jobs);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn jobs_wait_their_turn_and_a_queued_one_can_be_stopped() {
        let (jobs, path) = queue();
        let gate = Arc::new(AtomicBool::new(false));
        let mut blockers = Vec::new();
        for _ in 0..RUNNING_AT_ONCE {
            let gate = gate.clone();
            blockers.push(jobs.submit("test", "Blocking", None, move |_| {
                while !gate.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Ok(())
            }));
        }
        let (waiting, waiting_done) = jobs.submit("test", "Waiting", None, |_| Ok(1));
        let (stopped, stopped_done) = jobs.submit("test", "Stopped while queued", None, |_| Ok(2));
        std::thread::sleep(Duration::from_millis(100));
        let states: HashMap<String, JobState> = jobs.list(10).into_iter().map(|j| (j.id, j.state)).collect();
        assert_eq!(states[&waiting], JobState::Queued);
        assert!(jobs.cancel(&stopped));
        assert_eq!(stopped_done.recv().unwrap().unwrap_err(), STOPPED);
        gate.store(true, Ordering::SeqCst);
        assert_eq!(waiting_done.recv().unwrap().unwrap(), 1);
        for (_, done) in blockers {
            done.recv().unwrap().unwrap();
        }
        assert_eq!(jobs.store().get(&stopped).unwrap().unwrap().state, JobState::Cancelled);
        drop(jobs);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_job_left_running_by_a_process_that_has_gone_is_interrupted() {
        let path = std::env::temp_dir().join(format!("dlway-jobs-{}.db", uuid::Uuid::new_v4()));
        let store = JobStore::open(&path).unwrap();
        let mut job = Job {
            id: "gone".into(),
            kind: "test".into(),
            title: "Left running".into(),
            project: None,
            state: JobState::Running,
            percent: Some(40.0),
            stage: None,
            log: Vec::new(),
            result: None,
            error: None,
            created_ms: now_ms(),
            started_ms: Some(now_ms()),
            finished_ms: None,
            owner: "4294967294:1".into(),
        };
        store.save(&job).unwrap();
        job.id = "alive".into();
        job.owner = this_owner();
        store.save(&job).unwrap();
        drop(store);
        let store = JobStore::open(&path).unwrap();
        assert_eq!(store.get("gone").unwrap().unwrap().state, JobState::Interrupted);
        assert_eq!(store.get("alive").unwrap().unwrap().state, JobState::Running);
        drop(store);
        let _ = std::fs::remove_file(path);
    }
}
