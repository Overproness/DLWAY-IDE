//! Running a plan (docs/mvs/decisions.md D-26): each step's table is a DuckDB view (`"step_<id>"`) over the files it
//! reads or the views before it, and a save step writes one with `COPY` (or copies a stored file's bytes). Nothing is
//! held in memory beyond what DuckDB streams.
//!
//! The plan's SQL runs in a closed engine: it may read the files the plan names and write into the folders it saves
//! to, and nothing else (DuckDB's `enable_external_access = false` with `allowed_paths` and `allowed_directories`,
//! extensions neither installed nor loaded, the settings locked). A plan in a project folder is the project's own
//! work, as its pipelines are, but a plan copied in from elsewhere cannot reach past what it says it reads and writes.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use duckdb::Connection;
use serde::Serialize;

use super::plan::{self, Blocked, OnExisting, Plan, SaveFormat, Step};
use crate::domain::studio::formats;

/// A file a run wrote.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    /// Relative to the project folder, "/"-separated.
    pub path: String,
    pub bytes: u64,
    /// The rows written (none for a copied file).
    pub rows: Option<u64>,
    /// It replaced a file of that name.
    pub replaced: bool,
    /// A file of the name it was given is there, so it has a number.
    pub renamed: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub pipeline_id: String,
    pub name: String,
    pub revision_number: u32,
    pub files: Vec<Saved>,
    pub milliseconds: u64,
}

/// What the caller follows a run by.
pub struct Hooks<'h> {
    /// Called before each step with its number (from 1), the number of steps and its title. An error stops the run
    /// there (a job's stop).
    pub step: &'h mut dyn FnMut(usize, usize, &str) -> Result<(), String>,
    /// Hands over what interrupts the engine in the middle of a step.
    pub started: &'h mut dyn FnMut(Arc<duckdb::InterruptHandle>),
}

/// The sentence for a plan that cannot run.
pub fn blocked_sentence(plan: &Plan, blocked: &Blocked) -> String {
    let at = if blocked.step.is_empty() { String::new() } else { format!(" (step {})", blocked.step) };
    format!("{} cannot run without the Studio{at}: {}", plan.name, blocked.reason)
}

fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// A path with the computer's own separators (a plan's paths are "/"-separated).
fn native(path: &Path) -> PathBuf {
    path.components().collect()
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// `name (n).ext`, as `numberedName` in `lib/pipelines/portability/folderPath.ts`.
fn numbered(name: &str, n: u32) -> String {
    match name.rfind('.') {
        Some(dot) if dot > 0 => format!("{} ({n}){}", &name[..dot], &name[dot..]),
        _ => format!("{name} ({n})"),
    }
}

/// The columns of a view written as CSV, with numbers written as JavaScript writes them (`String(n)`), as the
/// Studio's CSV is: `7` rather than DuckDB's `7.0`, `NaN` and `Infinity`.
fn csv_columns(connection: &Connection, view: &str) -> Result<String, String> {
    let mut statement = connection.prepare(&format!("DESCRIBE SELECT * FROM {view}")).map_err(|e| e.to_string())?;
    let columns: Vec<(String, String)> = statement
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    Ok(columns
        .iter()
        .map(|(name, kind)| {
            let quoted = format!("\"{}\"", name.replace('"', "\"\""));
            let kind = kind.to_ascii_uppercase();
            if kind == "DOUBLE" || kind == "FLOAT" || kind.starts_with("DECIMAL") {
                let x = format!("CAST({quoted} AS DOUBLE)");
                format!(
                    "CASE WHEN isnan({x}) THEN 'NaN' WHEN isinf({x}) THEN CASE WHEN {x} > 0 THEN 'Infinity' ELSE '-Infinity' END \
                     WHEN {x} = trunc({x}) AND abs({x}) < 1e21 THEN CAST(CAST({x} AS HUGEINT) AS VARCHAR) ELSE CAST({x} AS VARCHAR) END AS {quoted}"
                )
            } else {
                quoted
            }
        })
        .collect::<Vec<_>>()
        .join(", "))
}

/// The name a save writes under, as `writeFileInto` picks it: whether it replaces a file, or is renamed.
fn target(folder: &Path, shown: &str, name: &str, on_existing: OnExisting) -> Result<(String, bool, bool), String> {
    if !folder.join(name).exists() {
        return Ok((name.to_owned(), false, false));
    }
    match on_existing {
        OnExisting::Fail => Err(format!("{shown}/{name} already exists, and this step is set to stop rather than replace or rename it.")),
        OnExisting::Replace => Ok((name.to_owned(), true, false)),
        OnExisting::Rename => {
            let mut n = 2;
            while folder.join(numbered(name, n)).exists() {
                n += 1;
            }
            Ok((numbered(name, n), false, true))
        }
    }
}

/// A pipeline's native run in progress, held while it runs (`.dlway/pipelines/<id>/native.lock`, naming the process):
/// one at a time per pipeline, whether the app or a terminal starts it. A lock left by a process that has gone is
/// taken over.
pub struct Lock(PathBuf);

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub fn lock(root: &Path, plan: &Plan) -> Result<Lock, String> {
    use std::io::Write;
    let folder = plan::pipeline_folder(root, &plan.pipeline_id)?;
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join("native.lock");
    let owner = crate::domain::jobs::this_owner();
    if let Some(Busy { by: "studio", pid, .. }) = busy(root, &plan.pipeline_id)? {
        return Err(format!("{} is being run by DLWAY now (process {pid}). Run it again when that one is done.", plan.name));
    }
    for _ in 0..2 {
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(owner.as_bytes()).map_err(|e| e.to_string())?;
                return Ok(Lock(path));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let holder = fs::read_to_string(&path).unwrap_or_default();
                if crate::domain::jobs::owner_alive(holder.trim(), &mut sysinfo::System::new()) {
                    let pid = holder.split(':').next().unwrap_or("?");
                    return Err(format!("{} is already running (process {pid}).", plan.name));
                }
                let _ = fs::remove_file(&path);
            }
            Err(e) => return Err(format!("{} could not be made: {e}", path.display())),
        }
    }
    Err(format!("{} could not be locked for its run.", plan.name))
}

/// Who runs a pipeline of the project now, when someone does: the native run's lock, or the Studio's (`frame.lock`, kept by the window while
/// one of its pipelines runs). A lock whose process has gone is not a run.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Busy {
    /// `native` (a run without the Studio: the clock, a trigger, a terminal) or `studio`.
    pub by: &'static str,
    pub pid: String,
    /// When it started, as far as the lock file says (epoch milliseconds).
    pub since: i64,
}

pub fn busy(root: &Path, pipeline_id: &str) -> Result<Option<Busy>, String> {
    let folder = plan::pipeline_folder(root, pipeline_id)?;
    let mut system = sysinfo::System::new();
    for (file, by) in [("native.lock", "native"), ("frame.lock", "studio")] {
        let path = folder.join(file);
        let Ok(holder) = fs::read_to_string(&path) else { continue };
        if !crate::domain::jobs::owner_alive(holder.trim(), &mut system) {
            continue;
        }
        let since = fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
        return Ok(Some(Busy { by, pid: holder.split(':').next().unwrap_or("?").to_owned(), since }));
    }
    Ok(None)
}

/// The Studio's marks of the pipelines it is running: `frame.lock` for each id of `running`, none for the others that have one.
/// Written by the window (the same process as the native clock, but a terminal's `dlway run-pipeline` is another one).
pub fn mark_studio_runs(root: &Path, running: &[String]) -> Result<(), String> {
    let owner = crate::domain::jobs::this_owner();
    let folders = root.join(".dlway").join("pipelines");
    if let Ok(entries) = fs::read_dir(&folders) {
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path().join("frame.lock");
            if path.is_file() && !running.contains(&id) && fs::read_to_string(&path).map(|h| h.trim() == owner).unwrap_or(false) {
                let _ = fs::remove_file(&path);
            }
        }
    }
    for id in running {
        let folder = plan::pipeline_folder(root, id)?;
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        fs::write(folder.join("frame.lock"), &owner).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Runs a plan of the project in `root`. `imports` is where a workbook, database, Arrow or NumPy file is read into
/// Parquet first (the cache the Data Hub's native reads use).
pub fn run(root: &Path, plan: &Plan, imports: &Path, hooks: Hooks) -> Result<Report, String> {
    let started = Instant::now();
    if let Some(blocked) = &plan.blocked {
        return Err(blocked_sentence(plan, blocked));
    }
    if plan.reads_trigger_file() {
        return Err(format!("{} reads the file that arrives in a folder, so it runs for a file: when one arrives, or when one is given (dlway run-pipeline <folder> <pipeline> --file <path>).", plan.name));
    }
    plan.check()?;

    // What the plan reads and where it writes, before anything runs: a missing file is told up front.
    let mut paths: Vec<PathBuf> = Vec::new();
    let mut folders: Vec<PathBuf> = vec![native(imports)];
    for step in &plan.steps {
        match step {
            Step::Read { file, title, .. } => {
                let full = native(&plan::resolve_file(root, file));
                if !full.is_file() {
                    return Err(format!("{title}: its file is no longer there ({}). Open the project in DLWAY so the plan is written again.", full.display()));
                }
                paths.push(full);
            }
            Step::Save { folder, source, title, .. } => {
                let segments = plan::folder_segments(folder)?;
                folders.push(native(&segments.iter().fold(root.to_path_buf(), |path, s| path.join(s))));
                if let Some(source) = source {
                    let full = native(&plan::resolve_file(root, source));
                    if !full.is_file() {
                        return Err(format!("{title}: the file to copy is no longer there ({}). Open the project in DLWAY so the plan is written again.", full.display()));
                    }
                }
            }
            Step::Sql { .. } => {}
        }
    }
    for folder in &folders {
        fs::create_dir_all(folder).map_err(|e| format!("{} could not be made: {e}", folder.display()))?;
    }

    let connection = Connection::open_in_memory().map_err(|e| e.to_string())?;
    let list = |items: &[PathBuf], folder: bool| {
        items
            .iter()
            .map(|p| {
                let mut s = text(p);
                if folder && !s.ends_with(std::path::MAIN_SEPARATOR) {
                    s.push(std::path::MAIN_SEPARATOR);
                }
                literal(&s)
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    connection
        .execute_batch(&format!(
            "SET temp_directory = {temp}; SET allowed_paths = [{paths}]; SET allowed_directories = [{folders}]; \
             SET autoinstall_known_extensions = false; SET autoload_known_extensions = false; \
             SET enable_external_access = false; SET lock_configuration = true;",
            temp = literal(&text(&native(imports).join("spill"))),
            paths = list(&paths, false),
            folders = list(&folders, true),
        ))
        .map_err(|e| format!("The engine could not be closed off for the plan: {e}"))?;
    (hooks.started)(connection.interrupt_handle());

    let total = plan.steps.len();
    let mut files = Vec::new();
    let mut partial: Option<PathBuf> = None;
    let outcome = (|| -> Result<(), String> {
        for (index, step) in plan.steps.iter().enumerate() {
            (hooks.step)(index + 1, total, step.title())?;
            let view = plan::view(step.id());
            match step {
                Step::Read { file, format, reader, time_zone, title, .. } => {
                    let full = native(&plan::resolve_file(root, file));
                    let from = match reader {
                        Some(reader) => reader.replace(plan::FILE_PLACEHOLDER, &literal(&text(&full))),
                        None => {
                            // As the Data Hub's readers read these formats: the first sheet or table, an array's
                            // values as the column `value`, dates in the page's time zone.
                            let request = formats::Request { table: None, time_zone: time_zone.clone(), format: Some(format.clone()), file_name: Some("value.npy".into()) };
                            let converted = formats::convert(&full, &request, imports).map_err(|e| format!("{title}: {e}"))?;
                            format!("read_parquet({})", literal(&text(&native(Path::new(&converted.path)))))
                        }
                    };
                    connection.execute_batch(&format!("CREATE VIEW {view} AS SELECT * FROM {from}")).map_err(|e| format!("{title}: {e}"))?;
                }
                Step::Sql { sql, title, .. } => {
                    connection.execute_batch(&format!("CREATE VIEW {view} AS {sql}")).map_err(|e| format!("{title}: {e}"))?;
                }
                Step::Save { from, folder, name, format, on_existing, source, title, .. } => {
                    let segments = plan::folder_segments(folder)?;
                    let shown = segments.join("/");
                    let dir = native(&segments.iter().fold(root.to_path_buf(), |path, s| path.join(s)));
                    let (written, replaced, renamed) = target(&dir, &shown, name, *on_existing)?;
                    // Written beside it, then moved into place: a stopped run leaves no half file under the name.
                    let staged = dir.join(format!(".{written}.dlway-partial"));
                    partial = Some(staged.clone());
                    let rows = match format {
                        SaveFormat::Copy => {
                            let source = native(&plan::resolve_file(root, source.as_deref().unwrap_or_default()));
                            fs::copy(&source, &staged).map_err(|e| format!("{title}: {e}"))?;
                            // A copy keeps the stored file's time; the file is saved now.
                            let _ = fs::File::options().write(true).open(&staged).and_then(|f| f.set_modified(std::time::SystemTime::now()));
                            None
                        }
                        _ => {
                            let (columns, options) = match format {
                                SaveFormat::Csv => (csv_columns(&connection, &plan::view(from)).map_err(|e| format!("{title}: {e}"))?, "FORMAT csv, HEADER true"),
                                SaveFormat::Ndjson => ("*".to_owned(), "FORMAT json"),
                                _ => ("*".to_owned(), "FORMAT parquet, COMPRESSION zstd"),
                            };
                            let rows = connection
                                .execute(&format!("COPY (SELECT {columns} FROM {}) TO {} ({options})", plan::view(from), literal(&text(&staged))), [])
                                .map_err(|e| format!("{title}: {e}"))?;
                            Some(rows as u64)
                        }
                    };
                    fs::rename(&staged, dir.join(&written)).map_err(|e| format!("{title}: {shown}/{written} could not be written: {e}"))?;
                    partial = None;
                    let bytes = fs::metadata(dir.join(&written)).map(|m| m.len()).unwrap_or(0);
                    files.push(Saved { path: format!("{shown}/{written}"), bytes, rows, replaced, renamed });
                }
            }
        }
        Ok(())
    })();
    if let Some(staged) = partial {
        let _ = fs::remove_file(staged);
    }
    outcome?;
    Ok(Report { pipeline_id: plan.pipeline_id.clone(), name: plan.name.clone(), revision_number: plan.revision_number, files, milliseconds: started.elapsed().as_millis() as u64 })
}

/// Runs a pipeline's plan as a job of `jobs` (listed in the Jobs panel, stopped from there): each step's title as its
/// stage and a line of its log, the files saved at the end. `echo` gets each line of the log as it is written (a
/// terminal prints them); `submitted` the job's id, to stop it.
pub fn run_as_job(
    jobs: &Arc<crate::domain::jobs::Jobs>,
    root: &Path,
    pipeline_id: &str,
    imports: &Path,
    echo: impl Fn(&str) + Send + 'static,
    submitted: impl FnOnce(&str),
) -> Result<Report, String> {
    run_as_job_for(jobs, root, pipeline_id, imports, None, echo, submitted)
}

/// [`run_as_job`] for the file that made a trigger fire (a path inside the project folder): the plan's "file that arrived" steps read it.
/// A plan that reads one cannot run without it.
pub fn run_as_job_for(
    jobs: &Arc<crate::domain::jobs::Jobs>,
    root: &Path,
    pipeline_id: &str,
    imports: &Path,
    trigger_file: Option<&str>,
    echo: impl Fn(&str) + Send + 'static,
    submitted: impl FnOnce(&str),
) -> Result<Report, String> {
    run_as_job_on(jobs, root, pipeline_id, imports, trigger_file.map(Target::File), echo, submitted)
}

/// What made a trigger fire, which the plan's steps are given.
pub enum Target<'a> {
    /// A file that arrived in a folder (a path inside the project folder).
    File(&'a str),
    /// A new version of a dataset (docs/native-port/19 T2): its files.
    Version(&'a super::versions::VersionFiles),
}

/// [`run_as_job`] for what made a trigger fire.
pub fn run_as_job_on(
    jobs: &Arc<crate::domain::jobs::Jobs>,
    root: &Path,
    pipeline_id: &str,
    imports: &Path,
    target: Option<Target>,
    echo: impl Fn(&str) + Send + 'static,
    submitted: impl FnOnce(&str),
) -> Result<Report, String> {
    let plan = plan::load(root, pipeline_id)?.ok_or_else(|| format!("The pipeline {pipeline_id} has no native plan. Open the project in DLWAY and publish the pipeline."))?;
    if let Some(blocked) = &plan.blocked {
        return Err(blocked_sentence(&plan, blocked));
    }
    let (plan, title) = match target {
        Some(Target::File(file)) => (plan.with_trigger_file(file)?, format!("Running {} for {file}", plan.name)),
        Some(Target::Version(files)) => (plan.with_newest_version(files)?, format!("Running {} for the new version of its dataset", plan.name)),
        None => {
            let title = format!("Running {}", plan.name);
            (plan, title)
        }
    };
    let plan = plan.with_version_names();
    let (root, imports) = (root.to_path_buf(), imports.to_path_buf());
    let project = root.clone();
    let (id, done) = jobs.submit("pipeline-run", &title, Some(&project), move |ctx| {
        let say = |line: String| {
            echo(&line);
            ctx.log(line);
        };
        let _lock = lock(&root, &plan)?;
        let outcome = run(
            &root,
            &plan,
            &imports,
            Hooks {
                step: &mut |n, total, title| {
                    ctx.check()?;
                    ctx.progress(Some((n - 1) as f64 * 100.0 / total as f64), title.to_owned());
                    say(format!("{n}/{total} {title}"));
                    Ok(())
                },
                started: &mut |handle| ctx.on_cancel(move || handle.interrupt()),
            },
        );
        match outcome {
            Ok(report) => {
                for file in &report.files {
                    let how = if file.replaced { ", replaced the file that was there" } else if file.renamed { ", a file of that name was kept" } else { "" };
                    say(format!("Saved {} ({} bytes{}{how})", file.path, file.bytes, file.rows.map(|r| format!(", {r} rows")).unwrap_or_default()));
                }
                Ok(report)
            }
            Err(error) => Err(if ctx.cancelled() { crate::domain::jobs::STOPPED.to_owned() } else { error }),
        }
    });
    submitted(&id);
    done.recv().map_err(|_| "The run ended without an answer.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(steps: serde_json::Value) -> Plan {
        serde_json::from_value(serde_json::json!({
            "format": 1, "pipelineId": "p1", "name": "Export sales", "revisionId": "r1", "revisionNumber": 1, "loweredAt": 1,
            "steps": steps, "blocked": null
        }))
        .unwrap()
    }

    fn project() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join(".dlway/store")).unwrap();
        fs::write(root.path().join(".dlway/store/aa"), "id,city,amount,note\n1,Lima,128.5,late\n2,Oslo,-3,\"a, b\"\n3,Lima,7,\n").unwrap();
        root
    }

    fn quiet<'a>(seen: &'a mut Vec<String>) -> impl FnMut(usize, usize, &str) -> Result<(), String> + 'a {
        move |n, total, title| {
            seen.push(format!("{n}/{total} {title}"));
            Ok(())
        }
    }

    fn export(save: serde_json::Value) -> Plan {
        plan(serde_json::json!([
            { "kind": "read", "id": "read", "title": "Read sales.csv", "file": ".dlway/store/aa", "format": "csv", "reader": "read_csv_auto('@file')" },
            { "kind": "sql", "id": "clean", "title": "Apply Cleanup", "sql": "SELECT * REPLACE (UPPER(\"city\") AS \"city\") FROM (SELECT * FROM \"step_read\") WHERE amount > 0" },
            save
        ]))
    }

    #[test]
    fn the_export_template_writes_the_cleaned_rows_and_numbers_a_second_file() {
        let root = project();
        let imports = root.path().join("cache");
        let plan = export(serde_json::json!({ "kind": "save", "id": "save", "title": "Save", "from": "clean", "folder": "out/weekly", "name": "sales (transformed).csv", "format": "csv", "onExisting": "rename" }));
        let mut seen = Vec::new();
        let report = run(root.path(), &plan, &imports, Hooks { step: &mut quiet(&mut seen), started: &mut |_| {} }).unwrap();
        assert_eq!(seen, ["1/3 Read sales.csv", "2/3 Apply Cleanup", "3/3 Save"]);
        assert_eq!(report.files[0].path, "out/weekly/sales (transformed).csv");
        assert_eq!(report.files[0].rows, Some(2));
        let written = fs::read_to_string(root.path().join("out/weekly/sales (transformed).csv")).unwrap();
        assert_eq!(written, "id,city,amount,note\n1,LIMA,128.5,late\n3,LIMA,7,\n");
        // Again: the file is there, so the new one has a number; replace overwrites; fail stops before writing.
        let again = run(root.path(), &plan, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap();
        assert_eq!((again.files[0].path.as_str(), again.files[0].renamed), ("out/weekly/sales (transformed) (2).csv", true));
        let mut replacing = plan.clone();
        if let Step::Save { on_existing, .. } = replacing.steps.last_mut().unwrap() {
            *on_existing = OnExisting::Replace;
        }
        assert!(run(root.path(), &replacing, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap().files[0].replaced);
        let mut failing = plan.clone();
        if let Step::Save { on_existing, .. } = failing.steps.last_mut().unwrap() {
            *on_existing = OnExisting::Fail;
        }
        let error = run(root.path(), &failing, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap_err();
        assert!(error.contains("already exists, and this step is set to stop"), "{error}");
        let names: Vec<String> = fs::read_dir(root.path().join("out/weekly")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names.len(), 2, "{names:?}");
    }

    #[test]
    fn a_stored_file_is_copied_and_other_formats_are_written_by_the_engine() {
        let root = project();
        let imports = root.path().join("cache");
        let copy = plan(serde_json::json!([
            { "kind": "read", "id": "read", "title": "Read", "file": ".dlway/store/aa", "format": "csv", "reader": "read_csv_auto('@file')" },
            { "kind": "save", "id": "s1", "title": "Copy", "from": "read", "folder": "out", "name": "sales-v1.csv", "format": "copy", "onExisting": "rename", "source": ".dlway/store/aa" },
            { "kind": "save", "id": "s2", "title": "Lines", "from": "read", "folder": "out", "name": "sales.ndjson", "format": "ndjson", "onExisting": "rename" },
            { "kind": "save", "id": "s3", "title": "Parquet", "from": "read", "folder": "out", "name": "sales.parquet", "format": "parquet", "onExisting": "rename" }
        ]));
        let report = run(root.path(), &copy, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap();
        assert_eq!(fs::read(root.path().join("out/sales-v1.csv")).unwrap(), fs::read(root.path().join(".dlway/store/aa")).unwrap());
        assert_eq!(report.files[0].rows, None);
        let lines = fs::read_to_string(root.path().join("out/sales.ndjson")).unwrap();
        assert_eq!(lines.lines().next().unwrap(), r#"{"id":1,"city":"Lima","amount":128.5,"note":"late"}"#);
        assert_eq!(report.files[2].rows, Some(3));
        let check = Connection::open_in_memory().unwrap();
        let rows: i64 = check.query_row(&format!("SELECT count(*) FROM read_parquet({})", literal(&text(&root.path().join("out/sales.parquet")))), [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 3);
    }

    #[test]
    fn the_plans_sql_reaches_only_what_the_plan_names() {
        let root = project();
        let imports = root.path().join("cache");
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.csv"), "a\n1\n").unwrap();
        let reading = export(serde_json::json!({ "kind": "save", "id": "save", "title": "Save", "from": "clean", "folder": "out", "name": "x.csv", "format": "csv", "onExisting": "rename" }));
        let mut sneaky = reading.clone();
        sneaky.steps[1] = Step::Sql { id: "clean".into(), title: "Sneak".into(), sql: format!("SELECT * FROM read_csv_auto({})", literal(&text(&outside.path().join("secret.csv")))) };
        let error = run(root.path(), &sneaky, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap_err();
        assert!(error.starts_with("Sneak: ") && error.to_lowercase().contains("permission"), "{error}");
        let mut writing = reading.clone();
        writing.steps[1] = Step::Sql { id: "clean".into(), title: "Write".into(), sql: format!("SELECT 1 AS a; COPY (SELECT 1) TO {}", literal(&text(&outside.path().join("x.csv")))) };
        assert!(run(root.path(), &writing, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).is_err());
        assert!(!outside.path().join("x.csv").exists());
        let mut unlocking = reading;
        unlocking.steps[1] = Step::Sql { id: "clean".into(), title: "Unlock".into(), sql: "SELECT 1; SET enable_external_access = true".into() };
        assert!(run(root.path(), &unlocking, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).is_err());
    }

    #[test]
    fn a_blocked_plan_a_missing_file_and_a_stop_end_the_run_with_a_sentence() {
        let root = project();
        let imports = root.path().join("cache");
        let mut blocked = export(serde_json::json!({ "kind": "save", "id": "save", "title": "Save", "from": "clean", "folder": "out", "name": "x.csv", "format": "csv", "onExisting": "rename" }));
        let stoppable = blocked.clone();
        blocked.steps.clear();
        blocked.blocked = Some(Blocked { step: "train".into(), operation: "ml.trainHead".into(), reason: "Train on Text or Pictures runs only in the Studio.".into() });
        assert_eq!(
            run(root.path(), &blocked, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap_err(),
            "Export sales cannot run without the Studio (step train): Train on Text or Pictures runs only in the Studio."
        );
        let error = run(root.path(), &stoppable, &imports, Hooks { step: &mut |n, _, _| if n == 3 { Err("Stopped.".into()) } else { Ok(()) }, started: &mut |_| {} }).unwrap_err();
        assert_eq!(error, "Stopped.");
        assert!(fs::read_dir(root.path().join("out")).unwrap().next().is_none());
        fs::remove_file(root.path().join(".dlway/store/aa")).unwrap();
        let error = run(root.path(), &stoppable, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap_err();
        assert!(error.starts_with("Read sales.csv: its file is no longer there"), "{error}");
    }

    #[test]
    fn one_run_of_a_pipeline_at_a_time() {
        let root = project();
        let plan = export(serde_json::json!({ "kind": "save", "id": "save", "title": "Save", "from": "clean", "folder": "out", "name": "x.csv", "format": "csv", "onExisting": "rename" }));
        let held = lock(root.path(), &plan).unwrap();
        assert!(lock(root.path(), &plan).err().unwrap().starts_with("Export sales is already running (process "));
        drop(held);
        let again = lock(root.path(), &plan).unwrap();
        drop(again);
        // A lock left behind by a process that has gone.
        fs::write(root.path().join(".dlway/pipelines/p1/native.lock"), "4000000000:1").unwrap();
        lock(root.path(), &plan).unwrap();
    }

    #[test]
    fn a_run_as_a_job_is_logged_and_stopped_by_its_id() {
        use crate::domain::jobs::{JobStore, Jobs};
        let root = project();
        let imports = root.path().join("cache");
        let store = root.path().join("jobs.db");
        let jobs = Jobs::new(JobStore::open(&store).unwrap());
        let mut plan = export(serde_json::json!({ "kind": "save", "id": "save", "title": "Save", "from": "clean", "folder": "out", "name": "x.csv", "format": "csv", "onExisting": "rename" }));
        plan::save(root.path(), &plan).unwrap();
        let lines = Arc::new(std::sync::Mutex::new(Vec::new()));
        let heard = lines.clone();
        let report = run_as_job(&jobs, root.path(), "p1", &imports, move |line| heard.lock().unwrap().push(line.to_owned()), |_| {}).unwrap();
        assert_eq!(report.files[0].path, "out/x.csv");
        assert_eq!(lines.lock().unwrap().last().unwrap(), "Saved out/x.csv (48 bytes, 2 rows)");
        let job = jobs.list(1).remove(0);
        assert_eq!((job.kind.as_str(), job.title.as_str(), job.log.len()), ("pipeline-run", "Running Export sales", 4));
        // Stopped as soon as it is submitted (Ctrl+C in a terminal, Stop in the Jobs panel): nothing more is saved.
        let error = run_as_job(&jobs, root.path(), "p1", &imports, |_| {}, |id| assert!(jobs.cancel(id))).unwrap_err();
        assert_eq!(error, crate::domain::jobs::STOPPED);
        assert!(!root.path().join("out/x (2).csv").exists());
        // No plan, or a plan that needs the Studio: a sentence, and no job.
        assert!(run_as_job(&jobs, root.path(), "p2", &imports, |_| {}, |_| {}).unwrap_err().contains("has no native plan"));
        plan.steps.clear();
        plan.blocked = Some(Blocked { step: "t".into(), operation: "x".into(), reason: "It trains.".into() });
        plan::save(root.path(), &plan).unwrap();
        assert!(run_as_job(&jobs, root.path(), "p1", &imports, |_| {}, |_| {}).unwrap_err().ends_with("It trains."));
        drop(jobs);
    }

    fn arriving() -> Plan {
        plan(serde_json::json!([
            { "kind": "read", "id": "read", "title": "Read the new file", "file": "incoming", "format": "csv", "reader": null, "fromTrigger": true },
            { "kind": "sql", "id": "clean", "title": "Keep the sales", "sql": "SELECT * FROM \"step_read\" WHERE amount > 0" },
            { "kind": "save", "id": "save", "title": "Save {file}", "from": "clean", "folder": "out", "name": "{file} (cleaned).csv", "format": "csv", "onExisting": "rename" }
        ]))
    }

    #[test]
    fn a_plan_that_reads_the_file_that_arrived_runs_for_that_file_and_names_what_it_saves_after_it() {
        let root = project();
        let imports = root.path().join("cache");
        fs::create_dir_all(root.path().join("incoming")).unwrap();
        fs::write(root.path().join("incoming/orders_01.csv"), "id,amount\n1,10\n2,-5\n").unwrap();
        fs::write(root.path().join("incoming/lines.tsv"), "id\tamount\n7\t3\n").unwrap();
        fs::write(root.path().join("incoming/notes.xml"), "<a/>").unwrap();
        let plan = arriving();
        plan.check().unwrap();
        // Without a file it cannot run; with one, the reader is the extension's.
        let error = run(root.path(), &plan, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap_err();
        assert!(error.contains("runs for a file"), "{error}");
        let report = run(root.path(), &plan.with_trigger_file("incoming/orders_01.csv").unwrap(), &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap();
        assert_eq!((report.files[0].path.as_str(), report.files[0].rows), ("out/orders_01 (cleaned).csv", Some(1)));
        assert_eq!(fs::read_to_string(root.path().join("out/orders_01 (cleaned).csv")).unwrap(), "id,amount\n1,10\n");
        let tab = run(root.path(), &plan.with_trigger_file("incoming/lines.tsv").unwrap(), &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap();
        assert_eq!(tab.files[0].path, "out/lines (cleaned).csv");
        assert_eq!(fs::read_to_string(root.path().join("out/lines (cleaned).csv")).unwrap(), "id,amount\n7,3\n");
        assert!(plan.with_trigger_file("incoming/notes.xml").unwrap_err().contains("is not a CSV, TSV, JSON"));
        assert!(plan.with_trigger_file("../secret.csv").is_err());
        // As a job: titled for the file, and the same plan saved on disk stays as lowered.
        let jobs = crate::domain::jobs::Jobs::new(crate::domain::jobs::JobStore::open(&root.path().join("jobs.db")).unwrap());
        plan::save(root.path(), &plan).unwrap();
        run_as_job_for(&jobs, root.path(), "p1", &imports, Some("incoming/orders_01.csv"), |_| {}, |_| {}).unwrap();
        assert_eq!(jobs.list(1).remove(0).title, "Running Export sales for incoming/orders_01.csv");
        assert!(plan::load(root.path(), "p1").unwrap().unwrap().reads_trigger_file());
        assert!(run_as_job(&jobs, root.path(), "p1", &imports, |_| {}, |_| {}).unwrap_err().contains("runs for a file"));
        drop(jobs);
    }

    #[test]
    fn who_is_running_a_pipeline_is_told_from_its_locks() {
        let root = project();
        let plan = export(serde_json::json!({ "kind": "save", "id": "save", "title": "Save", "from": "clean", "folder": "out", "name": "x.csv", "format": "csv", "onExisting": "rename" }));
        assert_eq!(busy(root.path(), "p1").unwrap(), None);
        let held = lock(root.path(), &plan).unwrap();
        let native = busy(root.path(), "p1").unwrap().unwrap();
        assert_eq!(native.by, "native");
        assert!(native.since > 0);
        drop(held);
        assert_eq!(busy(root.path(), "p1").unwrap(), None);
        // The window marks the pipelines it runs; a native run then refuses, with a sentence, and the mark goes when the run does.
        mark_studio_runs(root.path(), &["p1".to_string()]).unwrap();
        assert_eq!(busy(root.path(), "p1").unwrap().unwrap().by, "studio");
        let refused = lock(root.path(), &plan).err().unwrap();
        assert!(refused.starts_with("Export sales is being run by DLWAY now (process "), "{refused}");
        mark_studio_runs(root.path(), &[]).unwrap();
        assert_eq!(busy(root.path(), "p1").unwrap(), None);
        lock(root.path(), &plan).unwrap();
        // A mark left by a process that has gone is not a run.
        fs::write(root.path().join(".dlway/pipelines/p1/frame.lock"), "4000000000:1").unwrap();
        assert_eq!(busy(root.path(), "p1").unwrap(), None);
    }

    #[test]
    fn a_workbook_is_read_natively_as_the_data_hub_reads_it() {
        let root = project();
        let imports = root.path().join("cache");
        let book = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/formats/iris.xlsx");
        fs::copy(&book, root.path().join(".dlway/store/bb")).unwrap();
        let plan = plan(serde_json::json!([
            { "kind": "read", "id": "read", "title": "Read book", "file": ".dlway/store/bb", "format": "xlsx", "reader": null, "timeZone": "Asia/Karachi" },
            { "kind": "save", "id": "save", "title": "Save", "from": "read", "folder": "out", "name": "book.csv", "format": "csv", "onExisting": "rename" }
        ]));
        let report = run(root.path(), &plan, &imports, Hooks { step: &mut |_, _, _| Ok(()), started: &mut |_| {} }).unwrap();
        let expected = formats::convert(&root.path().join(".dlway/store/bb"), &formats::Request { table: None, time_zone: Some("Asia/Karachi".into()), format: Some("xlsx".into()), file_name: None }, &imports).unwrap();
        assert_eq!(report.files[0].rows, Some(expected.rows));
    }
}
