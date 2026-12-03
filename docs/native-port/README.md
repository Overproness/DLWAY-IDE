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
terminal) in a Rust UI toolkit: a project of many months. It is a separate decision, set out in
[09-native-ui.md](09-native-ui.md). **These plans keep the WebView for drawing only** and move everything else out of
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

Work goes in this order. Sizes are focused working time: **S** up to a day, **M** 2 to 4 days, **L** 1 to 2 weeks,
**XL** more than 2 weeks. (The 15 December date does not limit this work: the user said on 3 December that the FYP
submission is complete.)

| # | Plan | Size | Depends on |
|---|---|---|---|
| 01 | [Project records in the project folder](01-project-records-in-folder.md) | L | — |
| 06 | [Local Python runtime ("This computer")](06-local-python-runtime.md) | M | — |
| 12 | [Hardware acceleration setting](12-hardware-acceleration.md) | S, then grows with 02, 05, 08 | — |
| 02 | [Training on PyTorch](02-training-on-pytorch.md) | XL | 06 for some parts |
| 03 | [Data engine, files and data residency](03-data-engine-and-files.md) | XL | 01 |
| 04 | [PrepFlow, Transform and formulas](04-prepflow-transform-formula.md) | XL | 03, 06 |
| 05 | [Analytics libraries and the Dashboard](05-analytics-and-dashboard.md) | XL | 03 |
| 07 | [Pipelines and jobs in Rust](07-pipelines-and-jobs.md) | L | 01 |
| 08 | [Inference, AI, OCR and documents](08-inference-ai-documents.md) | L | — |
| 10 | [Deployment](10-deployment.md) | M | 02 |
| 09 | [A native UI (decided: no)](09-native-ui.md) | — | — |
| 11 | [Verification and benchmarks](11-verification.md) | M, ongoing | — |

## Decisions (answered by the user, 3 December 2026)

| ID | Decision |
|---|---|
| N-1 | **Keep the WebView for drawing** ([09](09-native-ui.md)). |
| N-2 | **Analytics without a GPU: port the web's own algorithms to Rust** (same answers as the website, nothing to install). Python only where the library is the point (SHAP, Optuna, Hugging Face). **Plus a setting to use GPU / hardware acceleration** ([12](12-hardware-acceleration.md)). |
| N-3 | **Project records in one SQLite file** (`.dlway/project.db`, [01](01-project-records-in-folder.md)). The user asked how VS Code does it and what separate files would mean: answered in 01, "SQLite or separate files". |
| N-4 | **Logic both apps need goes to the web repository, but wherever possible port it properly to Rust in the desktop** for performance. Ask before changing the web repository. |
| N-5 | **`.dlway/` stays out of Git by default.** |
| N-6 | **Retire the IDE's older "PyTorch ML Studio"** once the Model Builder trains on PyTorch ([02](02-training-on-pytorch.md)). |
| N-7 | **Data read in place over the network is downloaded through Rust** ([03](03-data-engine-and-files.md) step 6). |

## How to work on these plans

- **One plan at a time, in the order above.** Tick the plan's steps in `PROGRESS.md` (project root) as they are done.
- **Several Claude sessions edit this tree.** Make targeted edits, re-read a file before editing it, and never revert
  changes you did not make. **Do not commit**; the user commits.
- **Test in the real app, and in a packaged build.** `tauri dev` applies no security policy, and a fault seen only in
  packaged builds was found on 3 December. The procedure, the scripts and the traps are in
  [11-verification.md](11-verification.md).
- **Ask before** changing the web repository, installing packages into a person's environment, or deleting anything
  outside the project.
- Record what was measured in `docs/mvs/spikes.md` and decisions in `docs/mvs/decisions.md`.
