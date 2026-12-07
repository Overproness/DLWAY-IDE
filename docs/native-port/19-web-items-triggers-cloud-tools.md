# 19. What is left of "web items, native triggers and tools for cloud AI providers"

Written 6 December 2026 (at the user's request, "build these properly"); **cut down on 7 December 2026 to what is not built.** Built and
recorded elsewhere, so removed from this file: Part S (sort text, sum of an empty group: D-28), H (`hampel`), T1 and T3 (file arrival without the
Studio, a Studio run refused while a native one runs: D-30), T2 (a new dataset version starts its pipeline without the Studio: D-39), C (the agent's tools
with Ollama, OpenAI and Anthropic wires: D-31), E (the ONNX file of a PyTorch run as a deployment, served on this computer, every Python app run in an
environment: D-42), L (more layers in the portable IR: D-35, D-36) and, from Part P, the steps in SQL that do not learn from the data (D-37) and the nine
that learn from the train rows (D-40) and the proof half of step 7 (D-41). Measurements are in `../mvs/spikes.md`, decisions in `../mvs/decisions.md`. The text of the whole plan is in git history
(`git log --follow -- docs/native-port/19-web-items-triggers-cloud-tools.md`).

The decisions the user left to the defaults (6 December: "go ahead, use the defaults"): D1 text sorts ignoring case, then by code point; D2 the sum of a
group of empty cells is 0; D3 no cloud keys were given, so the three cloud endpoints were tried only with the real servers' replies to a wrong key (a request that works was never tried); D4 a layer with no browser twin
trains on PyTorch and deploys as ONNX.

**Delete this file when everything in it is built**, after recording measurements in `docs/mvs/spikes.md` and decisions in `docs/mvs/decisions.md`;
delete the earlier plan files whose last open items this finishes (03 step 7 with D; 04 steps 4 and 7 with P; 05 steps 1 and 2 with B).

What is still open, in the order to do it: **D** (every dataset a cursor source) and **P** (the SQL tier: step 4b, the formulas through SQL in the app, tier 1 is
54 of 192 steps) are one track, **B** (the Dashboard on SQL) follows them. Plan 18's **X1** (the first large native request of a window takes about 1 s) is closed for the packaged build: seven fresh starts gave 145–213 ms for the first call (spikes, last table of "A dataset's new version run without the Studio…"); in the window with the front end from Vite it was 0.9–1.4 s in 20 of 25 starts and no warm-up removed it. Not re-checked in a window: the Gather fix (D-39) and X5's Train of 10,000 pictures in a packaged build.

Most of this is **web code** (shared by the website and the desktop, decision N-4): edit `../DLWAY`, run the web's own tests (`npx vitest run <files>`,
`npx tsc --noEmit`, `npx eslint <files>`), then `studio:sync -- --accept` in the desktop and its checks. Every web change keeps the website working.

---
## Part D: every dataset a cursor source (plan 03 step 7) (1–2 weeks)

The page holds datasets of up to 1,000,000 rows as JavaScript arrays (`LEGACY_INLINE_MAX_ROWS`,
`lib/dataHub/model/toLegacyDataSource.ts`), and each consumer reads `rows`. The goal (plan 03): "page memory with a
1M-row dataset open stays under 200 MB", which also removes most of Part M's risk at the source.

1. **Inventory** (write it into this file): every reader of a legacy data source's `rows`/`columns` (grep
   `toLegacyDataSource`, `legacyDataRegistry`, `datasetLoader`, `.rows` on a data source, `access === "cursor"`), what
   it needs (all rows, a sample, a page, an aggregate) and the engine query that gives it. Known: Data Hub grid (already
   pages), PrepFlow (`lib/ml/preprocessing/datasetLoader.ts`: loads rows into a `DataFrame`), Model Builder and
   Fine-Tune (read rows to train; the PyTorch path writes them to the runner folder), Dashboard (Part B), Experiments,
   Deployment (the profile for the input form).
2. **Per consumer, in this order:** Dashboard (Part B), Model Builder's PyTorch path (send the dataset version's file
   to the runner, not rows: `lib/portable/data/exportVersion.ts` writes Parquet from the engine), PrepFlow (Part P runs
   SQL-tier flows in the engine; a JavaScript step gets the rows it needs in chunks of 50,000, its outputs written
   back to the engine as Parquet), Fine-Tune, the rest.
3. **Lower the limit** in steps (1,000,000 → 200,000 → 50,000 → the preview size) as the consumers stop needing rows;
   each step is a build patch on `toLegacyDataSource.ts` in the desktop first, then a web change once both apps do it.


### Inventory (step 1, written 7 December 2026 from a search of `rows`/`records` reads on a data source and a read of those lines)

The flat registry is built in `components/studio/StudioShell.tsx` (`legacyDataRegistryFromProject`, `lib/dataHub/model/toLegacyDataSource.ts`);
a dataset is `inline` (`headers`, `rows`, `records`: two copies of every row, as arrays and as objects) up to
`LEGACY_INLINE_MAX_ROWS` (1,000,000), `cursor` (`blobKey`, `rowIndex`, `totalRows`, no rows) when it is a large text file. Who reads
the rows:

| Consumer | Where (reads of `.rows`/`.records`) | What it needs | What the engine gives instead | State |
|---|---|---|---|---|
| Data Hub, ingest and preview | `components/studio/DataHub.tsx` (about 40: building a source from a parse, spilling to the store, the preview grid) | the first rows of a file, then the whole file in the store | the grid pages through the engine already; ingest makes the arrays once and writes the blob | arrays made at ingest; not moved |
| Dashboard | `components/studio/Dashboard.tsx` (about 35: widget data, slicer values, distinct lists, calculated fields, impact of a change, write-back, "explain value", export of the rows under a mark), `dashboard/chartData.ts`, `filterEngine.ts` | aggregates by the shelves, distinct values of a field, a sample of 50 rows, the rows under a mark | `widgetQuery.ts` / `aggregateCursor.tsx` (the cursor path) for the aggregates and distincts; a `LIMIT` query for samples; the export streams from the engine | Part B; not moved |
| Code editor | `components/studio/CodeEditor.tsx` (about 13: `hubData` is `JSON.stringify(records)` in the snippet) | the rows as data for a script, 200 for the preview | a file path (the version's Parquet) for the script, the first 200 rows by a query | not moved |
| Model Builder, code and shapes | `components/studio/builder/tfCodeGenerator.ts` (about 20: the class names are `records.map(String)` made distinct and sorted, the first row, the row count), `lib/ml/builderDataset.ts` (`rows` and `records` mapped once more) | the distinct values of the target, the first row, `count(*)` | three small queries | not moved |
| Model Builder, browser training | the generated TF.js code reads every row into tensors | all rows, as numbers | nothing: the browser's training needs them in the page; this is where the 1,000,000 limit stays | stays |
| Model Builder, PyTorch path | `lib/portable/data/exportVersion.ts` (`dataset.records` into `writeParquet`, the hold-out split by `assignSplit` over the records) | the feature columns as numbers, the target, the split | `COPY (SELECT … ) TO 'data.parquet'` in the engine; the split needs the target column only (stratified by it), which is one column fetched | not moved (needs the split moved first) |
| Fine-Tune | `components/studio/finetune/useFineTune.ts`, `lib/fineTune/datasets.ts` (a large file is loaded whole as `records` through `largeLoad`) | the columns a recipe names, to build text examples | a streamed read of those columns to a JSONL file | not moved |
| PrepFlow | `lib/ml/preprocessing/datasetLoader.ts` (`parsed.rows` into a `DataFrame`; a cursor source is read whole), `PrepFlowPanel/index.tsx` (`dfFromRecords`) | the table as a `DataFrame` | Part P step 4b (the run of folded steps as one query), and chunks of 50,000 rows for a step that is not SQL | step 4b not built |
| Small tables | `lib/ml/modelTables.ts`, `lib/experiments/liveTables.ts`, `lib/pipelines/report/chartResults.ts`, `PrepFlowPanel/DatasetBrowserPanel.tsx`, `RelationalFeaturesForm.tsx`, `erd/ERDCanvas.tsx`, `dashboard/liveModelSources.ts` | a table of a few hundred rows made by the app itself, or a sample | nothing to change | stays |

Reading it: the three consumers that hold the most rows (Dashboard, Model Builder's two paths, PrepFlow) each need a different
engine query, and none of them can drop `rows` until its replacement exists; lowering the limit before then would make a
dataset vanish from them (they see only what is in the registry). That order is the one in step 2.

**Done when:** with a 1,000,000-row dataset open in Data Hub, PrepFlow, Dashboard and Model Builder, the page's heap
(M1's measurement) stays under 200 MB above an empty project; every consumer's result unchanged on the test datasets.

## Part P: PrepFlow's SQL tier and formulas as SQL (plan 04 steps 4 and 7) (1–2 weeks)

Plan 04's inventory: 192 steps, 45 fold to SQL today (Transform's compiler; 40 before 7 December), 66 pandas only, 81 JavaScript only; many
of the 81 are plain table operations with no folder yet.

1. **Step 4a, more folds.** For each JavaScript-only or pandas-only step that is a table operation (the inventory's
   categories cleaning, structural, row, derive, combine, datetime), write its fold in `compileSql.ts` /
   `compileTypedSql.ts`, add parity cases to `prep-sql-cases.mjs` (the harness then checks JavaScript = SQL and the Rust
   fixture test checks native = WASM), and mark the inventory. Order by how often steps are used (the templates and
   `lib/ml/preprocessing/templates`), then by ease. Regenerate the inventory table in plan 04.
2. **Step 4b, PrepFlow uses the folder.** A run of consecutive foldable steps becomes one SQL query over the source
   (`compileSteps`, as Transform and the native plans already do), executed by the engine: native DuckDB on the
   desktop, DuckDB-WASM on the website. Only the preview sample and the step statistics come back. A non-foldable step
   materialises the SQL so far (Parquet on the desktop, an Arrow table on the website) and runs on it (Part D's
   chunks).
3. **Step 7, formulas.** Calculated columns and measures (`lib/formula`) go through `lib/formula/sql.ts` when the
   expression compiles, JavaScript only for the rest; the formula tests (`__tests__/lib/calculateAll.test.ts`,
   `datasetMeasures.test.ts`, `datasetFields.test.ts`, `binningAndOrder.test.ts`, the fuzz library
   `__tests__/helpers/formulaFuzzLibrary.ts`) run on both paths must give the same values (differences go to the web as
   fixes, as in the sort and empty-sum fixes of D-28).

**Done when:** at least the table-operation steps fold (target: tier 1 from 40 to 90+; 45 on 7 December, every remaining JavaScript step
named with why it cannot fold); a 10-step SQL-tier flow over 10,000,000 rows runs on the desktop without rows entering
the page (heap measured) and gives the same file as the JavaScript run on 100,000 rows; the formula suite agrees.

**Status (7 December 2026).** Step 4a, part: five more steps fold, each with a live proof on a real DuckDB
(`__tests__/live/seriesFold.live.test.ts`, 12 tests over every setting) and parity cases (the 62 cases agree in DuckDB-WASM and in
the native engine): **Lag / Lead**, **Rolling window** (the last N numbers; a window of time stays in memory),
**Difference**, **Missing value imputation (constant)** and **Explode a delimited column to rows**
(`lib/dataHub/transform/foldSeries.ts`, `foldClean.ts`). Tier 1 is now 45 of 192 (was 40). The parity run also found two
differences in PrepFlow's Python runtime, fixed in the web (`pythonCodeGenerator.ts`: Rolling window named its columns without the
window and counted rows, not numbers; Explode turned an empty cell into the text `nan` and ignored trim and drop-empty).
Not done: the rest of step 4a (about 100 steps), step 4b, step 7 and the measurement. The target of 90+
is **not** reached.

**Status (7 December 2026, later): fit on the train rows answered (D-40), formula proofs run (D-41).** Nine more steps fold: Z-score, Min-max, Outlier clipping,
Percentile flag, Missing value imputation (statistic), Ordinal, Frequency and One-hot encoding, Rare label grouping (`lib/dataHub/transform/foldFit.ts`: the
folder asks the engine what the step learns, from the rows of the `split` column marked train, and writes it into the SQL). Tier 1 is **54 of 192** (target
90+ still not reached; Imbalance steps are random sampling and stay in memory). Proof: `__tests__/live/fitFold.live.test.ts` (12) and
`prepflowFitOnTrain.live.test.ts` (4) on a real DuckDB, 86 parity cases (JavaScript = DuckDB-WASM = native DuckDB, pandas 0 differ). Step 7, the proof half: the
formula suites that run on both paths (`formulaSqlParity.live`, `formulaPandasParity.live` and the unit files) found three differences in the web's committed
state (ALLEXCEPT in a calculated column in SQL and Python, WEEKDAY types in Python), all fixed. **What is still open in P:** step 4b (PrepFlow runs a run of
folded steps as one query and only the preview and statistics come back: it changes `PipelineRunner` and its fitted states, which hold the learned numbers the
folds now write into SQL), calculated columns and measures routed through `formulaToSql` in the app (Dashboard and the page), the rest of step 4a, and the
10,000,000-row measurement.

## Part B: the Dashboard on SQL (plan 05 steps 1 and 2) (1–2 weeks)

The Dashboard draws "inline" datasets in JavaScript (`components/studio/dashboard/chartData.ts`, `filterEngine.ts`,
`aggregate.ts`) and "cursor" datasets through a chunked JavaScript loop that only sums by one field (`aggregateCursor.tsx`, `streamedRequests.ts`,
`queryBatching.ts`, `resultCache.ts`; `widgetQuery.ts` writes SQL only as text to show).

**Finding (7 December 2026): the premise below is not true, so B is bigger than written.** There is no SQL path for the cursor datasets today.
`aggregateCursorDataset` (`aggregateCursor.tsx`) is a JavaScript loop that reads the file 5,000 rows at a time by byte offset and **sums** the chosen
measures by **one** grouping field, and `streamedRequestFor` (`streamedRequests.ts`) sends only that question (one dimension, plain sums, no formula
measure); a chart with two dimensions, another aggregation, a filter or a slicer on such a dataset is drawn from `datasetCache` (the records the page
holds). `widgetSql` (`widgetQuery.ts`) writes SQL text, but only to show it in the performance analyzer ("the browser works the same numbers out itself").
So step 1 first builds the engine path (every aggregation `chartData.ts` has: sum, average, count, distinct count, min, max, median, product, standard
deviation and variance, "don't summarize", the filters of `filterEngine.ts` including the relative-date and top-N ones, calculated fields as SQL from
`lib/formula/sql.ts`), proves it equal to `chartData.ts` on the test dashboards, and only then moves widgets onto it.

1. **Step 1.** Every widget through the cursor path for every source: register an inline dataset with the engine (it
   is there already once Part D lands; before, register the in-memory table) and drop the JavaScript aggregation on
   the desktop. **Check:** every chart type in the chart registry on a test dashboard (bar, line, area, scatter, pie,
   table, matrix, KPI, map, histogram, box, heatmap, funnel, treemap, …: list them from `CHART_REGISTRY` in
   `components/studio/chart-registry`) draws the same
   values as before: a data diff of each widget's points, plus a screenshot.
2. **Step 2.** Measures and calculated fields via `lib/formula/sql.ts` (Part P step 7). The semantic model's DAX
   (`lib/model/dax`) lowered to SQL for the common forms: aggregations, `CALCULATE` with filter arguments (`ALL`,
   `FILTER` over a column, `KEEPFILTERS`), `SUMX`/`AVERAGEX` over a table, `DIVIDE`, time intelligence over the date
   table (`TOTALYTD`, `SAMEPERIODLASTYEAR`, `DATEADD`). The JavaScript evaluator (`interp.ts`) stays for the rest.
   **Check:** the semantic-model tests (`__tests__/model/dax.test.ts`, `__tests__/parity/p07-semantic-model.test.ts`,
   `p08-model-analytics.test.ts`) give the same numbers on both paths; a list of DAX
   functions that lower and those that do not.

**Done when:** both checks pass, and a dashboard over a 10,000,000-row dataset with slicers and three measures
redraws on a slicer change in under 1 s on the desktop (record).

## Order and risks

D, P and B are one track (page memory at the source): P step 4b and D's PrepFlow consumer need each other; B needs P step 7 for measures. After each part: the
web's tests, `studio:sync -- --accept`, the desktop's checks (`npm test`, `npm run typecheck`, `npm run studio:check`, `npm run studio:typecheck`,
`npm run studio:test`, the Rust tests), the real window, docs, a line in `PROGRESS.md`.

- **Parts D, P and B are large and touch the busiest web code** (Data Hub, PrepFlow, Dashboard). Other sessions may be editing the same files: check
  `git status` in `../DLWAY` before each change, keep changes small and in separate files where possible.
- **Lowering `LEGACY_INLINE_MAX_ROWS` before a consumer is moved makes datasets vanish from it** (a consumer sees only what is in the registry).
- **Fit-on-train steps** (scaling, encoding) fold now by asking the engine what they learn from the train rows (D-40); when PrepFlow uses the folder (step 4b) the numbers they learned must still reach `fittedStates` (what the Deployment bundle and a second run of the flow use), which the SQL alone does not hand back. Imbalance steps (random sampling) stay in memory.
