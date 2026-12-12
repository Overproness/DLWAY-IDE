# 05. Analytics libraries and the Dashboard

**Goal.**
- **Dashboards** draw from aggregated results computed by the engine, never from rows held in the page.
- **The web's hand-written analytics** move to a Rust crate, with the same results, called on a dataset reference:
  statistics, signal and image processing, text analysis, the classical ML helpers, explanations and error analysis.

**Size XL.** Removes: B2 and B1 (see the README's three bottlenecks).

## Today (all JavaScript in the page)

| Area | Code | Lines | Used by |
|---|---|---|---|
| Statistics: descriptive, tests, regression, GLM, ARIMA, survival, distributions, linear algebra | `lib/stats/` | 3,650 | Data Hub, Dashboard analytics, Experiments |
| Signal: FFT, IIR filters, peaks, spectra, resampling | `lib/signal/` | 1,340 | PrepFlow signal steps, live capture |
| Image: Canny, Hough, contours, filters, histograms | `lib/vision/` | 2,230 | PrepFlow image steps, Data Hub previews |
| Text: tokenising, stemming, keywords, topics, sentiment, similarity | `lib/text/` | 1,090 | PrepFlow text steps, Data Hub |
| ML helpers: clustering, anomaly, association rules, SOM, time series, projection, dendrogram, metrics, evaluation… | `lib/ml/*.ts` | 7,450 (47 files) | Model Builder, Experiments, Dashboard |
| Explanations (permutation, SHAP estimates, counterfactuals) and error analysis | `lib/ml/explain/`, `lib/ml/errors/` | 6,490 | Model Builder Explain/Errors |
| Geo | `lib/geo/` | 1,110 | Dashboard maps |
| DAX-like semantic model | `lib/model/` | 5,870 | Dashboard measures |
| Dashboard data | `components/studio/dashboard/chartData.ts`, `filterEngine.ts`, `aggregate.ts` | 1,080 | in-memory ("inline") datasets |
| Dashboard data, large datasets | `widgetQuery.ts`, `aggregateCursor.tsx`, `queryBatching.ts`, `resultCache.ts` | 280 | "cursor" datasets: already SQL in the engine |

## Design

- **Dashboard:** every widget compiles to SQL (the cursor path that already exists), for every dataset size. Filters,
  slicers, drill-down and measures become `WHERE`, `GROUP BY` and window clauses. Measures go through `lib/formula/sql.ts`
  (plan 04, step 7) and the semantic model's DAX through a new DAX-to-SQL lowering where it compiles; the JavaScript
  evaluator stays for the rest.
- **Analytics crate:** `src-tauri/src/domain/analytics/`, one module per web folder, ported function by function
  (decision N-2).
  - Inputs are a dataset reference and column names; Rust reads the columns from the engine as Arrow.
  - Outputs are the same JSON the JavaScript function returns, so the screens do not change. An override of each web
    entry point calls the command and falls back to JavaScript on error.
  - Crates to build on: `ndarray`/`nalgebra` (linear algebra), `statrs` (distributions), `rustfft`, `image` + `imageproc`,
    `rayon` (parallel loops). Port the web's own algorithms rather than swapping in a library with different defaults,
    so answers match the website.
- **Where Python is the point** (SHAP proper, statsmodels-grade diagnostics if ever wanted): plan 06, not this crate.

## GPU

Analytics run on the CPU in Rust (`rayon`) by default. The hardware acceleration setting ([12](12-hardware-acceleration.md))
adds a GPU path through PyTorch, in the project environment, for the operations where it pays: k-means, kNN, PCA and
SVD, large matrix products, FFT over long signals, image filters over many images, embeddings. Each GPU path is checked
against the Rust result (stated tolerance) and used only when the setting and a CUDA PyTorch allow it.

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | **Dashboard on SQL for all sources.** Make the cursor path the only path on the desktop: override the data-source choice so inline datasets are queried too (they are in the engine already once plan 03 step 7 lands; before that, register the in-memory table with the engine) | Every chart type in the chart registry draws the same values as before on the test dashboard (screenshot + data diff). **Built for datasets over the limit (D-43, 420 cases) and for inline datasets from 20,000 rows on the desktop (D-46); smaller inline datasets and the website stay in JavaScript; the per-chart-type screenshots are not taken** |
| 2 | Measures and calculated fields via SQL; DAX lowering for the common functions (CALCULATE with filters, SUMX, time intelligence) | Semantic-model test suite (`lib/model` tests) gives the same numbers. **Built: 49 DAX functions lowered, the rest answered by the interpreter with the reason (D-44), wired into the model pivot and the ERD preview (`daxOnEngine.test.ts`); not timed in a window** |
| 3 | **Golden outputs.** For each web analytics function, a fixture input and the JavaScript output saved as JSON (a Node script imports the vendored function and runs it) | Fixtures for every exported function of the folders above |
| 4 | Port `lib/stats` | Rust tests reproduce the golden outputs (exactly, or to 1e-9 relative for floating point) |
| 5 | Port `lib/signal`, then `lib/vision`, then `lib/text` | Same |
| 6 | Port `lib/ml/*.ts` helpers, `explain/`, `errors/` | Same; explanations on a 100k-row dataset run without the page holding the rows |
| 7 | Overrides switch each entry point to the command; JavaScript fallback kept until green in the real window | — |

## State on 5 December

- **Steps 3 and 4 done for `lib/stats`.** `scripts/parity/analytics-golden.mjs` runs 516 cases
  (`scripts/parity/analytics-cases.mjs`: fixed, seeded data; every exported function of the 17 files, 180 in all, with
  their option variants and error cases) in the vendored code and writes inputs and outputs to
  `src-tauri/tests/fixtures/analytics_golden.json` (`--check` fails when the web's functions start giving other
  answers). Functions that take a function (an objective, a model, a forecaster, a statistic) get one of a short list
  of named ones that both sides define alike. `src-tauri/src/domain/analytics/stats/` is the port, file by file and
  line by line (the same summation order, `Math.round`, `Math.hypot` and mulberry32 as JavaScript), with
  `domain::analytics::call(module, function, json_args)` taking the web's JSON. The Rust test
  `domain::analytics::golden` holds every case to the web's output: **all 516 agree** to 1e-9 relative (error cases
  with the same message); the six functions whose answer is where a Nelder–Mead search stopped (exponential smoothing,
  ARIMA) are held to 1e-6, and only one case needed it (multiplicative damped Holt–Winters, 1e-8 apart: the last bit
  of `ln` differs between V8 and the platform's maths library). A tampered fixture fails the test. In CI (`mvs.yml`,
  `release.yml` Linux).
- **Not wired (step 7).** The web calls these functions synchronously from its screens and its formula library
  (`tInverse` in Experiments, `wilsonInterval` in the error analysis, `forecastSheet` in insights, the distributions
  in formulas), so an override cannot swap in a call to Rust without the callers becoming asynchronous, which is a
  change in the web repository. For the small inputs those screens pass, a round trip would also cost more than the
  JavaScript. The port pays off where the plan's design puts it: analytics on a dataset reference, the rows read by
  Rust from the engine, which needs the web's screens to ask that way (plan 03 step 7).
- Steps 5 and 6 (signal, vision, text, the ML helpers, explanations, errors: about 18,000 lines) are not started:
  without the wiring they would only add tested code nobody calls.

## Benchmarks

- **Dashboard:** a 12-widget dashboard on 10M rows. Time to first draw, and time for a filter change.
- **Analytics:** ARIMA forecast, k-means (k=10) on 1M rows, FFT on a 10M-sample signal, Canny on a 4K image, TF-IDF
  on 100k documents. JavaScript against Rust.

## Risks

- **Floating-point differences** (summation order, parallel reductions). Use a stable summation, and set tolerances in
  the golden tests.
- **The size of the port** (about 30,000 lines). Do the parts the demo and the FYP rely on first: Dashboard and
  statistics. Each folder is independent, so the work can stop at any boundary and still be useful.
