//! A new version of a dataset starts a pipeline, without the Studio (docs/native-port/19 T2, docs/mvs/decisions.md D-39).
//!
//! The Studio's scheduler decides what is new by comparing the watched dataset's newest version with the one its trigger last saw
//! (`schedulerTick` in lib/pipelines/runtime/scheduler.ts). New versions are made by the Studio (an import, a pipeline's save, PrepFlow's
//! "Save result"), so its own scheduler is almost always there when one appears. What this covers is a version made in the last seconds before
//! the Studio closes, and a `project.db` changed while no window has it open (a copy of the project folder synchronised from elsewhere,
//! another DLWAY on the same folder once the first has gone).
//!
//! While no Studio module has started that scheduler, Rust does the same from the project's records (`.dlway/project.db`, read without
//! changing it): the newest version, whether a pipeline wrote it directly on top of the last one seen (it is only noted: a pipeline feeding
//! its own trigger would loop), and the version's file, which the plan's "newest version" steps then read. What it saw and did is kept beside
//! the plan (`native-state.json`, the file trigger's state), and the Studio takes it over when a module opens.

use serde_json::Value;

use super::plan::Plan;
use crate::domain::studio::records::Reader;

/// A dataset-version trigger as the plan holds it (`PipelineTriggerConfig` of kind `datasetVersion`).
#[derive(Debug, Clone, PartialEq)]
pub struct VersionTrigger {
    pub dataset_id: String,
    /// The version the Studio last saw (none: it has not looked yet).
    pub last_version_id: Option<String>,
}

/// The plan's trigger, when it is an enabled dataset-version trigger.
pub fn version_trigger(plan: &Plan) -> Option<VersionTrigger> {
    let trigger = plan.trigger.as_ref()?;
    if trigger.get("kind")?.as_str()? != "datasetVersion" || !trigger.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
        return None;
    }
    Some(VersionTrigger {
        dataset_id: trigger.get("datasetId")?.as_str()?.to_owned(),
        last_version_id: trigger.get("lastVersionId").and_then(|v| v.as_str()).map(str::to_owned),
    })
}

/// The newest version of a dataset, as the records say.
#[derive(Debug, Clone, PartialEq)]
pub struct Newest {
    pub version_id: String,
    pub parent_version_id: Option<String>,
    /// A pipeline's run made it (its asset carries the run's id).
    pub written_by_pipeline: bool,
}

/// What a look at the dataset found.
#[derive(Debug, Clone, PartialEq)]
pub enum Look {
    /// The dataset is not there (deleted, or in the trash).
    Gone,
    /// Nobody had looked: this is the newest version now, and nothing starts.
    First(String),
    /// No new version.
    Same,
    /// A new version a pipeline wrote on top of the last one seen: noted, no run.
    Noted(String),
    /// A new version: run for it.
    New(String),
}

/// One look: `basis` is the version seen last (the native state's, else the Studio's).
pub fn look(basis: Option<&str>, newest: Option<&Newest>) -> Look {
    let Some(newest) = newest else { return Look::Gone };
    let Some(basis) = basis else { return Look::First(newest.version_id.clone()) };
    if newest.version_id == basis {
        return Look::Same;
    }
    // One a pipeline itself wrote, directly on top of the last version seen, never starts a run; a pipeline's version stacked on someone else's upload still counts as new data.
    if newest.written_by_pipeline && newest.parent_version_id.as_deref() == Some(basis) {
        return Look::Noted(newest.version_id.clone());
    }
    Look::New(newest.version_id.clone())
}

fn row(reader: &Reader, store: &str, key: &str) -> Option<Value> {
    serde_json::from_str(&reader.value(store, key)?).ok()
}

fn key_of(parts: &[&str]) -> String {
    if parts.len() == 1 {
        Value::String(parts[0].to_owned()).to_string()
    } else {
        Value::Array(parts.iter().map(|p| Value::String((*p).to_owned())).collect()).to_string()
    }
}

/// The newest version of a dataset: none when the dataset is not in the records or is in the trash.
pub fn newest(reader: &Reader, dataset_id: &str) -> Option<Newest> {
    let dataset = row(reader, "datasets", &key_of(&[dataset_id]))?;
    // In the trash, or its bytes moved out into an archive bundle: not read by a run (`resolveDatasetVersion`).
    if ["deletedAt", "archive"].iter().any(|field| dataset.get(*field).map(|v| !v.is_null() && v != &Value::Bool(false)).unwrap_or(false)) {
        return None;
    }
    let version_id = dataset.get("currentVersionId")?.as_str()?.to_owned();
    let version = row(reader, "versions", &key_of(&[&version_id]));
    let asset = row(reader, "assets", &key_of(&[&version_id]));
    Some(Newest {
        parent_version_id: version.as_ref().and_then(|v| v.get("parentVersionId")).and_then(|v| v.as_str()).map(str::to_owned),
        written_by_pipeline: asset.as_ref().and_then(|a| a.get("metadata")).and_then(|m| m.get("pipelineRunId")).map(|v| v.is_string()).unwrap_or(false),
        version_id,
    })
}

/// A version's files, as the plan's "newest version" steps read them.
#[derive(Debug, Clone, PartialEq)]
pub struct VersionFiles {
    pub dataset_id: String,
    pub version_id: String,
    /// Its number among the dataset's versions (the `-v3` of the name a saved copy gets).
    pub version_number: i64,
    /// The file the run reads (its Parquet copy when it has one), relative to the project folder.
    pub read_file: String,
    /// `parquet` when `read_file` is the Parquet copy, else the format of the stored file.
    pub read_format: String,
    /// The stored file (what a "copy" save writes).
    pub stored_file: String,
}

/// The file of a blob in the project's store (`.dlway/store/projects/<project>/blobs/<key>`), relative to the project folder.
fn blob_path(root: &std::path::Path, reader: &Reader, project_id: &str, hash: &str) -> Result<String, String> {
    let blob = row(reader, "blobs", &key_of(&[project_id, hash])).ok_or("a file of the dataset is missing from the project's store.")?;
    if blob.get("legacy").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err("a file of the dataset is kept the old way, which only the Studio reads.".into());
    }
    let name = blob.get("opfsKey").and_then(|v| v.as_str()).filter(|n| !n.is_empty() && !n.contains(['/', '\\'])).ok_or("a file of the dataset has no name in the store.")?;
    // Where the desktop keeps it (the web's `dlway/projects/<id>/blobs` inside `.dlway/store`); one level more is looked for, in case the store keeps a folder of its own.
    for base in [".dlway/store/projects", ".dlway/store/dlway/projects", ".dlway/store"] {
        let candidate = format!("{base}/{project_id}/blobs/{name}");
        if root.join(&candidate).is_file() {
            return Ok(candidate);
        }
    }
    Err("a file of the dataset is not on the disk.".into())
}

/// The files of one version of a dataset, or why a native run cannot read it (the sentence goes in the run's failure and the Studio runs it instead).
pub fn files_of(root: &std::path::Path, reader: &Reader, dataset_id: &str, version_id: &str) -> Result<VersionFiles, String> {
    let project_id = reader.project_id().ok_or("the project's records have no project.")?;
    let version = row(reader, "versions", &key_of(&[version_id])).ok_or("the version is not in the project's records.")?;
    if version.get("status").and_then(|v| v.as_str()).is_some_and(|s| s != "ready") {
        return Err("the version is not ready yet.".into());
    }
    let version_number = version.get("versionNumber").and_then(|v| v.as_i64()).ok_or("the version has no number.")?;
    let tree = version.get("treeId").and_then(|v| v.as_str()).ok_or("the version has no files.")?;
    let path = version.get("primaryAssetPath").and_then(|v| v.as_str()).ok_or("the version has no file.")?;
    let asset = row(reader, "trees", &key_of(&[tree, path])).ok_or("the version's file is not in the project's records.")?;
    let format = asset.get("formatId").and_then(|v| v.as_str()).unwrap_or_default();
    if format == "partitioned-parquet" {
        return Err("it is kept in partitions, which a native run does not read yet.".into());
    }
    if asset.get("remote").map(|v| !v.is_null()).unwrap_or(false) {
        return Err("it is read in place from a remote source, which only the Studio does.".into());
    }
    let hash_of = |field: &str| asset.get(field).and_then(|r| r.get("hash")).and_then(|h| h.as_str()).map(str::to_owned);
    let (blob, parquet) = (hash_of("blob"), hash_of("parquet"));
    let read_hash = parquet.clone().or_else(|| blob.clone()).ok_or("it has no stored file.")?;
    let stored_hash = blob.or(parquet.clone()).ok_or("it has no stored file.")?;
    Ok(VersionFiles {
        dataset_id: dataset_id.to_owned(),
        version_id: version_id.to_owned(),
        version_number,
        read_file: blob_path(root, reader, &project_id, &read_hash)?,
        read_format: if parquet.is_some() { "parquet".to_owned() } else { format.to_owned() },
        stored_file: blob_path(root, reader, &project_id, &stored_hash)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn newest_of(version: &str, parent: Option<&str>, by_pipeline: bool) -> Newest {
        Newest { version_id: version.into(), parent_version_id: parent.map(str::to_owned), written_by_pipeline: by_pipeline }
    }

    fn plan(trigger: serde_json::Value) -> Plan {
        serde_json::from_value(serde_json::json!({ "format": 1, "pipelineId": "p", "name": "P", "revisionId": "r", "revisionNumber": 1, "loweredAt": 0, "trigger": trigger })).unwrap()
    }

    #[test]
    fn a_version_trigger_is_read_from_the_plan_only_when_it_is_on() {
        assert_eq!(version_trigger(&plan(serde_json::json!(null))), None);
        assert_eq!(version_trigger(&plan(serde_json::json!({ "kind": "fileArrival", "folder": "x", "enabled": true }))), None);
        assert_eq!(version_trigger(&plan(serde_json::json!({ "kind": "datasetVersion", "datasetId": "d1", "enabled": false }))), None);
        assert_eq!(version_trigger(&plan(serde_json::json!({ "kind": "datasetVersion", "datasetId": "d1", "enabled": true }))), Some(VersionTrigger { dataset_id: "d1".into(), last_version_id: None }));
        assert_eq!(
            version_trigger(&plan(serde_json::json!({ "kind": "datasetVersion", "datasetId": "d1", "lastVersionId": "v2", "enabled": true }))),
            Some(VersionTrigger { dataset_id: "d1".into(), last_version_id: Some("v2".into()) })
        );
    }

    #[test]
    fn the_first_look_notes_the_newest_version_and_starts_nothing() {
        assert_eq!(look(None, Some(&newest_of("v2", Some("v1"), false))), Look::First("v2".into()));
        assert_eq!(look(None, None), Look::Gone);
        assert_eq!(look(Some("v1"), None), Look::Gone);
    }

    #[test]
    fn a_new_version_runs_unless_a_pipeline_wrote_it_on_top_of_the_last_one_seen() {
        assert_eq!(look(Some("v2"), Some(&newest_of("v2", Some("v1"), false))), Look::Same);
        assert_eq!(look(Some("v1"), Some(&newest_of("v2", Some("v1"), false))), Look::New("v2".into()));
        // A pipeline's own version, directly on top: noted only.
        assert_eq!(look(Some("v1"), Some(&newest_of("v2", Some("v1"), true))), Look::Noted("v2".into()));
        // A pipeline's version stacked on someone else's upload is new data.
        assert_eq!(look(Some("v1"), Some(&newest_of("v3", Some("v2"), true))), Look::New("v3".into()));
    }

    fn records(root: &std::path::Path, rows: &[(&str, String, serde_json::Value)]) {
        let records = crate::domain::studio::records::Records::default();
        let upserts: Vec<crate::domain::studio::records::Row> = rows
            .iter()
            .map(|(store, key, value)| crate::domain::studio::records::Row { store: (*store).into(), key: key.clone(), hash: "h".into(), value: Some(value.to_string()) })
            .collect();
        records.apply(root, "proj", "Demo", 0, &upserts, &[]).unwrap();
        records.release(root);
    }

    #[test]
    fn the_newest_version_and_its_files_are_read_from_the_projects_records() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join(".dlway/store/projects/proj/blobs")).unwrap();
        std::fs::write(root.path().join(".dlway/store/projects/proj/blobs/k-csv"), "id\n1\n").unwrap();
        std::fs::write(root.path().join(".dlway/store/projects/proj/blobs/k-pq"), "PAR1").unwrap();
        records(
            root.path(),
            &[
                ("datasets", key_of(&["d1"]), serde_json::json!({ "id": "d1", "currentVersionId": "v2" })),
                ("datasets", key_of(&["gone"]), serde_json::json!({ "id": "gone", "currentVersionId": "v9", "deletedAt": 5 })),
                ("versions", key_of(&["v2"]), serde_json::json!({ "id": "v2", "parentVersionId": "v1", "versionNumber": 4, "status": "ready", "treeId": "t2", "primaryAssetPath": "sales.csv" })),
                ("assets", key_of(&["v2"]), serde_json::json!({ "id": "v2", "metadata": { "pipelineRunId": "run1" } })),
                ("trees", key_of(&["t2", "sales.csv"]), serde_json::json!({ "formatId": "csv", "blob": { "hash": "h-csv", "size": 5 }, "parquet": { "hash": "h-pq", "size": 4 } })),
                ("blobs", key_of(&["proj", "h-csv"]), serde_json::json!({ "hash": "h-csv", "opfsKey": "k-csv" })),
                ("blobs", key_of(&["proj", "h-pq"]), serde_json::json!({ "hash": "h-pq", "opfsKey": "k-pq" })),
            ],
        );
        let reader = Reader::open(root.path()).unwrap();
        assert_eq!(newest(&reader, "d1"), Some(Newest { version_id: "v2".into(), parent_version_id: Some("v1".into()), written_by_pipeline: true }));
        assert_eq!(newest(&reader, "gone"), None);
        assert_eq!(newest(&reader, "nothing"), None);
        // The run reads the Parquet copy, and a "copy" save writes the stored file.
        assert_eq!(
            files_of(root.path(), &reader, "d1", "v2").unwrap(),
            VersionFiles { dataset_id: "d1".into(), version_id: "v2".into(), version_number: 4, read_file: ".dlway/store/projects/proj/blobs/k-pq".into(), read_format: "parquet".into(), stored_file: ".dlway/store/projects/proj/blobs/k-csv".into() }
        );
        assert!(files_of(root.path(), &reader, "d1", "v7").unwrap_err().contains("not in the project's records"));
    }

    #[test]
    fn a_run_for_a_new_version_reads_its_file_and_names_what_it_saves_by_its_number() {
        use super::super::run::{run_as_job, run_as_job_on, Target};
        let root = tempfile::tempdir().unwrap();
        let blobs = root.path().join(".dlway/store/projects/proj/blobs");
        std::fs::create_dir_all(&blobs).unwrap();
        std::fs::write(blobs.join("k1"), "id,amount\n1,10\n2,-5\n").unwrap();
        std::fs::write(blobs.join("k2"), "id,amount\n7,3\n8,4\n9,-1\n").unwrap();
        let version = |id: &str, number: i64, parent: Option<&str>, tree: &str| ("versions", key_of(&[id]), serde_json::json!({ "id": id, "versionNumber": number, "status": "ready", "parentVersionId": parent, "treeId": tree, "primaryAssetPath": "sales.csv" }));
        let asset = |tree: &str, hash: &str| ("trees", key_of(&[tree, "sales.csv"]), serde_json::json!({ "formatId": "csv", "blob": { "hash": hash, "size": 1 } }));
        records(
            root.path(),
            &[
                ("datasets", key_of(&["d1"]), serde_json::json!({ "id": "d1", "currentVersionId": "v2" })),
                version("v1", 1, None, "t1"),
                version("v2", 2, Some("v1"), "t2"),
                asset("t1", "h1"),
                asset("t2", "h2"),
                ("blobs", key_of(&["proj", "h1"]), serde_json::json!({ "hash": "h1", "opfsKey": "k1" })),
                ("blobs", key_of(&["proj", "h2"]), serde_json::json!({ "hash": "h2", "opfsKey": "k2" })),
            ],
        );
        // The plan as the Studio last lowered it, when version 1 was the newest.
        let plan: Plan = serde_json::from_value(serde_json::json!({
            "format": 1, "pipelineId": "p1", "name": "Keep sales", "revisionId": "r", "revisionNumber": 1, "loweredAt": 1,
            "trigger": { "kind": "datasetVersion", "datasetId": "d1", "enabled": true, "lastVersionId": "v1" },
            "steps": [
                { "kind": "read", "id": "read", "title": "Read sales.csv", "file": ".dlway/store/projects/proj/blobs/k1", "format": "csv", "reader": "read_csv_auto('@file')", "newestOf": "d1", "version": 1 },
                { "kind": "sql", "id": "clean", "title": "Keep the sales", "sql": "SELECT * FROM \"step_read\" WHERE amount > 0" },
                { "kind": "save", "id": "save", "title": "Save", "from": "clean", "folder": "out", "name": "kept.csv", "format": "csv", "onExisting": "replace" },
                { "kind": "save", "id": "all", "title": "Save sales-v{version}.csv", "from": "read", "folder": "out", "name": "sales-v{version}.csv", "format": "csv", "onExisting": "rename" }
            ],
            "blocked": null
        }))
        .unwrap();
        super::super::plan::save(root.path(), &plan).unwrap();
        let reader = Reader::open(root.path()).unwrap();
        assert_eq!(look(Some("v1"), newest(&reader, "d1").as_ref()), Look::New("v2".into()));
        let files = files_of(root.path(), &reader, "d1", "v2").unwrap();
        drop(reader);
        let imports = root.path().join("cache");
        let jobs = crate::domain::jobs::Jobs::new(crate::domain::jobs::JobStore::open(&root.path().join("jobs.db")).unwrap());
        let report = run_as_job_on(&jobs, root.path(), "p1", &imports, Some(Target::Version(&files)), |_| {}, |_| {}).unwrap();
        assert_eq!(report.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["out/kept.csv", "out/sales-v2.csv"]);
        assert_eq!(std::fs::read_to_string(root.path().join("out/kept.csv")).unwrap(), "id,amount\n7,3\n8,4\n");
        assert_eq!(std::fs::read_to_string(root.path().join("out/sales-v2.csv")).unwrap(), "id,amount\n7,3\n8,4\n9,-1\n");
        assert_eq!(jobs.list(1).remove(0).title, "Running Keep sales for the new version of its dataset");
        // The plan on disk is as lowered; run on its own (a terminal's `run-pipeline`) it reads the version it was lowered with and is named for it.
        let again = run_as_job(&jobs, root.path(), "p1", &imports, |_| {}, |_| {}).unwrap();
        assert_eq!(again.files[1].path, "out/sales-v1.csv");
        assert_eq!(std::fs::read_to_string(root.path().join("out/sales-v1.csv")).unwrap(), "id,amount\n1,10\n2,-5\n");
        assert_eq!(std::fs::read_to_string(root.path().join("out/kept.csv")).unwrap(), "id,amount\n1,10\n");
        drop(jobs);
    }

    #[test]
    fn a_version_a_native_run_cannot_read_is_refused_with_a_sentence() {
        let root = tempfile::tempdir().unwrap();
        records(
            root.path(),
            &[
                ("versions", key_of(&["vp"]), serde_json::json!({ "versionNumber": 1, "treeId": "tp", "primaryAssetPath": "x" })),
                ("trees", key_of(&["tp", "x"]), serde_json::json!({ "formatId": "partitioned-parquet", "blob": { "hash": "h" } })),
                ("versions", key_of(&["vr"]), serde_json::json!({ "versionNumber": 1, "treeId": "tr", "primaryAssetPath": "x" })),
                ("trees", key_of(&["tr", "x"]), serde_json::json!({ "formatId": "csv", "blob": null, "remote": { "url": "https://x" } })),
                ("versions", key_of(&["vm"]), serde_json::json!({ "versionNumber": 1, "treeId": "tm", "primaryAssetPath": "x" })),
                ("trees", key_of(&["tm", "x"]), serde_json::json!({ "formatId": "csv", "blob": { "hash": "h-missing" } })),
                ("versions", key_of(&["vl"]), serde_json::json!({ "versionNumber": 1, "treeId": "tl", "primaryAssetPath": "x" })),
                ("trees", key_of(&["tl", "x"]), serde_json::json!({ "formatId": "csv", "blob": { "hash": "h-legacy" } })),
                ("blobs", key_of(&["proj", "h-legacy"]), serde_json::json!({ "hash": "h-legacy", "opfsKey": "k", "legacy": true })),
                ("versions", key_of(&["vw"]), serde_json::json!({ "versionNumber": 2, "status": "processing", "treeId": "tw", "primaryAssetPath": "x" })),
            ],
        );
        let reader = Reader::open(root.path()).unwrap();
        assert!(files_of(root.path(), &reader, "d", "vp").unwrap_err().contains("partitions"));
        assert!(files_of(root.path(), &reader, "d", "vr").unwrap_err().contains("remote"));
        assert!(files_of(root.path(), &reader, "d", "vm").unwrap_err().contains("missing from the project's store"));
        assert!(files_of(root.path(), &reader, "d", "vl").unwrap_err().contains("kept the old way"));
        assert!(files_of(root.path(), &reader, "d", "vw").unwrap_err().contains("not ready"));
    }
}
