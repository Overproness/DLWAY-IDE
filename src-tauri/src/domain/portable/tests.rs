use super::*;
use std::fs;

/// A folder under the system temp directory that is removed when the test ends.
struct Scratch(PathBuf);
impl Scratch {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("dlway-portable-test-{tag}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn index_text(extra_runs: &str, portable: bool) -> String {
    let not_portable = if portable { "[]" } else { r#"[{"nodeId":"n1","reason":"LSTM is not in the portable format"}]"# };
    format!(
        r#"{{
  "format": "dlway-project", "formatVersion": 1, "id": "proj_demo", "name": "Demo", "revision": 3,
  "writer": {{ "app": "web-studio", "version": "1.0.0", "at": "2026-11-01T00:00:00.000Z" }},
  "designs": [{{ "id": "mg_1", "slug": "mlp", "path": "dlway/designs/mlp", "irHash": "sha256:{h}", "portable": {portable}, "notPortable": {not_portable} }}],
  "datasets": [{{ "id": "ds_1", "slug": "iris", "versions": [{{ "id": "dsv_1", "number": 1, "path": "dlway/datasets/iris/v1", "contentHash": "sha256:{h2}", "rows": 150, "bytes": 3027, "storage": "folder" }}] }}],
  "runs": [{extra_runs}],
  "files": {{}}
}}"#,
        h = "a".repeat(64),
        h2 = "b".repeat(64),
    )
}

/// A project folder with one portable design that has a runner, one dataset version and (optionally) a pending run.
fn make_project(dir: &Path, pending: bool) {
    write(&dir.join("dlway.json"), &index_text("", true));
    write(&dir.join("dlway/designs/mlp/pytorch/runner/train.py"), "# the runner");
    write(&dir.join("dlway/designs/mlp/ir.json"), r#"{ "irVersion": 1, "training": { "epochs": 7, "batchSize": 16, "seed": 1234 } }"#);
    if pending {
        write(&dir.join("dlway/runs/run_pending_1/config.json"), &config_text("run_pending_1", 20));
    }
}

fn config_text(id: &str, epochs: u64) -> String {
    format!(
        r#"{{ "formatVersion": 1, "id": "{id}", "designId": "mg_1", "irHash": "sha256:{h}", "datasetVersionId": "dsv_1", "dataContentHash": "sha256:{h2}",
  "training": {{ "epochs": {epochs}, "batchSize": 16, "seed": 1234 }}, "startFrom": "dlway/runs/earlier/weights.safetensors", "createdBy": {{ "app": "web-studio" }} }}"#,
        h = "a".repeat(64),
        h2 = "b".repeat(64),
    )
}

// ── headers ──

#[test]
fn the_header_is_checked_before_anything_else() {
    assert_eq!(check_header(&json!({ "format": "dlway-project", "formatVersion": 1 })), Ok(1));
    assert!(check_header(&json!({ "format": "something-else", "formatVersion": 1 })).unwrap_err().contains("something-else"));
    assert!(check_header(&json!({ "formatVersion": 1 })).unwrap_err().contains("no \"format\""));
    assert!(check_header(&json!({ "format": "dlway-project" })).unwrap_err().contains("formatVersion"));
    assert!(check_header(&json!({ "format": "dlway-project", "formatVersion": 0 })).is_err());
    assert!(check_header(&json!({ "format": "dlway-project", "formatVersion": "1" })).is_err());
    let newer = check_header(&json!({ "format": "dlway-project", "formatVersion": 2 })).unwrap_err();
    assert!(newer.contains("version 2") && newer.contains("Update DLWAY Desktop"), "{newer}");
}

#[test]
fn paths_and_ids_that_could_leave_the_folder_are_refused() {
    for good in ["dlway/designs/mlp", "a", "a/b.c/d-e_f"] {
        assert!(is_safe_relative_path(good), "{good}");
    }
    for bad in ["", "/etc", "../x", "a/../b", "a//b", "./a", "a/.", "C:/x", "a\\b", "a/b\n", "a/"] {
        assert!(!is_safe_relative_path(bad), "{bad:?}");
    }
    for good in ["proj_demo", "run-1.2", "a"] {
        assert!(is_safe_id(good), "{good}");
    }
    for bad in ["", ".hidden", "a/b", "a\\b", "..", "a b", "x:y", &"a".repeat(121)] {
        assert!(!is_safe_id(bad), "{bad:?}");
    }
}

// ── D-1 ──

#[test]
fn a_project_folder_is_read_and_its_index_checked() {
    let dir = Scratch::new("read");
    make_project(dir.path(), true);
    let project = read_project(dir.path()).unwrap();
    assert_eq!((project.id.as_str(), project.name.as_str(), project.revision, project.format_version), ("proj_demo", "Demo", 3, 1));
    assert_eq!(project.writer_app, "web-studio");
    assert_eq!(project.designs.len(), 1);
    assert_eq!(project.designs[0].slug, "mlp");
    assert!(project.designs[0].portable);
    assert_eq!(project.datasets[0].rows, Some(150));
    assert!(project.problems.is_empty(), "{:?}", project.problems);
}

#[test]
fn a_folder_that_is_not_a_project_says_so() {
    let dir = Scratch::new("none");
    assert!(read_project(dir.path()).unwrap_err().contains("no dlway.json"));
    write(&dir.path().join("dlway.json"), "{ not json");
    assert!(read_project(dir.path()).unwrap_err().contains("not valid JSON"));
    write(&dir.path().join("dlway.json"), r#"{ "format": "dlway-project", "formatVersion": 9 }"#);
    assert!(read_project(dir.path()).unwrap_err().contains("version 9"));
}

#[test]
fn a_byte_order_mark_does_not_stop_a_project_from_opening() {
    let dir = Scratch::new("bom");
    write(&dir.path().join("dlway.json"), &format!("\u{feff}{}", index_text("", true)));
    assert!(read_project(dir.path()).is_ok());
}

#[test]
fn a_design_path_that_leaves_the_folder_is_refused() {
    let dir = Scratch::new("escape");
    write(&dir.path().join("dlway.json"), &index_text("", true).replace("dlway/designs/mlp", "../elsewhere"));
    assert!(read_project(dir.path()).unwrap_err().contains("leaves the project folder"));
}

#[test]
fn a_stale_index_is_reported_not_thrown() {
    let dir = Scratch::new("stale");
    let runs = r#"{ "id": "r1", "path": "dlway/runs/r1", "designId": "mg_gone", "datasetVersionId": "dsv_gone", "runtime": "native-pytorch", "status": "completed" }"#;
    write(&dir.path().join("dlway.json"), &index_text(runs, true));
    let project = read_project(dir.path()).unwrap();
    assert_eq!(project.problems.len(), 2, "{:?}", project.problems);
    assert!(project.problems.iter().any(|p| p.contains("mg_gone")));
    assert!(project.problems.iter().any(|p| p.contains("dsv_gone")));
    // portable contradicting its blockers is a problem too
    let contradictory = index_text("", false).replace("\"portable\": false", "\"portable\": true");
    write(&dir.path().join("dlway.json"), &contradictory);
    assert!(read_project(dir.path()).unwrap().problems.iter().any(|p| p.contains("portable")));
}

#[test]
fn a_browser_only_design_lists_why() {
    let dir = Scratch::new("browser-only");
    write(&dir.path().join("dlway.json"), &index_text("", false));
    let project = read_project(dir.path()).unwrap();
    assert!(!project.designs[0].portable);
    assert_eq!(project.designs[0].not_portable, vec!["LSTM is not in the portable format".to_string()]);
    assert!(project.problems.is_empty());
}

// ── D-2 ──

#[test]
fn the_registry_remembers_where_a_project_is_and_forgets_a_moved_one() {
    let dir = Scratch::new("registry");
    let project_dir = dir.path().join("my project");
    make_project(&project_dir, false);
    let file = dir.path().join("home").join("portable-projects.json");
    assert_eq!(registry::lookup(&file, "proj_demo"), None);

    let project = read_project(&project_dir).unwrap();
    registry::remember(&file, &project, 1_000).unwrap();
    assert_eq!(registry::lookup(&file, "proj_demo"), Some(project_dir.clone()));
    assert_eq!(registry::list(&file).len(), 1);

    // the same id opened from a second folder replaces the first
    let copy = dir.path().join("copy");
    make_project(&copy, false);
    registry::remember(&file, &read_project(&copy).unwrap(), 2_000).unwrap();
    assert_eq!(registry::lookup(&file, "proj_demo"), Some(copy.clone()));

    // a folder that now holds another project is not that project
    write(&copy.join("dlway.json"), &index_text("", true).replace("proj_demo", "proj_other"));
    assert_eq!(registry::lookup(&file, "proj_demo"), None);
    assert!(registry::list(&file).is_empty());

    registry::remember(&file, &read_project(&project_dir).unwrap(), 3_000).unwrap();
    registry::forget(&file, "proj_demo").unwrap();
    assert_eq!(registry::lookup(&file, "proj_demo"), None);
}

#[test]
fn a_registry_that_cannot_be_read_is_an_empty_one() {
    let dir = Scratch::new("registry-bad");
    let file = dir.path().join("portable-projects.json");
    write(&file, "garbage");
    assert_eq!(registry::load(&file), Registry::default());
    assert_eq!(registry::lookup(&file, "anything"), None);
}

#[test]
fn the_registry_lists_the_newest_first() {
    let dir = Scratch::new("registry-order");
    let file = dir.path().join("r.json");
    let a = dir.path().join("a");
    let b = dir.path().join("b");
    make_project(&a, false);
    make_project(&b, false);
    write(&b.join("dlway.json"), &index_text("", true).replace("proj_demo", "proj_two"));
    registry::remember(&file, &read_project(&a).unwrap(), 10).unwrap();
    registry::remember(&file, &read_project(&b).unwrap(), 20).unwrap();
    let ids: Vec<String> = registry::list(&file).into_iter().map(|(id, _)| id).collect();
    assert_eq!(ids, vec!["proj_two".to_string(), "proj_demo".to_string()]);
}

// ── D-3 ──

#[test]
fn the_link_carries_ids_and_nothing_that_could_be_a_path() {
    assert_eq!(parse_deep_link("dlway://open?project=proj_demo&run=run_1").unwrap(), DeepLink { project: "proj_demo".into(), run: Some("run_1".into()) });
    assert_eq!(parse_deep_link("  dlway://open?project=proj_demo  ").unwrap(), DeepLink { project: "proj_demo".into(), run: None });
    assert_eq!(parse_deep_link("dlway://open?run=r&project=p&extra=1").unwrap(), DeepLink { project: "p".into(), run: Some("r".into()) });
    for bad in [
        "https://example.com/open?project=a",
        "dlway://delete?project=a",
        "dlway://open",
        "dlway://open?run=r",
        "dlway://open?project=",
        "dlway://open?project=../../etc",
        "dlway://open?project=a%2Fb",
        "dlway://open?project=%2e%2e",
        "dlway://open?project=a&run=..%5Cx",
        "dlway://open?project=a&run=x/y",
        "not a url",
        "",
    ] {
        assert!(parse_deep_link(bad).is_err(), "{bad:?} should be refused");
    }
}

// ── D-6 ──

fn epoch(n: u64, total: u64, loss: f64) -> String {
    format!("{{\"kind\": \"epoch\", \"t\": {}, \"epoch\": {n}, \"totalEpochs\": {total}, \"loss\": {loss}, \"valLoss\": {}, \"accuracy\": 0.5, \"valAccuracy\": 0.6}}\n", 1000 + n, loss + 0.1)
}

fn finished_run_json(id: &str, status: &str) -> String {
    format!(
        r#"{{ "id": "{id}", "designId": "mg_1", "datasetVersionId": "dsv_1", "runtime": "native-pytorch", "status": "{status}", "hardware": {{ "device": "cuda:0" }},
  "metrics": {{ "loss": 0.2, "valLoss": 0.3, "accuracy": 0.9, "valAccuracy": 0.8 }}, "durationMs": 1234.0,
  "error": {{ "code": "OUT_OF_MEMORY", "message": "nothing smaller fits" }} }}"#
    )
}

#[test]
fn runs_are_listed_in_the_states_the_web_studio_shows() {
    let dir = Scratch::new("runs");
    make_project(dir.path(), true); // run_pending_1: config only
    let runs = dir.path().join("dlway/runs");
    // finished and completed, with a checkpoint left behind (it still cannot be resumed)
    write(&runs.join("run_done/config.json"), &config_text("run_done", 5));
    write(&runs.join("run_done/run.json"), &finished_run_json("run_done", "completed"));
    write(&runs.join("run_done/checkpoint.pt"), "x");
    // completed with an ONNX model that is there, and one whose model.onnx is gone
    write(&runs.join("run_onnx/config.json"), &config_text("run_onnx", 5));
    write(&runs.join("run_onnx/run.json"), &finished_run_json("run_onnx", "completed").replacen("\"durationMs\"", "\"artifacts\": { \"onnx\": { \"path\": \"dlway/runs/run_onnx/model.onnx\" } }, \"durationMs\"", 1));
    write(&runs.join("run_onnx/model.onnx"), "x");
    write(&runs.join("run_lost/config.json"), &config_text("run_lost", 5));
    write(&runs.join("run_lost/run.json"), &finished_run_json("run_lost", "completed").replacen("\"durationMs\"", "\"artifacts\": { \"onnx\": { \"path\": \"dlway/runs/run_lost/model.onnx\" } }, \"durationMs\"", 1));
    // stopped, with a checkpoint: can resume
    write(&runs.join("run_stopped/config.json"), &config_text("run_stopped", 5));
    write(&runs.join("run_stopped/run.json"), &finished_run_json("run_stopped", "stopped"));
    write(&runs.join("run_stopped/checkpoint.pt"), "x");
    // failed: the note carries the reason
    write(&runs.join("run_failed/config.json"), &config_text("run_failed", 5));
    write(&runs.join("run_failed/run.json"), &finished_run_json("run_failed", "failed"));
    // an event log, no run.json
    write(&runs.join("run_live/config.json"), &config_text("run_live", 10));
    write(&runs.join("run_live/events.jsonl"), &format!("{{\"kind\":\"started\",\"t\":1,\"device\":\"cuda:0\"}}\n{}{}", epoch(1, 10, 0.9), epoch(2, 10, 0.7)));
    write(&runs.join("run_live/checkpoint.pt"), "x");
    // a run.json that names another run, and one that is not JSON, and a folder that is nothing
    write(&runs.join("run_liar/run.json"), &finished_run_json("someone_else", "completed"));
    write(&runs.join("run_garbage/run.json"), "{ nope");
    fs::create_dir_all(runs.join("run_empty")).unwrap();
    // a folder whose name could be a path is skipped
    fs::create_dir_all(runs.join(".hidden")).unwrap();

    let live_time = modified_ms(&runs.join("run_live/events.jsonl")).unwrap();
    let by_id = |list: &[RunInfo], id: &str| list.iter().find(|r| r.id == id).cloned().unwrap_or_else(|| panic!("no {id} in {:?}", list.iter().map(|r| &r.id).collect::<Vec<_>>()));

    // just after the log was written, the run is running somewhere
    let now = scan_runs(dir.path(), live_time + 1_000);
    assert!(now.iter().all(|r| r.id != ".hidden"));
    let live = by_id(&now, "run_live");
    assert_eq!((live.state.as_str(), live.epochs_done, live.total_epochs, live.device.as_deref()), ("running", Some(2), Some(10), Some("cuda:0")));
    assert_eq!(live.loss, Some(0.7));
    assert!(!live.can_resume);

    // an hour later it is quiet: incomplete, and a checkpoint says it can be resumed
    let later = scan_runs(dir.path(), live_time + 60 * 60 * 1000);
    let quiet = by_id(&later, "run_live");
    assert_eq!(quiet.state, "incomplete");
    assert!(quiet.can_resume);

    let pending = by_id(&later, "run_pending_1");
    assert_eq!((pending.state.as_str(), pending.total_epochs, pending.design_id.as_deref()), ("not-started", Some(20), Some("mg_1")));

    let done = by_id(&later, "run_done");
    assert_eq!((done.state.as_str(), done.status.as_deref(), done.runtime.as_deref(), done.device.as_deref()), ("finished", Some("completed"), Some("native-pytorch"), Some("cuda:0")));
    assert_eq!((done.val_accuracy, done.duration_ms), (Some(0.8), Some(1234.0)));
    assert!(!done.can_resume, "a completed run cannot be resumed");
    assert_eq!(done.onnx, None);
    assert_eq!(by_id(&later, "run_onnx").onnx.as_deref(), Some("dlway/runs/run_onnx/model.onnx"));
    assert_eq!(by_id(&later, "run_lost").onnx, None, "a model.onnx that is not there is not offered");

    assert!(by_id(&later, "run_stopped").can_resume);
    let failed = by_id(&later, "run_failed");
    assert_eq!((failed.status.as_deref(), failed.note.as_deref()), (Some("failed"), Some("nothing smaller fits")));
    assert!(!failed.can_resume);

    assert_eq!(by_id(&later, "run_liar").state, "unreadable");
    assert!(by_id(&later, "run_liar").note.unwrap().contains("another run"));
    assert_eq!(by_id(&later, "run_garbage").state, "unreadable");
    assert_eq!(by_id(&later, "run_empty").state, "unreadable");
}

#[test]
fn a_project_with_no_runs_folder_has_no_runs() {
    let dir = Scratch::new("no-runs");
    write(&dir.path().join("dlway.json"), &index_text("", true));
    assert!(scan_runs(dir.path(), 0).is_empty());
}

// ── D-5 events ──

#[test]
fn the_event_tail_returns_whole_lines_and_where_to_continue() {
    let dir = Scratch::new("events");
    let file = dir.path().join("events.jsonl");
    assert_eq!(tail_events(&file, 0).unwrap(), (Vec::new(), 0));

    write(&file, &format!("{}{}", epoch(1, 3, 0.9), "{\"kind\": \"epoch\", \"epoch\": 2")); // the second line is half written
    let (first, offset) = tail_events(&file, 0).unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0]["epoch"], 1);
    assert_eq!(offset as usize, epoch(1, 3, 0.9).len());

    // nothing new yet
    assert_eq!(tail_events(&file, offset).unwrap(), (Vec::new(), offset));

    // the line is finished, another comes, and a line that is not JSON is skipped
    let mut handle = fs::OpenOptions::new().append(true).open(&file).unwrap();
    handle.write_all(b", \"totalEpochs\": 3, \"loss\": 0.5}\nnot json at all\n\n").unwrap();
    handle.write_all(epoch(3, 3, 0.4).as_bytes()).unwrap();
    drop(handle);
    let (more, offset2) = tail_events(&file, offset).unwrap();
    assert_eq!(more.iter().map(|e| e["epoch"].as_u64().unwrap()).collect::<Vec<_>>(), vec![2, 3]);
    assert_eq!(offset2, fs::metadata(&file).unwrap().len());

    // a file that was replaced by a shorter one starts again from the top
    write(&file, &epoch(9, 9, 0.1));
    let (again, offset3) = tail_events(&file, offset2).unwrap();
    assert_eq!(again.len(), 1);
    assert_eq!(offset3, fs::metadata(&file).unwrap().len());
}

#[test]
fn asking_a_run_to_stop_writes_the_file_the_runner_looks_for() {
    let dir = Scratch::new("stop");
    let run = dir.path().join("run_x");
    assert!(request_stop(&run).is_err());
    fs::create_dir_all(&run).unwrap();
    request_stop(&run).unwrap();
    assert!(run.join(STOP_FILE).is_file());
}

// ── D-5 making a run ──

#[test]
fn a_run_the_web_studio_prepared_is_started_as_it_is() {
    let dir = Scratch::new("prep-existing");
    make_project(dir.path(), true);
    let prepared = prepare_run(dir.path(), Some("mg_1"), Some("run_pending_1"), 0).unwrap();
    assert_eq!(prepared, PreparedRun { run_id: "run_pending_1".into(), design_slug: "mlp".into(), run_path: "dlway/runs/run_pending_1".into(), train_script: "dlway/designs/mlp/pytorch/runner/train.py".into(), reused: true });
    // it did not make another folder
    assert_eq!(fs::read_dir(dir.path().join("dlway/runs")).unwrap().count(), 1);
}

#[test]
fn a_finished_run_is_never_started_again_and_an_unknown_one_says_so() {
    let dir = Scratch::new("prep-finished");
    make_project(dir.path(), true);
    write(&dir.path().join("dlway/runs/run_pending_1/run.json"), &finished_run_json("run_pending_1", "completed"));
    assert!(prepare_run(dir.path(), None, Some("run_pending_1"), 0).unwrap_err().contains("never overwritten"));
    assert!(prepare_run(dir.path(), None, Some("run_nope"), 0).unwrap_err().contains("no config.json"));
    assert!(prepare_run(dir.path(), None, Some("../x"), 0).unwrap_err().contains("not safe"));
}

#[test]
fn a_new_run_copies_the_newest_config_of_the_design_with_a_new_id_and_random_weights() {
    let dir = Scratch::new("prep-new");
    make_project(dir.path(), true);
    let prepared = prepare_run(dir.path(), None, None, 1_800_000_000_000).unwrap();
    assert!(!prepared.reused);
    assert!(prepared.run_id.starts_with("run_desktop_2027"), "{}", prepared.run_id);
    assert!(is_safe_id(&prepared.run_id));
    let config = read_json(&dir.path().join(&prepared.run_path).join("config.json")).unwrap();
    assert_eq!(config["id"], prepared.run_id.as_str());
    assert_eq!(config["training"]["epochs"], 20, "the settings are the copied run's");
    assert_eq!(config["dataContentHash"], format!("sha256:{}", "b".repeat(64)));
    assert_eq!(config["startFrom"], Value::Null, "a fresh run does not inherit a warm start");
    assert_eq!(config["createdBy"]["app"], "desktop");
    // the earlier config is untouched (D-7)
    assert_eq!(read_json(&dir.path().join("dlway/runs/run_pending_1/config.json")).unwrap()["startFrom"], "dlway/runs/earlier/weights.safetensors");
}

#[test]
fn a_design_that_never_had_a_run_gets_a_config_from_its_ir_and_the_newest_data() {
    let dir = Scratch::new("prep-compose");
    make_project(dir.path(), false);
    let prepared = prepare_run(dir.path(), Some("mg_1"), None, 5).unwrap();
    let config = read_json(&dir.path().join(&prepared.run_path).join("config.json")).unwrap();
    assert_eq!(config["designId"], "mg_1");
    assert_eq!(config["datasetVersionId"], "dsv_1");
    assert_eq!(config["training"]["epochs"], 7);
    assert_eq!(config["irHash"], format!("sha256:{}", "a".repeat(64)));
}

#[test]
fn a_design_without_a_runner_or_that_is_browser_only_is_refused_with_a_reason() {
    let dir = Scratch::new("prep-refuse");
    make_project(dir.path(), false);
    fs::remove_file(dir.path().join("dlway/designs/mlp/pytorch/runner/train.py")).unwrap();
    assert!(prepare_run(dir.path(), None, None, 0).unwrap_err().contains("has no runner"));
    make_project(dir.path(), false);
    write(&dir.path().join("dlway.json"), &index_text("", false));
    assert!(prepare_run(dir.path(), None, None, 0).unwrap_err().contains("only runs in the browser"));
    assert!(prepare_run(dir.path(), Some("mg_missing"), None, 0).unwrap_err().contains("no design"));
}

#[test]
fn data_too_large_to_copy_stops_a_run_before_it_starts() {
    let dir = Scratch::new("prep-external");
    make_project(dir.path(), false);
    write(&dir.path().join("dlway.json"), &index_text("", true).replace("\"storage\": \"folder\"", "\"storage\": \"external\""));
    assert!(prepare_run(dir.path(), None, None, 0).unwrap_err().contains("not in the folder"));
}

// ── D-7 ──

#[test]
fn a_finished_run_is_recorded_in_the_index_once_and_only_the_index_changes() {
    let dir = Scratch::new("record");
    make_project(dir.path(), true);
    // no run.json yet: nothing to record
    assert_eq!(record_run(dir.path(), "run_pending_1", 10).unwrap(), false);
    write(&dir.path().join("dlway/runs/run_pending_1/run.json"), &finished_run_json("run_pending_1", "completed"));
    let before_config = fs::read(dir.path().join("dlway/runs/run_pending_1/config.json")).unwrap();

    assert_eq!(record_run(dir.path(), "run_pending_1", 1_800_000_000_000).unwrap(), true);
    let index = read_index(dir.path()).unwrap();
    assert_eq!(index["revision"], 4);
    assert_eq!(index["writer"]["app"], "desktop");
    assert_eq!(index["runs"][0]["id"], "run_pending_1");
    assert_eq!(index["runs"][0]["status"], "completed");
    assert_eq!(index["runs"][0]["runtime"], "native-pytorch");
    assert_eq!(index["runs"][0]["path"], "dlway/runs/run_pending_1");
    assert!(index["files"]["dlway/runs/run_pending_1/config.json"].as_str().unwrap().starts_with("sha256:"));
    // the project is still a project the checks accept, with nothing reported
    assert!(read_project(dir.path()).unwrap().problems.is_empty());
    // the run's own files were not touched
    assert_eq!(fs::read(dir.path().join("dlway/runs/run_pending_1/config.json")).unwrap(), before_config);

    // recording the same run again changes nothing
    assert_eq!(record_run(dir.path(), "run_pending_1", 2).unwrap(), false);
    assert_eq!(read_index(dir.path()).unwrap()["revision"], 4);
}

#[test]
fn a_run_json_for_another_run_or_an_unsafe_id_is_not_recorded() {
    let dir = Scratch::new("record-bad");
    make_project(dir.path(), true);
    write(&dir.path().join("dlway/runs/run_pending_1/run.json"), &finished_run_json("someone_else", "completed"));
    assert_eq!(record_run(dir.path(), "run_pending_1", 1).unwrap(), false);
    assert!(record_run(dir.path(), "../escape", 1).is_err());
}

#[test]
fn a_newer_project_is_not_written_to() {
    let dir = Scratch::new("record-newer");
    make_project(dir.path(), true);
    write(&dir.path().join("dlway/runs/run_pending_1/run.json"), &finished_run_json("run_pending_1", "completed"));
    write(&dir.path().join("dlway.json"), &index_text("", true).replace("\"formatVersion\": 1", "\"formatVersion\": 2"));
    let before = fs::read(dir.path().join("dlway.json")).unwrap();
    assert!(record_run(dir.path(), "run_pending_1", 1).is_err());
    assert_eq!(fs::read(dir.path().join("dlway.json")).unwrap(), before);
}

#[test]
fn hashing_and_atomic_writes() {
    let dir = Scratch::new("hash");
    let file = dir.path().join("a.txt");
    write_atomic(&file, b"abc").unwrap();
    assert_eq!(sha256_file(&file).unwrap(), "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    write_atomic(&file, b"abcd").unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"abcd");
    // no temporary file is left behind
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    assert!(sha256_file(&dir.path().join("missing")).is_err());
}

#[test]
fn paths_are_kept_inside_the_project() {
    let root = Path::new("/p");
    assert_eq!(inside(root, "dlway/runs/a").unwrap(), root.join("dlway/runs/a"));
    assert!(inside(root, "../x").is_err());
    assert!(inside(root, "a/../../x").is_err());
    assert!(inside(root, "/etc").is_err());
}

#[test]
fn run_ids_and_times_are_made_the_way_the_web_studio_can_read_them() {
    assert_eq!(iso_from_ms(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(iso_from_ms(1_800_000_000_123), "2027-01-15T08:00:00.123Z");
    let a = new_run_id(1_800_000_000_000);
    let b = new_run_id(1_800_000_000_000);
    assert_ne!(a, b, "two runs made in the same second differ");
    assert!(a.starts_with("run_desktop_20270115_080000_") && is_safe_id(&a), "{a}");
}

// ── D-1 zip ──

fn make_zip(path: &Path, entries: &[(&str, &str)]) {
    use std::io::Write as _;
    let file = fs::File::create(path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    for (name, text) in entries {
        writer.start_file(*name, zip::write::FileOptions::default()).unwrap();
        writer.write_all(text.as_bytes()).unwrap();
    }
    writer.finish().unwrap();
}

#[test]
fn a_project_zip_is_unpacked_next_to_itself_and_opens_as_a_project() {
    let dir = Scratch::new("zip");
    let zip_path = dir.path().join("my-model.dlway-project.zip");
    make_zip(&zip_path, &[("dlway.json", &index_text("", true)), ("dlway/designs/mlp/pytorch/runner/train.py", "# runner"), ("dlway/designs/mlp/ir.json", "{}")]);
    let folder = extract_project_zip(&zip_path).unwrap();
    assert_eq!(folder, dir.path().join("my-model"));
    assert!(folder.join("dlway/designs/mlp/pytorch/runner/train.py").is_file());
    assert_eq!(read_project(&folder).unwrap().id, "proj_demo");
    // a second open never writes into the first folder
    let again = extract_project_zip(&zip_path).unwrap();
    assert_eq!(again, dir.path().join("my-model-2"));
}

#[test]
fn a_zip_that_is_not_a_project_or_would_write_outside_its_folder_is_refused_untouched() {
    let dir = Scratch::new("zip-bad");
    let none = dir.path().join("none.zip");
    make_zip(&none, &[("readme.txt", "hi")]);
    assert!(extract_project_zip(&none).unwrap_err().contains("no dlway.json"));
    assert!(!dir.path().join("none").exists());

    let newer = dir.path().join("newer.zip");
    make_zip(&newer, &[("dlway.json", &index_text("", true).replace("\"formatVersion\": 1", "\"formatVersion\": 2"))]);
    assert!(extract_project_zip(&newer).unwrap_err().contains("version 2"));

    let slip = dir.path().join("slip.zip");
    make_zip(&slip, &[("dlway.json", &index_text("", true)), ("../escaped.txt", "x")]);
    assert!(extract_project_zip(&slip).unwrap_err().contains("outside its folder"));
    assert!(!dir.path().join("slip").exists());
    assert!(!dir.path().parent().unwrap().join("escaped.txt").exists());

    let text = dir.path().join("plain.zip");
    fs::write(&text, "not a zip").unwrap();
    assert!(extract_project_zip(&text).unwrap_err().contains("not a zip"));
}
