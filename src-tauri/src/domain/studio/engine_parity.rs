//! The native half of the engine comparison runner (docs/native-port/11 section 1; `scripts/parity/engine.mjs` is
//! the other half). Ignored, so `cargo test` skips it; the script runs it with
//! `cargo test --lib domain::studio::engine_parity -- --ignored` and two variables:
//!
//! - `DLWAY_PARITY_JOB`: a JSON file `{ "files": [{ "name", "path" }], "queries": ["SQL", …] }`;
//! - `DLWAY_PARITY_OUT`: a folder that receives `<i>.arrow` (the result, an Arrow IPC stream as the page gets it)
//!   or `<i>.err` (the error) for each query, and `timings.json` (milliseconds per query).
//!
//! The files are registered under their names, as the Studio registers files, so the SQL is the same the web runs.

use std::path::PathBuf;
use std::time::Instant;

use super::engine::Engine;

#[derive(serde::Deserialize)]
struct Job {
    files: Vec<JobFile>,
    queries: Vec<String>,
}

#[derive(serde::Deserialize)]
struct JobFile {
    name: String,
    path: PathBuf,
}

#[test]
#[ignore = "run by scripts/parity/engine.mjs"]
fn engine_parity_job() {
    let (Ok(job), Ok(out)) = (std::env::var("DLWAY_PARITY_JOB"), std::env::var("DLWAY_PARITY_OUT")) else {
        eprintln!("set DLWAY_PARITY_JOB and DLWAY_PARITY_OUT (see scripts/parity/engine.mjs)");
        return;
    };
    let job: Job = serde_json::from_str(&std::fs::read_to_string(&job).expect("read the job")).expect("a job is { files, queries }");
    let out = PathBuf::from(out);
    std::fs::create_dir_all(&out).expect("make the output folder");
    let home = out.join("engine-home");
    let _ = std::fs::remove_dir_all(&home);
    // The same extension folder the app uses, so time zone functions behave as in the app.
    let extensions = super::dlway_home().join("duckdb-extensions");
    let engine = Engine::new(home.clone(), Some(extensions));
    for file in &job.files {
        engine.copy_in(&file.name, &file.path).expect("register a file");
    }
    let session = engine.open_session().expect("open a session");
    let mut timings = Vec::with_capacity(job.queries.len());
    for (i, sql) in job.queries.iter().enumerate() {
        let start = Instant::now();
        let result = engine.query(session, sql);
        timings.push(start.elapsed().as_secs_f64() * 1000.0);
        match result {
            Ok(bytes) => std::fs::write(out.join(format!("{i}.arrow")), bytes).expect("write a result"),
            Err(error) => std::fs::write(out.join(format!("{i}.err")), error).expect("write an error"),
        }
    }
    std::fs::write(out.join("timings.json"), serde_json::to_string(&timings).unwrap()).expect("write the timings");
    engine.close_session(session);
    let _ = std::fs::remove_dir_all(&home);
}
