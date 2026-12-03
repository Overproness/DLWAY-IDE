# 07. Pipelines and jobs in Rust

**Goal.**
- **Scheduled and triggered pipelines** run in Rust: on a schedule, on a new file or on new data, even when no Studio
  screen is open.
- **Long jobs** (imports, profiles, exports, training) are tracked by Rust, so they survive a reload of the Studio frame
  and show in the IDE.

**Size L.** Removes: B2 (see the README's three bottlenecks).

## Today

- **Pipelines** (`lib/pipelines/`, 27,100 lines): definitions, revisions, runs, node attempts and events in IndexedDB.
  The runtime and scheduler (`lib/pipelines/runtime/scheduler.ts`, started from `src/studio/desktop/host/services.ts`)
  and the adapters (`lib/pipelines/adapters/*`: one per step kind) all run in the Studio frame.
- **Jobs** (`lib/jobs/`: runner, persist, handlers for GC, profile, bundle export, archive, pipeline steps, integrity,
  research, OCR) run in the frame and are persisted in IndexedDB.
- **Watching a folder for new files** is polling from the page (`components/studio/useFolderWatch.ts`,
  `lib/dataHub/sourceWatch.ts`).
- **The Studio frame is loaded at start-up and kept** (decision D-12), so schedules do fire while the app is open, but
  only through JavaScript timers in a hidden frame.

## Design

1. **Rust owns when.** The scheduler, the triggers and the job queue move to `src-tauri/src/domain/jobs/`:
   - schedules with `tokio` timers;
   - new-file and new-data triggers with the `notify` crate on the project folder;
   - runs written to `project.db` (plan 01).
2. **Adapters move one at a time.**
   - First: Rust starts a run and asks the frame to execute each step's adapter (a request/response over the existing
     bridge). This gives the native scheduler, triggers and persistence at once.
   - Then: each adapter is replaced by a native service as plans 02 to 05 provide them. Data steps go to the engine,
     training to the runner, export to `fsx`.
3. **A headless runner** for later: `dlway run-pipeline <project> <pipeline>` runs a pipeline from a terminal or CI.
   It is possible once every adapter of that pipeline is native.

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | Read the scheduler and runner: list what decides when a run starts, how a run's state is stored, and what each adapter needs (inputs, outputs, services) | Table of adapters with their native replacement and plan number |
| 2 | Rust job queue + persistence in `project.db` (records are mirrored there already; Rust writes run rows and the frame's working copy is refreshed through the generation mechanism of plan 01) | Rust test: enqueue, run, cancel, resume after restart |
| 3 | Native scheduler and triggers; the frame stops starting runs itself (override `startPipelineScheduler`) | A 1-minute schedule fires with the Studio closed (frame loaded, no Studio tab); a file dropped into a watched folder starts its pipeline within 2 s |
| 4 | Jobs panel in the IDE (bottom panel or status bar) listing running jobs from Rust with cancel | Training and an import both show; cancel stops them |
| 5 | Native adapters, in the order their services land: read dataset, SQL, save files (→ engine/fsx), train/evaluate/predict (→ plan 02), PrepFlow recipe (→ plan 04), refresh dashboard (→ plan 05) | Each adapter's run gives the same outputs as the frame adapter on the pipeline templates |
| 6 | Headless runner | The "Export a cleaned dataset" template runs from a terminal |

## Risks

- **Two schedulers firing** during the switch. The override in step 3 must disable the frame's scheduler before the
  Rust one starts.
- **Runs in flight when the app quits.** Mark them interrupted on the next start, as the web does today.
