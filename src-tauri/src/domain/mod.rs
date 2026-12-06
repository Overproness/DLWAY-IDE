//! Domain layer: pure business logic. No `tauri::` imports allowed here.
//! See docs/overhaul/CONVENTIONS.md §1.

pub mod ai;
pub mod analytics;
pub mod tools;
pub mod compat;
pub mod editor;
pub mod extensions;
pub mod indexing;
pub mod infer;
pub mod jobs;
pub mod memory;
pub mod ml;
pub mod modules;
pub mod pipelines;
pub mod portable;
pub mod pyenv;
pub mod services;
pub mod studio;
pub mod types;
pub mod vcs;
pub mod workspace;

// `domain.rs` historically held shared types; keep `crate::domain::FileEntry` etc. working.
pub use types::*;
