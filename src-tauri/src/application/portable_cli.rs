//! `dlway`, the command line (docs/mvs/07-proposal-alignment.md §3: `dlway train <project> --device cuda:0`).
//!
//! It trains a DLWAY project's design with the portable runner, as Train on GPU does in the app: the same run folder
//! (`domain::portable::prepare_run`), the same Python (the project's environment first), the same record in
//! `dlway.json` when the run ends. It prints the runner's epochs from `events.jsonl` while it trains, and what the runner
//! writes goes to the terminal and to the run's `desktop.log`. Ctrl+C asks the run to stop after the current batch; the
//! runner then writes its weights and `run.json` as stopped.
//!
//! Running it is the person's own act on a folder they name, like `python train.py`, so it does not ask for the IDE's
//! folder trust; it says which Python runs and which file.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use crate::domain::portable;

const USAGE: &str = "DLWAY command line

Usage:
  dlway train <project folder> [--design <id or name>] [--device auto|cpu|cuda|cuda:<n>|mps] [--python <path>]
  dlway train <project folder> --resume <run id>
  dlway runs <project folder>
  dlway run-pipeline <project folder> <pipeline name or id> [--file <file in the folder>]
  dlway pipelines <project folder>
  dlway --version

train   Trains the project's design (the first one, or --design) with PyTorch, in a new run under dlway/runs/.
        --device cuda:1 picks the second graphics card. Without --device: the card when there is one, unless
        Settings → Hardware Acceleration says CPU only. Python: --python, else the project's environment
        (DLWAY: Manage Python), else DLWAY_PYTHON, else .venv/venv in the folder, else one on PATH.
runs    Lists the project's runs, newest first.
run-pipeline
        Runs a published pipeline of the folder without the app, from the plan DLWAY keeps of it
        (.dlway/pipelines/<id>/native.json): its steps are printed, the files it saves are listed, and the run shows
        in the app's Jobs panel. Exit code 1, with the reason, when the pipeline has no plan or a step needs the
        Studio. Ctrl+C stops it. A pipeline that reads the file that arrived runs for the file given with --file.
pipelines
        Lists the folder's pipelines that run-pipeline can run, and why the others cannot.
";

/// Runs the command line with its arguments (without the program name) and gives the exit code.
pub fn run(args: Vec<String>) -> i32 {
    let outcome = match args.first().map(String::as_str) {
        None | Some("-h" | "--help" | "help") => {
            print!("{USAGE}");
            Ok(0)
        }
        Some("-V" | "--version" | "version") => {
            println!("dlway {}", env!("CARGO_PKG_VERSION"));
            Ok(0)
        }
        Some("train") => parse_train(&args[1..]).and_then(|options| train(&options)),
        Some("runs") => match args.get(1) {
            Some(folder) if args.len() == 2 => runs(Path::new(folder)),
            _ => Err("Usage: dlway runs <project folder>".to_string()),
        },
        Some("run-pipeline") => match &args[1..] {
            [folder, pipeline] => Ok(run_pipeline(Path::new(folder), pipeline, None)),
            [folder, pipeline, flag, file] if flag == "--file" => Ok(run_pipeline(Path::new(folder), pipeline, Some(file))),
            _ => Err("Usage: dlway run-pipeline <project folder> <pipeline name or id> [--file <file in the folder>]".to_string()),
        },
        Some("pipelines") => match &args[1..] {
            [folder] => Ok(pipelines(Path::new(folder))),
            _ => Err("Usage: dlway pipelines <project folder>".to_string()),
        },
        Some(other) => Err(format!("Unknown command \"{other}\". Try: dlway --help")),
    };
    match outcome {
        Ok(code) => code,
        Err(message) => {
            eprintln!("dlway: {message}");
            2
        }
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct TrainOptions {
    pub folder: PathBuf,
    pub design: Option<String>,
    /// What the runner is given: auto, cpu, cuda or mps.
    pub device: Option<String>,
    /// From `cuda:<n>`: the card, as `CUDA_VISIBLE_DEVICES`.
    pub gpu: Option<u32>,
    pub python: Option<String>,
    pub resume: Option<String>,
}

pub fn parse_train(args: &[String]) -> Result<TrainOptions, String> {
    let mut options = TrainOptions::default();
    let mut folder = None;
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        let (flag, inline) = match arg.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f, Some(v.to_string())),
            _ => (arg, None),
        };
        let mut value = || -> Result<String, String> {
            if let Some(v) = inline.clone() {
                return Ok(v);
            }
            i += 1;
            args.get(i).cloned().ok_or_else(|| format!("{flag} needs a value."))
        };
        match flag {
            "--design" => options.design = Some(value()?),
            "--python" => options.python = Some(value()?),
            "--resume" => options.resume = Some(value()?),
            "--device" => {
                let device = value()?.to_ascii_lowercase();
                if let Some(index) = device.strip_prefix("cuda:") {
                    options.gpu = Some(index.parse().map_err(|_| format!("\"{device}\" is not a card: use cuda:0, cuda:1, …"))?);
                    options.device = Some("cuda".into());
                } else if matches!(device.as_str(), "auto" | "cpu" | "cuda" | "mps") {
                    options.device = Some(device);
                } else {
                    return Err(format!("The device must be auto, cpu, cuda, cuda:<n> or mps, not \"{device}\"."));
                }
            }
            _ if flag.starts_with('-') => return Err(format!("Unknown option {flag}. Try: dlway --help")),
            _ if folder.is_none() => folder = Some(PathBuf::from(arg)),
            _ => return Err(format!("One project folder at a time (\"{arg}\" is extra).")),
        }
        i += 1;
    }
    options.folder = folder.ok_or("Name the project folder: dlway train <project folder>")?;
    Ok(options)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn project_root(folder: &Path) -> Result<PathBuf, String> {
    if !folder.is_dir() {
        return Err(format!("{} is not a folder.", folder.display()));
    }
    let root = folder.canonicalize().map_err(|e| e.to_string())?;
    // `canonicalize` gives `\\?\C:\…` on Windows, which some Python tools do not take.
    let text = root.display().to_string();
    Ok(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text)))
}

/// The design a name or id stands for (the slug the Studio shows, or its id).
fn design_id(root: &Path, wanted: Option<&str>) -> Result<Option<String>, String> {
    let Some(wanted) = wanted else { return Ok(None) };
    let index = portable::read_index(root)?;
    let designs = index.get("designs").and_then(Value::as_array).cloned().unwrap_or_default();
    designs
        .iter()
        .find(|d| d.get("id").and_then(Value::as_str) == Some(wanted) || d.get("slug").and_then(Value::as_str) == Some(wanted))
        .and_then(|d| d.get("id").and_then(Value::as_str).map(str::to_string))
        .map(Some)
        .ok_or_else(|| {
            let names: Vec<&str> = designs.iter().filter_map(|d| d.get("slug").and_then(Value::as_str)).collect();
            format!("The project has no design \"{wanted}\". Its designs: {}.", if names.is_empty() { "none".to_string() } else { names.join(", ") })
        })
}

fn train(options: &TrainOptions) -> Result<i32, String> {
    let root = project_root(&options.folder)?;
    let python = crate::application::commands::portable::project_python(&root, options.python.as_deref())?;
    let design = design_id(&root, options.design.as_deref())?;
    let prepared = match options.resume.as_deref() {
        Some(id) => {
            if !portable::is_safe_id(id) || !root.join("dlway/runs").join(id).join("checkpoint.pt").is_file() {
                return Err(format!("Run \"{id}\" has no checkpoint to resume from."));
            }
            let index = portable::read_index(&root)?;
            let designs = index.get("designs").and_then(Value::as_array).cloned().unwrap_or_default();
            let found = designs
                .iter()
                .find(|d| design.as_deref().map(|want| d.get("id").and_then(Value::as_str) == Some(want)).unwrap_or(true))
                .ok_or("The project has no design.")?;
            let path = found.get("path").and_then(Value::as_str).unwrap_or_default();
            portable::PreparedRun {
                run_id: id.to_string(),
                design_slug: found.get("slug").and_then(Value::as_str).unwrap_or_default().to_string(),
                run_path: format!("dlway/runs/{id}"),
                train_script: format!("{path}/pytorch/runner/train.py"),
                reused: true,
            }
        }
        None => portable::prepare_run(&root, design.as_deref(), None, now_ms())?,
    };
    let cpu_only = crate::domain::pyenv::accel::read_choice(&crate::domain::studio::dlway_home()) == crate::domain::pyenv::accel::Acceleration::CpuOnly;
    let device = options.device.clone().unwrap_or_else(|| if cpu_only { "cpu".into() } else { "auto".into() });

    let run_dir = root.join("dlway").join("runs").join(&prepared.run_id);
    let mut args = vec![prepared.train_script.clone(), "--run".to_string(), prepared.run_path.clone(), "--device".to_string(), device.clone()];
    if options.resume.is_some() {
        args.push("--resume".to_string());
    }
    println!("Project  {}", root.display());
    println!("Design   {}", prepared.design_slug);
    println!("Run      {} ({})", prepared.run_id, if options.resume.is_some() { "resumed" } else { "new" });
    println!("Device   {device}{}", options.gpu.map(|g| format!(" (card {g})")).unwrap_or_default());
    println!("Python   {python}");
    println!("Command  {} {}", python, args.join(" "));
    println!();

    let mut command = Command::new(&python);
    command.args(&args).current_dir(&root).env("PYTHONUNBUFFERED", "1").env("PYTHONIOENCODING", "utf-8");
    if let Some(gpu) = options.gpu {
        command.env("CUDA_VISIBLE_DEVICES", gpu.to_string());
    }
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|e| format!("Could not start {python}: {e}"))?;
    // From here Ctrl+C is the runner's to handle (it stops after the batch and writes run.json); this process waits
    // for it so the run is recorded.
    ignore_interrupts();

    let log = std::fs::OpenOptions::new().create(true).append(true).open(run_dir.join("desktop.log")).ok();
    let log = Arc::new(std::sync::Mutex::new(log));
    let mut copies = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        copies.push(copy_out(stdout, false, log.clone()));
    }
    if let Some(stderr) = child.stderr.take() {
        copies.push(copy_out(stderr, true, log.clone()));
    }
    let done = Arc::new(AtomicBool::new(false));
    let progress = {
        let (events, done) = (run_dir.join("events.jsonl"), done.clone());
        std::thread::spawn(move || follow_events(&events, &done))
    };

    let status = child.wait().map_err(|e| e.to_string())?;
    for copy in copies {
        let _ = copy.join();
    }
    done.store(true, Ordering::SeqCst);
    let _ = progress.join();

    let recorded = portable::record_run(&root, &prepared.run_id, now_ms()).unwrap_or(false);
    let code = status.code().unwrap_or(1);
    println!();
    match portable::scan_runs(&root, now_ms()).into_iter().find(|r| r.id == prepared.run_id) {
        Some(run) if run.state == "finished" => {
            println!("Run {} {}{}.", run.id, run.status.as_deref().unwrap_or("finished"), run.note.map(|n| format!(": {n}")).unwrap_or_default());
            if let Some(ms) = run.duration_ms {
                println!("Took {:.1} s on {}.", ms / 1000.0, run.device.as_deref().unwrap_or("?"));
            }
        }
        _ => println!("The runner ended with exit code {code} without writing run.json."),
    }
    if recorded {
        println!("Recorded in dlway.json; the Studio lists it with the project's runs.");
    }
    Ok(code)
}

fn copy_out<R: Read + Send + 'static>(mut from: R, error: bool, log: Arc<std::sync::Mutex<Option<std::fs::File>>>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        loop {
            let n = match from.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            if error {
                let _ = std::io::stderr().write_all(&buffer[..n]);
            } else {
                let _ = std::io::stdout().write_all(&buffer[..n]);
                let _ = std::io::stdout().flush();
            }
            if let Ok(mut file) = log.lock() {
                if let Some(file) = file.as_mut() {
                    let _ = file.write_all(&buffer[..n]);
                }
            }
        }
    })
}

/// Prints the run's progress from its event log as the runner writes it.
fn follow_events(file: &Path, done: &AtomicBool) {
    let mut offset = 0;
    loop {
        let finished = done.load(Ordering::SeqCst);
        if let Ok((events, next)) = portable::tail_events(file, offset) {
            offset = next;
            for event in events {
                if let Some(line) = describe_event(&event) {
                    println!("{line}");
                }
            }
        }
        if finished {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

pub fn describe_event(event: &Value) -> Option<String> {
    let number = |key: &str| event.get(key).and_then(Value::as_f64);
    match event.get("kind").and_then(Value::as_str)? {
        "started" => {
            let name = event.pointer("/hardware/name").and_then(Value::as_str);
            let device = event.get("device").and_then(Value::as_str).unwrap_or("?");
            Some(format!("Started on {}{}{}", device, name.map(|n| format!(" ({n})")).unwrap_or_default(), if event.get("resumed").and_then(Value::as_bool) == Some(true) { ", resumed" } else { "" }))
        }
        "epoch" => {
            let mut line = format!("Epoch {}/{}", event.get("epoch").and_then(Value::as_u64)?, event.get("totalEpochs").and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_else(|| "?".into()));
            for (key, label) in [("loss", "loss"), ("valLoss", "val loss"), ("accuracy", "accuracy"), ("valAccuracy", "val accuracy")] {
                if let Some(v) = number(key) {
                    line.push_str(&format!("  {label} {v:.4}"));
                }
            }
            Some(line)
        }
        "warning" => event.get("message").and_then(Value::as_str).map(|m| format!("Note: {m}")),
        "checkpoint" => None,
        "completed" => Some(format!("Finished: {}{}", event.get("status").and_then(Value::as_str).unwrap_or("completed"), if event.get("stoppedEarly").and_then(Value::as_bool) == Some(true) { " (stopped early)" } else { "" })),
        "failed" => Some(format!("Failed: {}", event.pointer("/error/message").or_else(|| event.get("message")).and_then(Value::as_str).unwrap_or("see the messages above"))),
        _ => None,
    }
}

fn runs(folder: &Path) -> Result<i32, String> {
    let root = project_root(folder)?;
    portable::read_index(&root)?;
    let runs = portable::scan_runs(&root, now_ms());
    if runs.is_empty() {
        println!("No runs yet. Start one with: dlway train {}", folder.display());
        return Ok(0);
    }
    for run in runs {
        let status = run.status.clone().unwrap_or_else(|| run.state.clone());
        let mut line = format!("{}  {:<10}", run.id, status);
        if let (Some(done), Some(total)) = (run.epochs_done, run.total_epochs) {
            line.push_str(&format!("  epoch {done}/{total}"));
        }
        if let Some(device) = &run.device {
            line.push_str(&format!("  {device}"));
        }
        if let Some(v) = run.val_accuracy.or(run.accuracy) {
            line.push_str(&format!("  accuracy {v:.4}"));
        }
        if run.can_resume {
            line.push_str("  (can resume)");
        }
        println!("{line}");
    }
    Ok(0)
}

/// Where the command line is: beside the app in a build folder, or in the app's resources (`binaries/cli/`) once
/// installed (Windows next to the program, Linux packages under `lib/<product>/`).
/// The project folder named on the command line, as a full path; a sentence when it is not a folder.
fn pipeline_folder(folder: &Path) -> Result<PathBuf, String> {
    let full = std::fs::canonicalize(folder).map_err(|_| format!("{} is not a folder.", folder.display()))?;
    if !full.is_dir() {
        return Err(format!("{} is not a folder.", folder.display()));
    }
    // Without the `\\?\` prefix Windows adds, so paths print as the person typed them.
    Ok(PathBuf::from(full.to_string_lossy().trim_start_matches(r"\\?\").to_string()))
}

/// The file a person gives with `--file`, as the plan holds it: its path from the project folder, with `/` between the names. The folder's own
/// full path is accepted too; a file outside the folder is refused (a plan reads and writes inside it).
fn file_in_folder(root: &Path, file: &str) -> Result<String, String> {
    let given = Path::new(file);
    let relative = if given.is_absolute() {
        given.strip_prefix(root).map_err(|_| format!("{file} is not inside {}. Give a file of the project folder.", root.display()))?.to_path_buf()
    } else {
        given.to_path_buf()
    };
    Ok(relative.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"))
}

/// Set by Ctrl+C while a pipeline runs; a watcher stops the run's job.
static STOP_ASKED: AtomicBool = AtomicBool::new(false);

/// `dlway run-pipeline`: 0 when the run saved its files, 1 with a sentence otherwise.
fn run_pipeline(folder: &Path, wanted: &str, file: Option<&str>) -> i32 {
    use crate::domain::pipelines::{plan, run};
    let started = std::time::Instant::now();
    let outcome = (|| -> Result<run::Report, String> {
        let root = pipeline_folder(folder)?;
        let plan = plan::find(&root, wanted)?;
        if let Some(blocked) = &plan.blocked {
            return Err(run::blocked_sentence(&plan, blocked));
        }
        println!("Running \"{}\" (revision {}, {} steps) in {}", plan.name, plan.revision_number, plan.steps.len(), root.display());
        let jobs = crate::domain::jobs::Jobs::open_default();
        let imports = crate::domain::studio::dlway_home().join("cache").join("imports");
        stop_on_interrupt();
        let finished = Arc::new(AtomicBool::new(false));
        let watcher_jobs = jobs.clone();
        let watcher_finished = finished.clone();
        // A file given as the folder names it (relative) or by its full path: the plan holds paths inside the folder.
        let file = file.map(|f| file_in_folder(&root, f)).transpose()?;
        let report = run::run_as_job_for(&jobs, &root, &plan.pipeline_id, &imports, file.as_deref(), |line| println!("{line}"), |id| {
            let id = id.to_owned();
            std::thread::spawn(move || {
                while !watcher_finished.load(Ordering::SeqCst) {
                    if STOP_ASKED.load(Ordering::SeqCst) {
                        watcher_jobs.cancel(&id);
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            });
        });
        finished.store(true, Ordering::SeqCst);
        report
    })();
    match outcome {
        Ok(report) => {
            println!("Done in {:.1} s: {} file{} saved.", started.elapsed().as_secs_f64(), report.files.len(), if report.files.len() == 1 { "" } else { "s" });
            0
        }
        Err(error) => {
            eprintln!("dlway: {}", if error == crate::domain::jobs::STOPPED { "Stopped. Nothing more was saved.".to_string() } else { error });
            1
        }
    }
}

/// When a plan was last written, as "2026-12-06 14:30 UTC" (its `loweredAt`, in milliseconds); empty when it has none.
fn written_at(lowered_at: i64) -> String {
    chrono::DateTime::from_timestamp_millis(lowered_at).filter(|_| lowered_at > 0).map(|t| t.format("%Y-%m-%d %H:%M UTC").to_string()).unwrap_or_default()
}

/// `dlway pipelines`: the folder's plans, those that run and those that cannot (with the step and the reason). Each line starts with the plan's id, the name
/// is in quotes, and the time it was last written tells a stale plan from a live one when two share a name.
fn pipelines(folder: &Path) -> i32 {
    use crate::domain::pipelines::{plan, run};
    let root = match pipeline_folder(folder) {
        Ok(root) => root,
        Err(error) => {
            eprintln!("dlway: {error}");
            return 1;
        }
    };
    let plans = plan::list(&root);
    if plans.is_empty() {
        println!("No pipeline of {} has a plan yet. A pipeline gets one when it is published in DLWAY with this folder open.", root.display());
        return 0;
    }
    for entry in plans {
        match entry {
            Ok(plan) => match &plan.blocked {
                None => println!("{}  \"{}\"  revision {}, {} steps, written {}", plan.pipeline_id, plan.name, plan.revision_number, plan.steps.len(), written_at(plan.lowered_at)),
                Some(blocked) => println!(
                    "{}  \"{}\"  written {}, cannot run here: {}",
                    plan.pipeline_id,
                    plan.name,
                    written_at(plan.lowered_at),
                    run::blocked_sentence(&plan, blocked).split_once(": ").map(|(_, why)| why.to_string()).unwrap_or_default()
                ),
            },
            Err(error) => println!("(unreadable) {error}"),
        }
    }
    0
}

#[cfg(windows)]
fn stop_on_interrupt() {
    use windows::Win32::Foundation::BOOL;
    use windows::Win32::System::Console::SetConsoleCtrlHandler;
    unsafe extern "system" fn asked(_kind: u32) -> BOOL {
        STOP_ASKED.store(true, Ordering::SeqCst);
        BOOL(1)
    }
    let _ = unsafe { SetConsoleCtrlHandler(Some(asked), true) };
}

#[cfg(unix)]
fn stop_on_interrupt() {
    extern "C" fn asked(_signal: libc::c_int) {
        STOP_ASKED.store(true, Ordering::SeqCst);
    }
    unsafe {
        libc::signal(libc::SIGINT, asked as extern "C" fn(libc::c_int) as libc::sighandler_t);
    }
}

#[cfg(not(any(windows, unix)))]
fn stop_on_interrupt() {}

pub fn cli_executable() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    let leaf = if cfg!(windows) { "dlway-cli.exe" } else { "dlway-cli" };
    let mut candidates = vec![dir.join(leaf), dir.join("binaries").join("cli").join(leaf), dir.join("resources").join("binaries").join("cli").join(leaf)];
    if let Some(parent) = dir.parent() {
        for product in ["DLWAY", "dlway"] {
            candidates.push(parent.join("lib").join(product).join("binaries").join("cli").join(leaf));
        }
    }
    candidates.into_iter().find(|c| c.is_file())
}

/// A folder holding a `dlway` command that starts the command line, for the IDE's terminals to put first on `PATH`
/// (`<DLWAY home>/bin`). `dlway.exe` is the app itself, so the terminal's `dlway` is this small script instead.
pub fn terminal_bin_dir() -> Option<PathBuf> {
    let cli = cli_executable()?;
    let dir = crate::domain::studio::dlway_home().join("bin");
    std::fs::create_dir_all(&dir).ok()?;
    let (name, text) = if cfg!(windows) {
        ("dlway.cmd", format!("@\"{}\" %*\r\n", cli.display()))
    } else {
        ("dlway", format!("#!/bin/sh\nexec \"{}\" \"$@\"\n", cli.display()))
    };
    let path = dir.join(name);
    if std::fs::read_to_string(&path).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&path, &text).ok()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).ok()?;
        }
    }
    Some(dir)
}

#[cfg(windows)]
fn ignore_interrupts() {
    use windows::Win32::System::Console::SetConsoleCtrlHandler;
    // Ignoring Ctrl+C is inherited by processes started later, not by the runner, which is already running.
    let _ = unsafe { SetConsoleCtrlHandler(None, true) };
}

#[cfg(unix)]
fn ignore_interrupts() {
    unsafe {
        libc::signal(libc::SIGINT, libc::SIG_IGN);
    }
}

#[cfg(not(any(windows, unix)))]
fn ignore_interrupts() {}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn train_takes_a_folder_a_device_and_a_card() {
        let options = parse_train(&args(&["proj", "--device", "cuda:1", "--design=my-model"])).unwrap();
        assert_eq!(options.folder, PathBuf::from("proj"));
        assert_eq!(options.device.as_deref(), Some("cuda"));
        assert_eq!(options.gpu, Some(1));
        assert_eq!(options.design.as_deref(), Some("my-model"));
        assert_eq!(parse_train(&args(&["proj", "--device", "CPU"])).unwrap().device.as_deref(), Some("cpu"));
    }

    #[test]
    fn train_refuses_what_the_runner_would_not_take() {
        assert!(parse_train(&args(&["proj", "--device", "tpu"])).is_err());
        assert!(parse_train(&args(&["proj", "--device", "cuda:x"])).is_err());
        assert!(parse_train(&args(&["--device", "cpu"])).is_err());
        assert!(parse_train(&args(&["a", "b"])).is_err());
        assert!(parse_train(&args(&["proj", "--epochs", "3"])).is_err());
        assert!(parse_train(&args(&["proj", "--design"])).is_err());
    }

    #[test]
    fn epochs_are_printed_with_their_numbers() {
        let event: Value = serde_json::json!({"kind": "epoch", "epoch": 3, "totalEpochs": 10, "loss": 0.5, "valAccuracy": 0.9});
        assert_eq!(describe_event(&event).unwrap(), "Epoch 3/10  loss 0.5000  val accuracy 0.9000");
        assert_eq!(describe_event(&serde_json::json!({"kind": "memory"})), None);
    }

    #[test]
    fn unknown_commands_and_help() {
        assert_eq!(run(args(&["--help"])), 0);
        assert_eq!(run(args(&["frobnicate"])), 2);
        assert_eq!(run(args(&["runs"])), 2);
        assert_eq!(run(args(&["run-pipeline", "only-a-folder"])), 2);
    }

    #[test]
    fn run_pipeline_says_why_with_exit_code_1_when_there_is_no_plan() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(run(args(&["run-pipeline", &root.path().to_string_lossy(), "Weekly export"])), 1);
        assert_eq!(run(args(&["run-pipeline", &root.path().join("missing").to_string_lossy(), "x"])), 1);
        assert_eq!(run(args(&["pipelines", &root.path().to_string_lossy()])), 0);
    }

    #[test]
    fn a_file_given_to_run_pipeline_is_taken_from_the_project_folder() {
        let root = Path::new(if cfg!(windows) { r"C:\proj" } else { "/proj" });
        assert_eq!(file_in_folder(root, "incoming/a.csv").unwrap(), "incoming/a.csv");
        assert_eq!(file_in_folder(root, r"incoming\a.csv").unwrap(), if cfg!(windows) { "incoming/a.csv" } else { r"incoming\a.csv" });
        let inside = root.join("incoming").join("a.csv");
        assert_eq!(file_in_folder(root, &inside.to_string_lossy()).unwrap(), "incoming/a.csv");
        let outside = if cfg!(windows) { r"C:\elsewhere\a.csv" } else { "/elsewhere/a.csv" };
        assert!(file_in_folder(root, outside).unwrap_err().contains("is not inside"));
        // A usage line, not a run, for an unknown flag.
        assert_eq!(run(args(&["run-pipeline", "folder", "name", "--files", "a.csv"])), 2);
    }

    #[test]
    fn a_plan_says_when_it_was_written() {
        assert_eq!(written_at(0), "");
        assert_eq!(written_at(1_796_567_400_000), "2026-12-06 14:30 UTC");
    }
}
