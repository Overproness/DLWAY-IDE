# 15 — Pipelines (automated data engineering and ML jobs)

> **Audit, 4 December 2026.** An export-to-folder pipeline ran. Not built: the Rust timer, the Jobs mirror, the GPU step. See [STATUS.md](../STATUS.md), fault 1: scheduled pipelines carried by a folder run without asking. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/Pipelines.tsx` + `pipelines/` (81 files, ~13,300 lines: `editor/`, `library/`); logic in `lib/pipelines/` (177 files, ~27,200 lines: 52 step adapters in `adapters/`, `runtime/` with the scheduler, `triggers.ts`, `cron.ts`, `definitions/` with revisions, `templates/`) |
| Runtime closure | 1,287 files, ~191,700 lines |
| Desktop approach | **Vendored as is.** Python code steps run on the local kernel (the web already routes them to an attached kernel, `lib/pipelines/ml/codeRun.ts`); schedules run while the IDE is open |
| Relation to the IDE | The `mlops-pipelines` catalog module (KFP/TFX/native manifests) stays an optional add-on ([30-consolidation.md](../30-consolidation.md)) |
| Estimate | **5 d** |

## 1. What the web module does

Repeatable ETL/ELT and ML jobs on a graph editor: read datasets and models, fit and apply preprocessing, run PrepFlow recipes, split, train classical and neural models, tune, evaluate, quality gates, batch prediction, run code or SQL, branch/merge/loop, refresh Kaggle/Hugging Face/database/dashboard sources, build deployment packages, publish. Runs start manually, on a schedule (interval, daily, cron) or on an event (a new dataset version), using the published revision; the web runs them **only while the project is open in a tab** (`lib/pipelines/runtime/scheduler.ts`). Run history, timelines, comparisons, sweeps, revisions and graph diffs.

## 2. MVS scope

**Must work**

1. Create a pipeline from a template and from scratch; the graph editor, node configuration, parameters, publish a revision.
2. These steps: Read Dataset, Recipe (PrepFlow), Split Dataset, Fit Preprocessing, Apply Preprocessing, Train Model Graph, Train Classical, Evaluate Model, Quality Gate, Run SQL, Run Code (**Python**, on the local kernel), Batch Predict, Save Files, Build Package, Branch, Merge, Refresh Kaggle, Refresh Hugging Face.
3. Manual run with live node status, logs, cancel; run history and run details.
4. Schedules (interval, daily, cron) and the "new dataset version" trigger, **while the IDE is open with the project**; missed runs handled as the web does (one catch-up run, or skip).
5. Runs show in the IDE's Jobs panel.

**Comes along**: Tune steps, sweeps, loops, revisions and graph diff, backfill, partial runs and breakpoints, compare runs, outline view, Refresh Database (for the supported engines), Fetch URL / Call API (subject to CORS), Publish (best effort with a pasted token).

**Off on the desktop**: Run Code in **JavaScript** (needs the sandbox worker, 02 H-12), Refresh Drive, Refresh Bucket, Save to Bucket, Write Database, Upsert Rows into a database, device and WebSocket capture (best effort at most).

## 3. How it comes over

- Seams: files, DuckDB-WASM, the kernel (N-10) for Python steps, Kaggle/HF handlers, the job mirror (N-12).
- The scheduler is the web's (`startPipelineScheduler`), started by the StudioHost (02 H-13) when a project binds and stopped on unbind. It must run even when no Pipelines tab is open: the host starts it, not the view.
- The host keeps the scheduler's timers alive when the IDE window is minimised (WebView2 throttles timers in background windows; check and, if needed, drive `schedulerTick` from a Rust timer event every minute).

## 4. Desktop additions

- **GPU training step** (stretch, M-PL-5): an option on Train Model Graph, "Train on: this app / GPU (PyTorch)". GPU uses the N-11 path and waits for `run.json`. This makes "retrain nightly on the GPU" possible, which is a strong demo. Implemented as an override of `lib/pipelines/adapters/trainModelGraphAdapter.ts` that delegates to the original for in-app training.
- **Run when the IDE is closed**: not in the MVS. The plan for later: a small background service (`dlway-agent`, Tauri tray mode) that owns schedules. Until then, the Pipelines view says clearly "Schedules run while DLWAY is open."

## 5. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-PL-1 | Bring-up: editor, templates, publish; library view | 1 d |
| M-PL-2 | The must-work steps on Iris and on a larger CSV from `DLWAY/tests/datasets/`; Python Run Code on the kernel; JS Run Code marked off | 1.5 d |
| M-PL-3 | Scheduler in the host: starts on bind, survives minimise (check throttling), trigger on new version; Jobs mirror | 1 d |
| M-PL-4 | Run history, details, cancel; feature-map pass for off steps (hidden from the step palette with a "not on Desktop yet" note) | 0.5 d |
| M-PL-5 | Stretch: GPU option on Train Model Graph | 1 d |

## 6. Acceptance

| Check | Result |
|---|---|
| Template "clean → split → train → evaluate → gate" runs end to end on Iris | Not checked (an export-to-folder template passed 3 Dec) |
| A Python Run Code step reads its input rows and returns new rows, in the project's `.venv` | Not checked |
| A pipeline scheduled every 5 minutes runs three times with the window minimised | Not checked; there is no Rust timer for a minimised window |
| Importing a new version of the source dataset triggers the pipeline once | Not checked |
| Cancelling a run stops its Python step | Not checked |
| (Stretch) The train step on GPU produces a CUDA run visible in Experiments | Not built |

## 7. Risks

- **Background throttling** of timers in WebView2 when the window is hidden: test early (M-PL-3).
- **Long Python steps** hold the shared kernel; the web cancels by killing its worker, the desktop interrupts the kernel (`interrupt`), which may not stop native code at once. Document; restart the kernel if interrupt fails after a timeout.
