# Porting the DLWAY Studio modules to native code

Written 3 December 2026. Plans for moving every piece of work the Studio modules do out of the page (the WebView) and
into native code: Rust for data, files, storage and analytics; PyTorch (in Python) wherever a GPU helps.

The plans were written to be carried out one at a time by a coding session that has not seen the conversation they came
from (they are deleted now: see "Plans" below). Each one says what runs where today (with file names), what it becomes, the steps in order with a check for each,
and the risks.

## First: is DuckDB a browser technology?

No. DuckDB is a database written in C++. The **website** runs it compiled to WebAssembly inside the browser, because a
web page can run nothing else. Since 3 December the **desktop app** runs the real C++ library, compiled into the app's
Rust code (`src-tauri/src/domain/studio/engine.rs`). That is the same as using DuckDB from Python or Rust: native code.

**Would a Rust engine be faster?** The Rust options are Apache DataFusion (a SQL engine) and Polars (data frames).
Published benchmarks put them in the same range as DuckDB, ahead on some queries and behind on others; none is
generally faster. The web code also writes DuckDB's SQL dialect in hundreds of places (`read_csv_auto`, `USING
SAMPLE`, `SUMMARIZE`…). Switching engines would mean rewriting that SQL for no expected gain, so the plans keep DuckDB.

## The three bottlenecks these plans remove

Measured in the app on 3 December, with 1 million rows and 36 MB, native DuckDB was 2.6 to 5 times faster than the
WebAssembly one for group by, sort, join and writing Parquet. It **lost in exactly the two steps where data crosses
between the page and Rust**: handing the engine a file held in the page's memory (765 ms against 1 ms) and sending
100,000 rows back (297 ms against 231 ms).

| | Bottleneck | Fixed when | Plans |
|---|---|---|---|
| **B1** | **Data travels into the page.** Datasets up to 200,000 rows (1,000,000 until 10 December, D-48) are held as JavaScript arrays (`LEGACY_INLINE_MAX_ROWS`, `lib/dataHub/model/toLegacyDataSource.ts`); files are read into the page before the engine sees them; results come back whole. | No dataset is held as arrays in the page; importing a file never reads it into the page; the page receives only what is on screen; with a 10-million-row dataset open it uses under 200 MB. | plan 03, then plan 04, plan 05, plan 02 as each consumer stops needing rows |
| **B2** | **Most of the work is still JavaScript in the page:** about 340,000 lines. PrepFlow's 114 steps (30,700 lines), statistics, signal, image and text processing, classical ML, the formula engine and the dashboard's aggregation of in-memory data. | Every computation over data runs in Rust, in DuckDB, or in Python when a library or the GPU is the point. JavaScript keeps only screens and per-click logic. A developer switch still reaches the old path for comparison. | plan 04, plan 05, plan 07, plan 08 |
| **B3** | **Training runs on TensorFlow.js in the page** (WebGL through the browser) instead of PyTorch on CUDA. | Every neural network trains with PyTorch on the GPU when there is one; classical algorithms train in Rust; TensorFlow.js appears only inside deployed web apps. | plan 02, plan 06, plan 12 |

## And the screens?

The screens, like VS Code's and Cursor's, are drawn by a web engine (WebView2 on Windows, WebKitGTK on Linux). Drawing
screens is not where time goes; computing is. A native UI would mean rewriting the Studio's screens and the IDE (editor,
terminal) in a Rust UI toolkit: a project of many months. It was a separate decision (N-1 below; its
plan, 09, was deleted when closed). **These plans keep the WebView for drawing only** and move everything else out of
it.

## The target

```
 WebView (drawing only)                 Rust (the app)                           Python (project env)
 ───────────────────────                ─────────────────────────────            ────────────────────
 React screens of the Studio  ── ask ─▶ services: records, files, data      ──▶  PyTorch training (CUDA/CPU)
 and the IDE                   ◀─ page   engine (DuckDB), parsing, profiling,     scikit-learn, Optuna, SHAP,
 keeps: what is on screen        of      analytics, jobs and pipelines,          Hugging Face, pandas steps
 never: whole datasets,          rows /  inference (ONNX Runtime), OCR, PDF       (only what needs Python)
 training, number crunching      charts  text, model calls (egress)
```

**Rules every plan follows:**

1. **The page asks, Rust answers with what is on screen.** A grid gets a page of rows, a chart gets its aggregated
   points, a profile gets its summary. A whole dataset never crosses into the page.
2. **Rust when it can, Python when a library or the GPU is the point.** Rust needs nothing installed. Python means the
   project needs an environment, which DLWAY manages (docs/mvs/05-managed-python.md) or takes from the person's own
   conda environments. **Never install into a person's own environment without asking.**
3. **Same answers as the website.** Each port is checked against the JavaScript it replaces, on the same inputs. The
   JavaScript stays in the build as the fallback until the native path has passed its checks in the real window.
4. **Measure before and after.** Every plan names its benchmark. A port that is not faster, or not needed for another
   reason (no page memory limit, runs in the background, uses the GPU), is not done.
5. **The vendored web code stays read-only.** Desktop behaviour goes in `src/studio/desktop/overrides/` or a build
   patch (`scripts/vite-studio.mjs`). Prefer a **Rust implementation in the desktop** wherever one is possible; change
   the web repository only for logic both apps need (decision N-4).

## Plans (all deleted on 13 December 2026)

The plan files of this folder were deleted on 13 December 2026, at the user's request ("everything is complete"), after the last build round (D-66). Plans 09, 10, 13, 17 and 18 had been deleted
earlier, when they were done. A plan's text is in git history: the last commit that had the files is `97625fa` (for example
`git show 97625fa:docs/native-port/02-training-on-pytorch.md`); the narrative that plans 04 and 19 gained from D-47 to D-66 was never committed and is not there: it is in the rows of
`../mvs/decisions.md` (D-47 to D-66) and in `../mvs/spikes.md`, which also hold what the plans' steps measured and decided. Code comments that cite "docs/native-port/NN step K" point to
these deleted plans. The table says what the plan list recorded for each plan; the States are those last written in this table (4 and 7 December, or the build rounds since for 04 and 19), **not an
audit made at the deletion**: later work is in `../mvs/decisions.md` and `../mvs/STATUS.md`.

| # | Plan | State last recorded here |
|---|---|---|
| 01 | Project records in the project folder | Steps 1-5 and 7 done (3 December); step 6 left |
| 02 | Training on PyTorch | Parts A and C built on 4 December (the Train menu offers PyTorch; the eleven classical algorithms run natively); the rest was not recorded here |
| 03 | Data engine, files and data residency | Not started on 4 December; later rounds built the engine paths for large tables (D-43, D-46, D-48 to D-54) |
| 04 | PrepFlow, Transform and formulas | Tier 1 of the SQL tier is 192 of 192 steps (D-63), with dates, Schema Discovery's Python, held runs and results of any size (D-64 to D-66) |
| 05 | Analytics libraries and the Dashboard | Not started on 4 December; the Dashboard on SQL was built later (D-43 to D-47) |
| 06 | Local Python runtime ("This computer") | Not started on 4 December |
| 07 | Pipelines and jobs in Rust | Not started on 4 December; triggers and native runs were built later (D-30, D-39) |
| 08 | Inference, AI, OCR and documents | Not started on 4 December |
| 11 | Verification and benchmarks | Parity runner to recreate (the parity harness in `scripts/parity/` was built later) |
| 12 | Hardware acceleration setting | Steps 1-3 built on 4 December |
| 14 | The Studio's AI, settings and agent tools | Not started on 4 December; the agent's tools for cloud providers were built later (D-31) |
| 15 | IDE features never built | Items 1-4 built on 4 December |
| 16 | Fitting the Studio into the IDE | Not started on 4 December; the Studio boundary check (step 6) exists (`scripts/check-architecture.mjs`) |
| 19 | What is left of the web items, native triggers and cloud tools | Everything built (D-39 to D-66); the last open items (the packaged exe's run of the folds, dates outside years 1 to 9999, Firefox's reading of legacy date text in Schema Discovery's Python) were dropped by the user |

## Decisions (answered by the user, 3 December 2026)

| ID | Decision |
|---|---|
| N-1 | **Keep the WebView for drawing** (plan 09, deleted when closed). |
| N-2 | **Analytics without a GPU: port the web's own algorithms to Rust** (same answers as the website, nothing to install). Python only where the library is the point (SHAP, Optuna, Hugging Face). **Plus a setting to use GPU / hardware acceleration** (plan 12). |
| N-3 | **Project records in one SQLite file** (`.dlway/project.db`, plan 01). The user asked how VS Code does it and what separate files would mean: answered in 01, "SQLite or separate files". |
| N-4 | **Logic both apps need goes to the web repository, but wherever possible port it properly to Rust in the desktop** for performance. Ask before changing the web repository. |
| N-5 | **`.dlway/` stays out of Git by default.** |
| N-6 | **Retire the IDE's older "PyTorch ML Studio"** once the Model Builder trains on PyTorch (plan 02). Done 5 Dec 2026 (`docs/mvs/decisions.md` D-23). |
| N-7 | **Data read in place over the network is downloaded through Rust** (plan 03 step 6). |

## How to work on this port

- **Several Claude sessions edit this tree.** Make targeted edits, re-read a file before editing it, and never revert
  changes you did not make. **Do not commit**; the user commits.
- **Test in the real app, and in a packaged build.** `tauri dev` applies no security policy, and a fault seen only in
  packaged builds was found on 3 December. The procedure, the scripts and the traps are in git history (plan 11, see "Plans") and `../mvs/spikes.md`.
- **Ask before** changing the web repository, installing packages into a person's environment, or deleting anything
  outside the project.
- Record what was measured in `docs/mvs/spikes.md` and decisions in `docs/mvs/decisions.md`.
