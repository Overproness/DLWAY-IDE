//! A file arriving in a folder starts a pipeline, without the Studio (docs/mvs/decisions.md D-30).
//!
//! The Studio's scheduler decides what is new by comparing a folder's listing with the files the trigger has `seen`
//! (`schedulerTick` in lib/pipelines/runtime/scheduler.ts). While no Studio module has started that scheduler, Rust does the
//! same with the plan's copy of the trigger, and keeps what it saw and did beside the plan (`native-state.json`), so that
//! the Studio, when it starts, takes the files over as seen (nativeSchedule.ts) and does not run them again.
//!
//! A file is new when it matches the trigger's pattern and is not in the files seen. The first look at a folder, when
//! nobody has looked before, only notes what is there: files that were in the folder already start nothing. A file written
//! within the last second may still be being written, so it waits for the next look.

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::plan::{self, Plan};

pub const STATE_FILE: &str = "native-state.json";
/// A file written less than this long ago may still be being written.
pub const SETTLE_MS: i64 = 1_000;

/// `matchesPattern` in lib/pipelines/filePattern.ts: `*` is any characters, `?` one character, the rest literal, any case;
/// an empty pattern matches every name.
pub fn matches_pattern(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = pattern.trim().chars().flat_map(char::to_lowercase).collect();
    if pattern.is_empty() {
        return true;
    }
    let name: Vec<char> = name.chars().flat_map(char::to_lowercase).collect();
    // The usual walk with one place to go back to: after a `*`, one more character of the name is given to it.
    let (mut p, mut n) = (0, 0);
    let mut back: Option<(usize, usize)> = None;
    while n < name.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) && pattern[p] != '*' {
            p += 1;
            n += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            back = Some((p, n));
            p += 1;
        } else if let Some((star, at)) = back {
            back = Some((star, at + 1));
            p = star + 1;
            n = at + 1;
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

/// A file trigger as the plan holds it (`PipelineTriggerConfig` of kind `fileArrival`).
#[derive(Debug, Clone, PartialEq)]
pub struct FileTrigger {
    pub folder: String,
    pub pattern: String,
    /// The files the Studio last saw there (none: it has not looked yet).
    pub seen: Option<Vec<String>>,
}

/// The plan's trigger, when it is an enabled file-arrival trigger.
pub fn file_trigger(plan: &Plan) -> Option<FileTrigger> {
    let trigger = plan.trigger.as_ref()?;
    if trigger.get("kind")?.as_str()? != "fileArrival" || !trigger.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
        return None;
    }
    Some(FileTrigger {
        folder: trigger.get("folder")?.as_str()?.to_owned(),
        pattern: trigger.get("pattern").and_then(|v| v.as_str()).unwrap_or_default().to_owned(),
        seen: trigger.get("seen").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()),
    })
}

/// A file of the folder.
#[derive(Debug, Clone, PartialEq)]
pub struct Listed {
    /// Relative to the project folder, "/"-separated (what the trigger's `seen` holds).
    pub path: String,
    pub name: String,
    pub modified_ms: i64,
}

/// The files directly inside a folder of the project folder, by name (none when the folder is not there).
pub fn list_folder(root: &Path, folder: &str) -> Result<Vec<Listed>, String> {
    let segments = plan::folder_segments(folder)?;
    let dir = segments.iter().fold(root.to_path_buf(), |path, s| path.join(s));
    let Ok(entries) = fs::read_dir(&dir) else { return Ok(Vec::new()) };
    let mut files: Vec<Listed> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let modified_ms = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
            Listed { path: segments.iter().cloned().chain(std::iter::once(name.clone())).collect::<Vec<_>>().join("/"), name, modified_ms }
        })
        .collect();
    // As the Studio's listing is ordered (`.sort()` on the names, by UTF-16 code unit).
    files.sort_by(|a, b| a.name.encode_utf16().cmp(b.name.encode_utf16()));
    Ok(files)
}

/// What a look at the folder found.
#[derive(Debug, Clone, PartialEq)]
pub enum Look {
    /// Nobody had looked: these are the files there now, and nothing starts.
    First { seen: Vec<String> },
    /// The new files, oldest first (by the time they were written, then by name); `seen` is what to record afterwards
    /// (the matching files now, less those still being written); `waiting` says a file is still being written.
    Looked { new: Vec<String>, seen: Vec<String>, waiting: bool },
}

/// One look at a folder's listing. `basis` is what has been seen: the native state's, else the Studio's.
pub fn look(trigger: &FileTrigger, basis: Option<&[String]>, listing: &[Listed], now: i64) -> Look {
    let matching: Vec<&Listed> = listing.iter().filter(|f| matches_pattern(&trigger.pattern, &f.name)).collect();
    let Some(basis) = basis else {
        return Look::First { seen: matching.iter().map(|f| f.path.clone()).collect() };
    };
    let mut fresh: Vec<&Listed> = matching.iter().copied().filter(|f| !basis.contains(&f.path)).collect();
    let (settled, unsettled): (Vec<&Listed>, Vec<&Listed>) = fresh.drain(..).partition(|f| now - f.modified_ms >= SETTLE_MS);
    let mut new = settled;
    new.sort_by(|a, b| a.modified_ms.cmp(&b.modified_ms).then_with(|| a.name.cmp(&b.name)));
    let held: Vec<&str> = unsettled.iter().map(|f| f.path.as_str()).collect();
    Look::Looked {
        new: new.iter().map(|f| f.path.clone()).collect(),
        seen: matching.iter().filter(|f| !held.contains(&f.path.as_str())).map(|f| f.path.clone()).collect(),
        waiting: !unsettled.is_empty(),
    }
}

/// What a native run did for a file, until the Studio notes it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RunNote {
    pub at: i64,
    /// `succeeded` or `failed`.
    pub status: String,
    pub message: String,
}

/// What the native clock saw and did for a pipeline's file trigger, until the Studio takes it over.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FileState {
    /// The trigger's folder and pattern the state was made for: a trigger set to another folder starts again.
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub pattern: String,
    /// The files seen at the last look (none: not looked since the Studio took the last over).
    #[serde(default)]
    pub seen: Option<Vec<String>>,
    /// For a dataset-version trigger (docs/native-port/19 T2) the dataset the state was made for, and the version seen at the last look
    /// (none: not looked since the Studio took the last over). A pipeline has one trigger, so this state holds one kind of look.
    #[serde(default)]
    pub dataset: String,
    #[serde(default)]
    pub version: Option<String>,
    /// The last run it made, if the Studio has not noted it yet.
    #[serde(default)]
    pub note: Option<RunNote>,
}

pub fn load_state(root: &Path, pipeline_id: &str) -> Option<FileState> {
    let path = plan::pipeline_folder(root, pipeline_id).ok()?.join(STATE_FILE);
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

/// Written beside it, then moved over it: a crash leaves the state as it was, never half of it.
pub fn save_state(root: &Path, pipeline_id: &str, state: &FileState) -> Result<(), String> {
    let folder = plan::pipeline_folder(root, pipeline_id)?;
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())? + "\n";
    let partial = folder.join(format!("{STATE_FILE}.partial"));
    fs::write(&partial, text).map_err(|e| e.to_string())?;
    fs::rename(&partial, folder.join(STATE_FILE)).map_err(|e| e.to_string())
}

/// The Studio has taken the state over: nothing is kept.
pub fn clear_state(root: &Path, pipeline_id: &str) -> Result<(), String> {
    let path = plan::pipeline_folder(root, pipeline_id)?.join(STATE_FILE);
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// What the native clock kept for each pipeline of the project, by pipeline id.
pub fn states(root: &Path) -> std::collections::HashMap<String, FileState> {
    let Ok(entries) = fs::read_dir(root.join(".dlway").join("pipelines")) else { return Default::default() };
    entries
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().into_owned();
            load_state(root, &id).map(|state| (id, state))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(name: &str, modified_ms: i64) -> Listed {
        Listed { path: format!("incoming/{name}"), name: name.into(), modified_ms }
    }

    fn trigger(pattern: &str, seen: Option<&[&str]>) -> FileTrigger {
        FileTrigger { folder: "incoming".into(), pattern: pattern.into(), seen: seen.map(|s| s.iter().map(|x| x.to_string()).collect()) }
    }

    #[test]
    fn patterns_match_as_the_studios_do() {
        // The cases of __tests__/pipelines/filePattern.test.ts, and the characters a regular expression would have escaped.
        for (pattern, name, expected) in [
            ("", "anything.txt", true),
            ("   ", "anything.txt", true),
            ("*.csv", "orders.csv", true),
            ("*.csv", "ORDERS.CSV", true),
            ("*.csv", "orders.csv.bak", false),
            ("*.csv", "csv", false),
            ("orders_??.xlsx", "orders_01.xlsx", true),
            ("orders_??.xlsx", "orders_1.xlsx", false),
            ("orders_??.xlsx", "orders_123.xlsx", false),
            ("a.b", "aXb", false),
            ("a.b", "a.b", true),
            ("(x)+[y].csv", "(x)+[y].csv", true),
            ("(x)+[y].csv", "xy.csv", false),
            ("$5*", "$5 off.txt", true),
            ("*", "", true),
            ("?", "", false),
            ("*a*b*", "xxaxxbxx", true),
            ("*a*b*", "xxbxxaxx", false),
            ("*abc", "ababc", true),
            ("a*", "a", true),
            (" *.csv ", "x.csv", true),
        ] {
            assert_eq!(matches_pattern(pattern, name), expected, "{pattern:?} against {name:?}");
        }
    }

    #[test]
    fn a_file_trigger_is_read_from_the_plan_only_when_it_is_on() {
        let plan = |trigger: serde_json::Value| -> Plan {
            serde_json::from_value(serde_json::json!({ "format": 1, "pipelineId": "p", "name": "P", "revisionId": "r", "revisionNumber": 1, "loweredAt": 0, "trigger": trigger })).unwrap()
        };
        assert_eq!(file_trigger(&plan(serde_json::json!(null))), None);
        assert_eq!(file_trigger(&plan(serde_json::json!({ "kind": "daily", "enabled": true }))), None);
        assert_eq!(file_trigger(&plan(serde_json::json!({ "kind": "fileArrival", "folder": "incoming", "enabled": false }))), None);
        let on = file_trigger(&plan(serde_json::json!({ "kind": "fileArrival", "folder": "incoming", "pattern": "*.csv", "seen": ["incoming/a.csv"], "enabled": true }))).unwrap();
        assert_eq!(on, trigger("*.csv", Some(&["incoming/a.csv"])));
        // Not looked at yet: no seen at all, which is not an empty list.
        assert_eq!(file_trigger(&plan(serde_json::json!({ "kind": "fileArrival", "folder": "incoming", "enabled": true }))).unwrap().seen, None);
    }

    #[test]
    fn the_first_look_notes_what_is_there_and_starts_nothing() {
        let listing = [listed("a.csv", 0), listed("b.txt", 0), listed("c.csv", 0)];
        assert_eq!(look(&trigger("*.csv", None), None, &listing, 100_000), Look::First { seen: vec!["incoming/a.csv".into(), "incoming/c.csv".into()] });
    }

    #[test]
    fn new_files_come_oldest_first_and_a_file_still_being_written_waits() {
        let listing = [listed("a.csv", 1_000), listed("b.csv", 5_000), listed("c.csv", 3_000), listed("d.csv", 99_500), listed("e.txt", 2_000)];
        let seen = vec!["incoming/a.csv".to_string()];
        let found = look(&trigger("*.csv", None), Some(&seen), &listing, 100_000);
        assert_eq!(
            found,
            Look::Looked {
                new: vec!["incoming/c.csv".into(), "incoming/b.csv".into()],
                // d.csv was written half a second ago: not recorded, so the next look finds it.
                seen: vec!["incoming/a.csv".into(), "incoming/b.csv".into(), "incoming/c.csv".into()],
                waiting: true,
            }
        );
        // A second later it is there to run.
        let later = look(&trigger("*.csv", None), Some(&["incoming/a.csv".into(), "incoming/b.csv".into(), "incoming/c.csv".into()]), &listing, 101_000);
        assert_eq!(later, Look::Looked { new: vec!["incoming/d.csv".into()], seen: vec!["incoming/a.csv".into(), "incoming/b.csv".into(), "incoming/c.csv".into(), "incoming/d.csv".into()], waiting: false });
    }

    #[test]
    fn a_file_that_is_gone_is_forgotten_so_putting_it_back_is_a_new_arrival() {
        let seen = vec!["incoming/a.csv".to_string(), "incoming/b.csv".to_string()];
        let after = look(&trigger("*.csv", None), Some(&seen), &[listed("a.csv", 0)], 100_000);
        assert_eq!(after, Look::Looked { new: vec![], seen: vec!["incoming/a.csv".into()], waiting: false });
        let back = look(&trigger("*.csv", None), Some(&["incoming/a.csv".into()]), &[listed("a.csv", 0), listed("b.csv", 50_000)], 100_000);
        assert_eq!(back, Look::Looked { new: vec!["incoming/b.csv".into()], seen: vec!["incoming/a.csv".into(), "incoming/b.csv".into()], waiting: false });
    }

    #[test]
    fn a_folder_is_listed_by_name_with_the_files_only() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(list_folder(root.path(), "incoming").unwrap(), vec![]);
        fs::create_dir_all(root.path().join("incoming/sub")).unwrap();
        fs::write(root.path().join("incoming/b.csv"), "x").unwrap();
        fs::write(root.path().join("incoming/A.csv"), "x").unwrap();
        let names: Vec<String> = list_folder(root.path(), "incoming").unwrap().into_iter().map(|f| f.path).collect();
        assert_eq!(names, ["incoming/A.csv", "incoming/b.csv"]);
        assert!(list_folder(root.path(), "../outside").is_err());
        assert!(list_folder(root.path(), ".dlway").is_err());
    }

    #[test]
    fn what_the_clock_saw_is_kept_beside_the_plan_until_the_studio_takes_it() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(load_state(root.path(), "p1"), None);
        let state = FileState { folder: "incoming".into(), pattern: "*.csv".into(), seen: Some(vec!["incoming/a.csv".into()]), note: Some(RunNote { at: 5, status: "succeeded".into(), message: "Ran without the Studio: saved out/a.csv.".into() }), ..Default::default() };
        save_state(root.path(), "p1", &state).unwrap();
        assert_eq!(load_state(root.path(), "p1"), Some(state.clone()));
        assert_eq!(states(root.path()).get("p1"), Some(&state));
        clear_state(root.path(), "p1").unwrap();
        clear_state(root.path(), "p1").unwrap();
        assert_eq!(load_state(root.path(), "p1"), None);
        assert!(save_state(root.path(), "../x", &state).is_err());
    }
}
