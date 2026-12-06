//! The plan file: what it holds, the checks it must pass before it is written or run, and where it lives.

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

/// The version of the plan file this app reads and writes.
pub const FORMAT: u32 = 1;
/// The plan's file name inside the pipeline's folder.
pub const FILE: &str = "native.json";
/// What a reader holds in place of the file it reads, as the page's `duckdbReader('@file')` writes it.
pub const FILE_PLACEHOLDER: &str = "'@file'";
/// The Data Hub formats with a DuckDB reader in the page (`lib/dataHub/formats/defs`).
pub const READER_FORMATS: [&str; 6] = ["csv", "tsv", "psv", "json", "jsonl", "parquet"];
/// The formats the page parses in memory, which Rust reads itself (`domain::studio::formats`).
pub const NATIVE_FORMATS: [&str; 4] = ["xlsx", "sqlite", "arrow", "npy"];

/// The folder levels and name length a step may write to, as `lib/pipelines/portability/folderPath.ts`.
const MAX_FOLDER_DEPTH: usize = 8;
const MAX_SEGMENT_LENGTH: usize = 100;
const RESERVED_TOP_LEVEL: [&str; 3] = [".git", ".dlway", "node_modules"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub format: u32,
    pub pipeline_id: String,
    pub name: String,
    pub revision_id: String,
    pub revision_number: u32,
    /// When the frame lowered it (epoch milliseconds). Not part of what the plan does: a plan lowered again to the
    /// same steps is not written again.
    pub lowered_at: i64,
    /// The pipeline's trigger as the frame keeps it (a schedule, a new dataset version, a file arriving), if any.
    #[serde(default)]
    pub trigger: Option<serde_json::Value>,
    /// When a timed trigger (daily, an interval, cron) comes due, worked out by the Studio; none for other triggers.
    #[serde(default)]
    pub schedule: Option<Schedule>,
    #[serde(default)]
    pub steps: Vec<Step>,
    /// Why there is no native plan: the first step that cannot be lowered. Such a plan has no steps.
    #[serde(default)]
    pub blocked: Option<Blocked>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Step {
    /// A dataset version's file: `file` relative to the project folder (its store) or a full path; `reader` the
    /// page's DuckDB reader for the format with [`FILE_PLACEHOLDER`] for the file, or none for a format Rust reads
    /// itself (the first sheet or table, a NumPy array as the column `value`, dates in `time_zone`).
    Read {
        id: String,
        title: String,
        file: String,
        format: String,
        #[serde(default)]
        reader: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        time_zone: Option<String>,
        /// The file is the one that made the plan's trigger fire (a file arriving in a folder): `file` names the folder it
        /// arrives in, and the run is given the file ([`Plan::with_trigger_file`]), whose extension picks the reader (unless `reader` is given).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        from_trigger: bool,
    },
    /// A table made by SQL over the steps before it, each the view [`view`] of its id.
    Sql { id: String, title: String, sql: String },
    /// Writes the table of step `from` into `folder` of the project folder as `name`. `copy` writes the bytes of
    /// `source` (a dataset saved as it is stored).
    Save {
        id: String,
        title: String,
        from: String,
        folder: String,
        name: String,
        format: SaveFormat,
        on_existing: OnExisting,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<String>,
    },
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SaveFormat {
    Copy,
    Csv,
    Parquet,
    Ndjson,
}

/// What happens when the file is there already: a number is added to the new one, it is replaced, or the run stops.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OnExisting {
    Rename,
    Replace,
    Fail,
}

/// The times a schedule comes due, as the Studio's scheduler works them out (`nextTime` in
/// `lib/pipelines/runtime/scheduler.ts`: time zones, business calendars and cron included), so Rust runs the plan at
/// the same times without porting that code.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    /// The next times it comes due (epoch milliseconds, ascending), from the trigger's next due time.
    pub due_times: Vec<i64>,
    /// After the last of them: every so many milliseconds (an interval read on the computer's clock), or none.
    #[serde(default)]
    pub every_ms: Option<i64>,
    /// What a time that passed while nothing ran does: runs once, or is skipped.
    #[serde(default)]
    pub catch_up: CatchUp,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum CatchUp {
    #[default]
    Once,
    Skip,
}

/// How many due times a plan holds at most.
pub const MAX_DUE_TIMES: usize = 2000;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Blocked {
    /// The pipeline step's id.
    pub step: String,
    /// Its operation (`ml.trainClassical`).
    pub operation: String,
    /// A sentence: why it is not lowered.
    pub reason: String,
}

impl Step {
    pub fn id(&self) -> &str {
        match self {
            Step::Read { id, .. } | Step::Sql { id, .. } | Step::Save { id, .. } => id,
        }
    }

    pub fn title(&self) -> &str {
        match self {
            Step::Read { title, .. } | Step::Sql { title, .. } | Step::Save { title, .. } => title,
        }
    }
}

/// The view a step's table is known by in the SQL of the steps after it.
pub fn view(step_id: &str) -> String {
    format!("\"step_{step_id}\"")
}

impl Plan {
    /// What must hold before a plan is written or run. The SQL itself is checked by DuckDB when it runs.
    pub fn check(&self) -> Result<(), String> {
        if self.format != FORMAT {
            return Err(format!("The plan of {} is of format {}; this DLWAY reads format {FORMAT}. Open the project in DLWAY to write it again.", self.name, self.format));
        }
        check_segment(&self.pipeline_id).map_err(|e| format!("The pipeline id: {e}"))?;
        if self.blocked.is_some() {
            return if self.steps.is_empty() { Ok(()) } else { Err("A plan that cannot run has no steps.".into()) };
        }
        if self.steps.is_empty() {
            return Err("The plan has no steps.".into());
        }
        let mut seen: Vec<&str> = Vec::new();
        for step in &self.steps {
            let id = step.id();
            check_step_id(id)?;
            if seen.contains(&id) {
                return Err(format!("Two steps of the plan are called {id}."));
            }
            match step {
                Step::Read { file, format, reader, from_trigger, .. } => {
                    check_file_path(file).map_err(|e| format!("Step {id}: {e}"))?;
                    // A step that reads the file that arrives has the reader of the extension it arrives with, unless the step says which kind of file it is.
                    if *from_trigger && reader.is_none() {
                        seen.push(id);
                        continue;
                    }
                    match reader {
                        Some(reader) => {
                            if !READER_FORMATS.contains(&format.as_str()) {
                                return Err(format!("Step {id} reads {format} files with a reader, which this DLWAY does not."));
                            }
                            if !reader.trim_start().starts_with("read_") || reader.matches(FILE_PLACEHOLDER).count() != 1 {
                                return Err(format!("Step {id}: the reader is not one of the Data Hub's."));
                            }
                        }
                        None if !NATIVE_FORMATS.contains(&format.as_str()) => return Err(format!("Step {id} reads {format} files, which this DLWAY cannot read by itself.")),
                        None => {}
                    }
                }
                Step::Sql { sql, .. } => {
                    if sql.trim().is_empty() {
                        return Err(format!("Step {id} has no SQL."));
                    }
                }
                Step::Save { from, folder, name, format, source, .. } => {
                    if !seen.contains(&from.as_str()) {
                        return Err(format!("Step {id} saves the table of {from}, which does not come before it."));
                    }
                    let segments = folder_segments(folder).map_err(|e| format!("Step {id}: {e}"))?;
                    if segments.is_empty() {
                        return Err(format!("Step {id}: give a folder inside the project folder to save into."));
                    }
                    check_segment(name).map_err(|e| format!("Step {id}, the file name: {e}"))?;
                    match (format, source) {
                        (SaveFormat::Copy, None) => return Err(format!("Step {id} copies a file but does not say which.")),
                        (_, Some(source)) => check_file_path(source).map_err(|e| format!("Step {id}: {e}"))?,
                        _ => {}
                    }
                }
            }
            seen.push(id);
        }
        if !self.steps.iter().any(|s| matches!(s, Step::Save { .. })) {
            return Err("The plan saves nothing.".into());
        }
        if let Some(schedule) = &self.schedule {
            if schedule.due_times.len() > MAX_DUE_TIMES || schedule.due_times.windows(2).any(|w| w[0] >= w[1]) {
                return Err("The plan's schedule is not a list of times in order.".into());
            }
            if schedule.every_ms.is_some_and(|every| every < 60_000) {
                return Err("The plan's schedule repeats more often than once a minute.".into());
            }
        }
        Ok(())
    }

    /// Whether a run needs a file given to it: a step reads "the file that arrived".
    pub fn reads_trigger_file(&self) -> bool {
        self.steps.iter().any(|s| matches!(s, Step::Read { from_trigger: true, .. }))
    }

    /// The plan for one file that arrived: each step that reads it reads `file` (relative to the project folder), with the
    /// reader its extension picks. A file of a kind the page's "Read File" step does not read is refused, as it refuses it.
    pub fn with_trigger_file(&self, file: &str) -> Result<Plan, String> {
        check_file_path(file)?;
        let mut plan = self.clone();
        for step in &mut plan.steps {
            if let Step::Read { file: path, format: kind, reader, from_trigger, title, .. } = step {
                if !*from_trigger {
                    continue;
                }
                if reader.is_none() {
                    let (name, text) = folder_reader(file).ok_or_else(|| format!("{title}: {file} is not a CSV, TSV, JSON, newline-delimited JSON or Parquet file, which are the kinds this step reads."))?;
                    *kind = name.to_owned();
                    *reader = Some(text.to_owned());
                }
                *path = file.to_owned();
                *from_trigger = false;
            }
        }
        // What is saved is named for the file that arrived: `{file}` in a name is its name without the extension.
        let stem = Path::new(file).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        for step in &mut plan.steps {
            if let Step::Save { name, title, .. } = step {
                *name = name.replace(TRIGGER_FILE_NAME, &stem);
                *title = title.replace(TRIGGER_FILE_NAME, &stem);
            }
        }
        plan.check()?;
        Ok(plan)
    }

    /// The same plan, whenever it was lowered.
    fn same_as(&self, other: &Plan) -> bool {
        Plan { lowered_at: 0, ..self.clone() } == Plan { lowered_at: 0, ..other.clone() }
    }
}

/// In a save step's name: the name of the file that arrived, without its extension.
pub const TRIGGER_FILE_NAME: &str = "{file}";

/// The reader a file of the project folder is read with, by its extension, as the page's "Read File" step reads it
/// (`readFolderFileAdapter.ts`): the format's name as the plan holds it and the reader with [`FILE_PLACEHOLDER`] in place of the file.
/// None for an extension that step does not read (it asks for the kind of file then).
pub fn folder_reader(file: &str) -> Option<(&'static str, &'static str)> {
    let extension = Path::new(file).extension()?.to_string_lossy().to_ascii_lowercase();
    match extension.as_str() {
        "csv" | "txt" => Some(("csv", "read_csv_auto('@file')")),
        "tsv" => Some(("tsv", "read_csv_auto('@file', delim='\t')")),
        "json" => Some(("json", "read_json_auto('@file', format='array')")),
        "ndjson" | "jsonl" => Some(("jsonl", "read_json_auto('@file', format='newline_delimited')")),
        "parquet" => Some(("parquet", "read_parquet('@file')")),
        _ => None,
    }
}

/// A file a step reads: relative to the project folder (`root`) or a full path.
pub fn resolve_file(root: &Path, file: &str) -> PathBuf {
    let path = Path::new(file);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    }
}

fn check_step_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 200 || id.chars().any(|c| c == '"' || c.is_control()) {
        return Err(format!("A step of the plan has an id that cannot be used: {id:?}."));
    }
    Ok(())
}

fn check_file_path(file: &str) -> Result<(), String> {
    if file.trim().is_empty() {
        return Err("the file is not named.".into());
    }
    if Path::new(file).components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!("the file {file} climbs out of its folder."));
    }
    Ok(())
}

fn windows_reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}

/// A folder or file name any system accepts, by the rules of `parseFolderPath` in `folderPath.ts`.
fn check_segment(segment: &str) -> Result<(), String> {
    if segment.is_empty() || segment == "." || segment == ".." {
        return Err(format!("\"{segment}\" is not a name."));
    }
    if segment.chars().count() > MAX_SEGMENT_LENGTH {
        return Err(format!("A name is too long ({MAX_SEGMENT_LENGTH} characters at most)."));
    }
    if segment.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\') || (c as u32) < 0x20) {
        return Err(format!("\"{segment}\" has a character that can't be in a name (< > : \" | ? * / \\ or a control character)."));
    }
    if segment.ends_with('.') || segment.ends_with(' ') {
        return Err(format!("\"{segment}\" ends with a dot or a space, which some systems don't allow."));
    }
    if windows_reserved(segment) {
        return Err(format!("\"{segment}\" is a name Windows reserves."));
    }
    Ok(())
}

/// The folders of a path inside the project folder, by the rules of `parseFolderPath` in `folderPath.ts`.
pub fn folder_segments(folder: &str) -> Result<Vec<String>, String> {
    let trimmed = folder.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let bytes = trimmed.as_bytes();
    if bytes[0] == b'/' || bytes[0] == b'\\' || (bytes.len() > 1 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':') {
        return Err("give a folder inside the project folder, not an absolute path or a drive.".into());
    }
    let segments: Vec<String> = trimmed.split(['/', '\\']).filter(|s| !s.is_empty()).map(str::to_owned).collect();
    if segments.len() > MAX_FOLDER_DEPTH {
        return Err(format!("use at most {MAX_FOLDER_DEPTH} levels of folders."));
    }
    for segment in &segments {
        if segment == "." || segment == ".." {
            return Err("a folder path can't contain \".\" or \"..\". It must stay inside the project folder.".into());
        }
        check_segment(segment)?;
    }
    if RESERVED_TOP_LEVEL.contains(&segments[0].to_lowercase().as_str()) {
        return Err(format!("\"{}\" belongs to git or DLWAY, pick another folder.", segments[0]));
    }
    Ok(segments)
}

/// The folder of a pipeline's files in the project (`.dlway/pipelines/<id>`).
pub fn pipeline_folder(root: &Path, pipeline_id: &str) -> Result<PathBuf, String> {
    check_segment(pipeline_id).map_err(|e| format!("The pipeline id: {e}"))?;
    Ok(root.join(".dlway").join("pipelines").join(pipeline_id))
}

/// A pipeline's plan, or none when it has none.
pub fn load(root: &Path, pipeline_id: &str) -> Result<Option<Plan>, String> {
    let path = pipeline_folder(root, pipeline_id)?.join(FILE);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{} could not be read: {e}", path.display())),
    };
    serde_json::from_str(&text).map(Some).map_err(|e| format!("{} is not a plan this DLWAY can read: {e}", path.display()))
}

/// Writes a pipeline's plan after checking it. False when the plan there already does the same.
pub fn save(root: &Path, plan: &Plan) -> Result<bool, String> {
    plan.check()?;
    if let Ok(Some(there)) = load(root, &plan.pipeline_id) {
        if there.same_as(plan) {
            return Ok(false);
        }
    }
    let folder = pipeline_folder(root, &plan.pipeline_id)?;
    fs::create_dir_all(&folder).map_err(|e| format!("{} could not be made: {e}", folder.display()))?;
    let text = serde_json::to_string_pretty(plan).map_err(|e| e.to_string())? + "\n";
    // Written beside it, then moved over it: a run never reads half a plan.
    let partial = folder.join(format!("{FILE}.partial"));
    fs::write(&partial, text).map_err(|e| format!("{} could not be written: {e}", partial.display()))?;
    fs::rename(&partial, folder.join(FILE)).map_err(|e| {
        let _ = fs::remove_file(&partial);
        format!("The plan of {} could not be saved: {e}", plan.name)
    })?;
    Ok(true)
}

/// Removes a pipeline's plan. False when it had none.
pub fn remove(root: &Path, pipeline_id: &str) -> Result<bool, String> {
    let path = pipeline_folder(root, pipeline_id)?.join(FILE);
    match fs::remove_file(&path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{} could not be removed: {e}", path.display())),
    }
}

/// Every plan in the project, by pipeline name; a plan that cannot be read is given as its error.
pub fn list(root: &Path) -> Vec<Result<Plan, String>> {
    let Ok(entries) = fs::read_dir(root.join(".dlway").join("pipelines")) else { return Vec::new() };
    let mut plans: Vec<Result<Plan, String>> = entries
        .flatten()
        .filter(|e| e.path().join(FILE).is_file())
        .filter_map(|e| load(root, &e.file_name().to_string_lossy()).transpose())
        .collect();
    plans.sort_by(|a, b| match (a, b) {
        (Ok(a), Ok(b)) => a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.pipeline_id.cmp(&b.pipeline_id)),
        (Ok(_), Err(_)) => std::cmp::Ordering::Less,
        (Err(_), Ok(_)) => std::cmp::Ordering::Greater,
        (Err(a), Err(b)) => a.cmp(b),
    });
    plans
}

/// The plan of a pipeline named by its id or its name (any case), or a sentence: none, or several of that name.
pub fn find(root: &Path, wanted: &str) -> Result<Plan, String> {
    let plans: Vec<Plan> = list(root).into_iter().flatten().collect();
    if let Some(plan) = plans.iter().find(|p| p.pipeline_id == wanted) {
        return Ok(plan.clone());
    }
    let named: Vec<&Plan> = plans.iter().filter(|p| p.name.trim().eq_ignore_ascii_case(wanted.trim())).collect();
    match named.as_slice() {
        [plan] => Ok((*plan).clone()),
        [] => {
            let known = if plans.is_empty() {
                "None of its pipelines has a plan yet.".to_owned()
            } else {
                format!("Pipelines it has plans for: {}.", plans.iter().map(|p| format!("\"{}\" ({})", p.name, p.pipeline_id)).collect::<Vec<_>>().join(", "))
            };
            Err(format!(
                "{} has no plan for a pipeline \"{wanted}\". A pipeline gets one when it is published in DLWAY with this folder open. {known}",
                root.display()
            ))
        }
        several => Err(format!(
            "{} pipelines are called \"{wanted}\": {}. Give the id instead.",
            several.len(),
            several.iter().map(|p| p.pipeline_id.as_str()).collect::<Vec<_>>().join(", ")
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn export_cleaned() -> Plan {
        serde_json::from_value(serde_json::json!({
            "format": 1,
            "pipelineId": "pipelinedef_1",
            "name": "Export sales",
            "revisionId": "rev_1",
            "revisionNumber": 2,
            "loweredAt": 1,
            "trigger": null,
            "steps": [
                { "kind": "read", "id": "read", "title": "Read sales.csv", "file": ".dlway/store/ab", "format": "csv", "reader": "read_csv_auto('@file')" },
                { "kind": "sql", "id": "clean", "title": "Apply Cleanup", "sql": "SELECT * FROM \"step_read\" WHERE amount > 0" },
                { "kind": "save", "id": "save", "title": "Save files", "from": "clean", "folder": "exports/weekly", "name": "sales (transformed).csv", "format": "csv", "onExisting": "rename" }
            ],
            "blocked": null
        }))
        .unwrap()
    }

    #[test]
    fn a_lowered_pipeline_passes_and_reads_back_as_written() {
        let plan = export_cleaned();
        plan.check().unwrap();
        let text = serde_json::to_string(&plan).unwrap();
        assert!(text.contains("\"onExisting\":\"rename\"") && text.contains("\"kind\":\"save\""), "{text}");
        assert_eq!(serde_json::from_str::<Plan>(&text).unwrap(), plan);
    }

    #[test]
    fn plans_that_would_write_outside_the_folder_or_read_what_they_should_not_are_refused() {
        let with = |change: &dyn Fn(&mut Plan)| {
            let mut plan = export_cleaned();
            change(&mut plan);
            plan.check().unwrap_err()
        };
        fn save(plan: &mut Plan) -> &mut Step {
            plan.steps.last_mut().unwrap()
        }
        for folder in ["../out", "C:/out", "/out", ".git/hooks", ".DLWAY/x", "a/../b", ""] {
            let error = with(&|p| if let Step::Save { folder: f, .. } = save(p) { *f = folder.into() });
            assert!(error.contains("Step save"), "{folder}: {error}");
        }
        for name in ["a/b.csv", "con.csv", "x?.csv", "dot."] {
            with(&|p| if let Step::Save { name: n, .. } = save(p) { *n = name.into() });
        }
        assert!(with(&|p| if let Step::Save { from, .. } = save(p) { *from = "later".into() }).contains("does not come before"));
        assert!(with(&|p| if let Step::Read { reader, .. } = &mut p.steps[0] { *reader = Some("COPY x TO 'y'".into()) }).contains("not one of the Data Hub's"));
        assert!(with(&|p| if let Step::Read { file, .. } = &mut p.steps[0] { *file = "../../secret".into() }).contains("climbs out"));
        assert!(with(&|p| if let Step::Read { reader, format, .. } = &mut p.steps[0] { *reader = None; *format = "xml".into() }).contains("cannot read by itself"));
        assert!(with(&|p| p.steps[1] = Step::Sql { id: "read".into(), title: String::new(), sql: "SELECT 1".into() }).contains("Two steps"));
        assert!(with(&|p| { p.steps.pop(); }).contains("saves nothing"));
        assert!(with(&|p| p.format = 2).contains("format 2"));
        assert!(with(&|p| p.pipeline_id = "../x".into()).contains("pipeline id"));
        // A plan that cannot run says why, and has no steps.
        let blocked = Blocked { step: "train".into(), operation: "ml.trainClassical".into(), reason: "Training runs in the Studio.".into() };
        assert!(with(&|p| p.blocked = Some(blocked.clone())).contains("no steps"));
        let mut plan = export_cleaned();
        plan.steps.clear();
        plan.blocked = Some(blocked);
        plan.check().unwrap();
    }

    #[test]
    fn a_plan_is_saved_once_listed_and_removed() {
        let root = tempfile::tempdir().unwrap();
        let mut plan = export_cleaned();
        assert!(save(root.path(), &plan).unwrap());
        // Lowered again to the same steps: not written again.
        plan.lowered_at = 2;
        assert!(!save(root.path(), &plan).unwrap());
        assert_eq!(load(root.path(), "pipelinedef_1").unwrap().unwrap().lowered_at, 1);
        let mut other = export_cleaned();
        other.pipeline_id = "pipelinedef_2".into();
        other.name = "a first".into();
        save(root.path(), &other).unwrap();
        fs::create_dir_all(root.path().join(".dlway/pipelines/broken")).unwrap();
        fs::write(root.path().join(".dlway/pipelines/broken").join(FILE), "{").unwrap();
        let listed = list(root.path());
        assert_eq!(listed.len(), 3);
        assert_eq!(listed[0].as_ref().unwrap().name, "a first");
        assert!(listed[2].is_err());
        assert_eq!(find(root.path(), "pipelinedef_2").unwrap().name, "a first");
        assert_eq!(find(root.path(), "EXPORT SALES").unwrap().pipeline_id, "pipelinedef_1");
        let missing = find(root.path(), "nope").unwrap_err();
        assert!(missing.contains("has no plan for a pipeline \"nope\"") && missing.contains("\"a first\" (pipelinedef_2)"), "{missing}");
        let mut twin = export_cleaned();
        twin.pipeline_id = "pipelinedef_3".into();
        save(root.path(), &twin).unwrap();
        assert!(find(root.path(), "Export sales").unwrap_err().starts_with("2 pipelines are called"));
        assert!(remove(root.path(), "pipelinedef_3").unwrap());
        assert!(remove(root.path(), "pipelinedef_1").unwrap());
        assert!(!remove(root.path(), "pipelinedef_1").unwrap());
        assert_eq!(load(root.path(), "pipelinedef_1").unwrap(), None);
        assert_eq!(resolve_file(root.path(), ".dlway/store/ab"), root.path().join(".dlway/store/ab"));
    }
}
