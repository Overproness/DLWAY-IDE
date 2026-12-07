# Porting the DLWAY Studio modules to native code

Written 3 December 2026. Plans for moving every piece of work the Studio modules do out of the page (the WebView) and
into native code: Rust for data, files, storage and analytics; PyTorch (in Python) wherever a GPU helps.

The plans are written to be carried out one at a time by a coding session that has not seen the conversation they came
from. Each one says what runs where today (with file names), what it becomes, the steps in order with a check for each,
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
| **B1** | **Data travels into the page.** Datasets up to 1,000,000 rows are held as JavaScript arrays (`LEGACY_INLINE_MAX_ROWS`, `lib/dataHub/model/toLegacyDataSource.ts`); files are read into the page before the engine sees them; results come back whole. | No dataset is held as arrays in the page; importing a file never reads it into the page; the page receives only what is on screen; with a 10-million-row dataset open it uses under 200 MB. | [03](03-data-engine-and-files.md), then [04](04-prepflow-transform-formula.md), [05](05-analytics-and-dashboard.md), [02](02-training-on-pytorch.md) as each consumer stops needing rows |
| **B2** | **Most of the work is still JavaScript in the page:** about 340,000 lines. PrepFlow's 114 steps (30,700 lines), statistics, signal, image and text processing, classical ML, the formula engine and the dashboard's aggregation of in-memory data. | Every computation over data runs in Rust, in DuckDB, or in Python when a library or the GPU is the point. JavaScript keeps only screens and per-click logic. A developer switch still reaches the old path for comparison. | [04](04-prepflow-transform-formula.md), [05](05-analytics-and-dashboard.md), [07](07-pipelines-and-jobs.md), [08](08-inference-ai-documents.md) |
| **B3** | **Training runs on TensorFlow.js in the page** (WebGL through the browser) instead of PyTorch on CUDA. | Every neural network trains with PyTorch on the GPU when there is one; classical algorithms train in Rust; TensorFlow.js appears only inside deployed web apps. | [02](02-training-on-pytorch.md), [06](06-local-python-runtime.md), [12](12-hardware-acceleration.md) |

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

## Order

This is the list of everything left to build, in order. Plans 01 to 12 are the native port. Plans 13 to 16, added on
4 December, are what the audit of the older plans found broken or never built
([../mvs/STATUS.md](../mvs/STATUS.md)); they are not ports. Sizes are focused working time: **S** up to a day, **M** 2
to 4 days, **L** 1 to 2 weeks, **XL** more than 2 weeks. (The 15 December date does not limit this work.)

### First, alone

| # | Plan | Size | Why first |
|---|---|---|---|
| 13 | Safety faults and release blockers (done 4 December; plan deleted) | M | A project folder from someone else can run code; an installer would be missing files; CI does not run |
| 14, step 1 | [The Studio's AI cannot be set up](14-studio-ai-and-settings.md) | S to M | Four modules' AI actions cannot work at all |
| 11, section 1 | [Parity runner](11-verification.md) | S | Every port is checked against it; it was removed in the 4 December clean-up |

### Then, in tracks that can run side by side

One session per track. Within a track, go left to right.

| Track | Plans in order | Mostly touches |
|---|---|---|
| A, training | 06 → 12 → 02 → 10 | `domain/pyenv/`, the Model Builder's overrides |
| B, data | 03 → 04 → 05 (Dashboard part) | `domain/studio/`, the Data Hub and PrepFlow overrides |
| C, analytics and inference | 05 (library ports), 02 (classical algorithms), 08 (steps 1 and 2) | new Rust modules |
| D, IDE features | 15 | `src/components/`, `src/application/`, `commands/debug.rs`; not the Studio |
| E, Studio integration | 14 (rest) → 16 | `src/studio/desktop/`, `src/application/studio/` |
| Last | 07 | after B, and after 01 |

**Clashes.** B and E both change project binding and records (`host/project.ts`, `platform/records/`): do 16 step 1
after 03, or in the same session. A and 14 both add settings: build the hardware setting (12) inside 14 step 3.
Track D's data viewer (15, item 1) uses the native engine that B changes (`domain/studio/engine.rs`). The classical algorithms in track C read their data through plan 03, so C starts with plan 05's library ports.
Everything that registers commands edits `src-tauri/src/lib.rs`: keep those edits small, and run one Rust build at a
time per build folder.

**With a single session:** 13, 14 step 1, then 15 up to Python debugging (items 1 to 4: they are the gaps a person
meets first), then 11, 06, 12, 02, 03, 08, 04, 05, 10, 07, then the rest of 14, 15 and 16.

### Open work that has no number here

Still in the older folder, to be done last: [Linux](../mvs/06-linux.md) (never run on a Linux desktop, no AppImage),
[quality and release](../mvs/40-quality-and-release.md) (QA records, demo run from an installer, budgets, a `README.md`)
and what the [proposal](../mvs/07-proposal-alignment.md) promises for the evaluation (five round-trip projects, training
benchmark, signed installers, the `dlway` command).

### All plans

Finished plans are deleted (the user, 6 December 2026): 09, 13, 17, 18 and 10 so far (18 and 10 on 7 December); 19 is cut down to what is not built. Their text is in git history (for
example `git show 1bf656e:docs/native-port/17-jobs-analytics-formats.md`); what they measured is in
`../mvs/spikes.md` and what they decided in `../mvs/decisions.md`. Code comments that cite them point there.

| # | Plan | Size | Depends on | State on 4 December |
|---|---|---|---|---|
| 01 | [Project records in the project folder](01-project-records-in-folder.md) | L | — | Steps 1–5 and 7 done; step 6 left; see 13 step 1 |
| 02 | [Training on PyTorch](02-training-on-pytorch.md) | XL | 06 for some parts | Not started |
| 03 | [Data engine, files and data residency](03-data-engine-and-files.md) | XL | 01 | Not started |
| 04 | [PrepFlow, Transform and formulas](04-prepflow-transform-formula.md) | XL | 03, 06 | Not started |
| 05 | [Analytics libraries and the Dashboard](05-analytics-and-dashboard.md) | XL | 03 | Not started |
| 06 | [Local Python runtime ("This computer")](06-local-python-runtime.md) | M | — | Not started |
| 07 | [Pipelines and jobs in Rust](07-pipelines-and-jobs.md) | L | 01 | Not started |
| 08 | [Inference, AI, OCR and documents](08-inference-ai-documents.md) | L | 14 step 1 for the AI parts | Not started |
| 09 | A native UI (decided: no; plan deleted) | — | — | Closed |
| 10 | Deployment (plan deleted) | M | 02 | Done 7 December (D-35; the 4 December serve command, the ONNX file of a PyTorch run as a deployment, the Python apps checked) |
| 11 | [Verification and benchmarks](11-verification.md) | M, ongoing | — | Parity runner to recreate |
| 12 | [Hardware acceleration setting](12-hardware-acceleration.md) | S, then grows with 02, 05, 08 | — | Not started |
| 13 | Safety faults and release blockers (plan deleted) | M | — | Done 4 December (D-15, D-16) |
| 14 | [The Studio's AI, settings and agent tools](14-studio-ai-and-settings.md) | M to L | 13 step 3 | Not started |
| 15 | [IDE features never built](15-ide-core.md) | XL | — | Not started |
| 16 | [Fitting the Studio into the IDE](16-studio-integration.md) | XL | 13 step 1 | Not started |
| 17 | Jobs in Rust, the remaining analytics, native file formats (plan deleted) | XL | 03, 05, 07 | Done 6 December (D-25 to D-27); what it left is in 18 and 19 |
| 18 | The page's memory, and the fixes from the 6 December report (plan deleted) | M to L | — | Done 7 December (D-29 to D-34; its open item X1 moved to 19) |
| 19 | [What is left of the web items, native triggers and cloud tools](19-web-items-triggers-cloud-tools.md) (written 6 Dec, cut down 7 Dec) | XL | 18 | Built: S, H, T1, T2 (D-39: run in a real window by Rust; the Studio's hand-over is proven by tests only), T3, C, E, L, part of P (fit-on-train folds, formula proofs; tier 1 is 54 of 192). Open: D steps 2 and 3, the rest of P (4b, formulas through SQL in the app, 90+), B |

## Decisions (answered by the user, 3 December 2026)

| ID | Decision |
|---|---|
| N-1 | **Keep the WebView for drawing** (plan 09, deleted when closed). |
| N-2 | **Analytics without a GPU: port the web's own algorithms to Rust** (same answers as the website, nothing to install). Python only where the library is the point (SHAP, Optuna, Hugging Face). **Plus a setting to use GPU / hardware acceleration** ([12](12-hardware-acceleration.md)). |
| N-3 | **Project records in one SQLite file** (`.dlway/project.db`, [01](01-project-records-in-folder.md)). The user asked how VS Code does it and what separate files would mean: answered in 01, "SQLite or separate files". |
| N-4 | **Logic both apps need goes to the web repository, but wherever possible port it properly to Rust in the desktop** for performance. Ask before changing the web repository. |
| N-5 | **`.dlway/` stays out of Git by default.** |
| N-6 | **Retire the IDE's older "PyTorch ML Studio"** once the Model Builder trains on PyTorch ([02](02-training-on-pytorch.md)). Done 5 Dec 2026 (`docs/mvs/decisions.md` D-23). |
| N-7 | **Data read in place over the network is downloaded through Rust** ([03](03-data-engine-and-files.md) step 6). |

## How to work on these plans

- **One plan at a time in each track, in the order above.** Tick the plan's steps in `PROGRESS.md` (project root) as they are done.
- **Several Claude sessions edit this tree.** Make targeted edits, re-read a file before editing it, and never revert
  changes you did not make. **Do not commit**; the user commits.
- **Test in the real app, and in a packaged build.** `tauri dev` applies no security policy, and a fault seen only in
  packaged builds was found on 3 December. The procedure, the scripts and the traps are in
  [11-verification.md](11-verification.md).
- **Ask before** changing the web repository, installing packages into a person's environment, or deleting anything
  outside the project.
- Record what was measured in `docs/mvs/spikes.md` and decisions in `docs/mvs/decisions.md`.
