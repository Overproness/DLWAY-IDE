//! Native pipeline plans (docs/mvs/decisions.md D-26). The Studio frame runs a pipeline through its own adapters, so
//! nothing ran without the frame. A pipeline whose steps are all data steps that fold to SQL is now also kept as a
//! **plan**: SQL over files, which Rust runs in DuckDB with no page at all (from a terminal, or on a schedule while
//! the Studio is not loaded).
//!
//! The frame writes the plan (`src/studio/desktop/host/nativePlans.ts`): when a pipeline is published, when it runs
//! and when the project's data changes, it lowers the published revision with the web's own code (dataset
//! resolution, the recipe compiler `compileSteps`, the readers of the Data Hub's formats). A pipeline with a step
//! that cannot be lowered gets a plan with no steps that says which step stops it.
//!
//! The file is `<project>/.dlway/pipelines/<pipeline id>/native.json`, beside the copy of the pipeline the frame
//! keeps there (`lib/pipelines/portability/folderMirror.ts`), so deleting the pipeline removes both.

pub mod clock;
pub mod files;
pub mod plan;
pub mod run;
pub mod versions;
