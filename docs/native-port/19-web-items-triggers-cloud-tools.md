# 19. What is left of "web items, native triggers and tools for cloud AI providers"

Written 6 December 2026 (at the user's request, "build these properly"); **cut down on 7 December 2026 to what is not built.** Built and
recorded elsewhere, so removed from this file: Part S (sort text, sum of an empty group: D-28), H (`hampel`), T1 and T3 (file arrival without the
Studio, a Studio run refused while a native one runs: D-30), T2 (a new dataset version starts its pipeline without the Studio: D-39), C (the agent's tools
with Ollama, OpenAI and Anthropic wires: D-31), E (the ONNX file of a PyTorch run as a deployment, served on this computer, every Python app run in an
environment: D-42), L (more layers in the portable IR: D-35, D-36), and, from Parts P and B, the steps in SQL that do not learn from the data (D-37), the nine
that learn from the train rows (D-40), the proof half of step 7 (D-41), PrepFlow's run over a table the engine holds with the fitted states and joins and unions of such tables
(D-45), 90 of 192 steps in SQL with the other 102 named (D-47, plan 04), the Dashboard's engine path for datasets over the limit (D-43) and for inline datasets of 20,000 rows or more
on the desktop (D-46), the DAX lowering wired into the ERD preview (D-44; the model pivot has no component calling it), and, on 10 December, the page's row limit lowered to 200,000 with the consumers changed (D-48: Model Builder's 50,000-row sample, Fine-Tune, the Code editor), a non-folding row-wise step run in slices of 50,000 rows, the saved file copied by Rust, the heap, threshold, 10,000,000-row slicer, 74-chart-type and DAX measurements in a real window (spikes), and desktop parity cases for all 90 folds; and, later the same day, the PyTorch export of a whole table above 200,000 rows written by the engine (D-49), the engine's table carrying dates for the Dashboard (D-46), unions with date columns, 21 row-wise steps in slices (D-45), the nine steps of PrepFlow's Python runtime brought to the JavaScript steps (D-47) and a pivot-table panel on the ERD's model; and, on 11 December, browser training and the PyTorch project over every row of a table above 200,000 rows (D-50, run in a window over 1,000,000 rows), the native engine's data file kept by Rust and the join on date keys (D-50), and, later the same day (fifth part), the generated code files on the whole of a table above 200,000 rows (D-51), the Train button and the Export dialog driven by clicks over 1,000,000 rows with the PyTorch project from it trained, the slicer's seventh region, the Data Hub's views, the date tables and the pivot panel timed in a window, the Data Hub, ERD and pivot panel in the packaged build, a pivot fix for measures written in the simple language, and the registry's parsed-table cache (D-51); and, later the same day (sixth part), the page's limit lowered to 50,000 rows with PrepFlow reading a table the engine holds whole for a step that is not SQL (D-52), two filters on one column in one `CALCULATE` intersecting, the Keras script run, the registry measured to keep nothing, and the slicer and the date table timed in the packaged build. Measurements are in `../mvs/spikes.md`, decisions in `../mvs/decisions.md`. The text of the whole plan is in git history
(`git log --follow -- docs/native-port/19-web-items-triggers-cloud-tools.md`).

The decisions the user left to the defaults (6 December: "go ahead, use the defaults"): D1 text sorts ignoring case, then by code point; D2 the sum of a
group of empty cells is 0; D3 no cloud keys were given, so the three cloud endpoints were tried only with the real servers' replies to a wrong key (a request that works was never tried); D4 a layer with no browser twin
trains on PyTorch and deploys as ONNX.

**Delete this file when everything in it is built**, after recording measurements in `docs/mvs/spikes.md` and decisions in `docs/mvs/decisions.md`;
delete the earlier plan files whose last open items this finishes (03 step 7 with D; 04 steps 4 and 7 with P; 05 steps 1 and 2 with B).

What is still open (12 December 2026, after the eleventh part). **Built in the eleventh part** (D-57, `../mvs/spikes.md` "Eleventh part"): **P** Run a saved recipe folded in SQL when every step of the recipe does (109 of 192 now; the steps are folded one after the other, each asked what the step in memory asks; 8 tests on a real DuckDB), and the generated Python of IP address conversion and Data type casting made to follow the step (two tests in a real Python, both in the desktop runner's strict set: `prep-pandas.py` 191 cases, 0 differ); 8 desktop parity cases (201 over 106 steps). **Built in the tenth part** (D-56, `../mvs/spikes.md` "Tenth part"): **P** ten text steps folded in SQL by running the step's own code on the column's distinct texts and joining the answers to the rows (Stemming, Regex extraction, Text Tokenization, Text Tokens, Detect Language, Score Sentiment, Phonetic fingerprinting, Spell-check against a list, Extract Keywords, Tag Text: 108 of 192 now), 21 desktop parity cases (195 over 105 steps), and the generated Python of Stemming, Text Tokenization and Phonetic fingerprinting made to follow the step. **Built in the ninth part** (D-55, `../mvs/spikes.md` "Ninth part"): **P** five more of the steps folded in SQL, each held to the step's table (Add the source file and line, URL parsing, As-of join, Time between dates, Pivot: 98 of 192 now), 18 desktop parity cases (175 over 95 steps), and the generated Python of Pivot and URL parsing made to follow the step. **Built in the eighth part** (D-54, `../mvs/spikes.md` "Eighth part"): **D** a project folder written from a table above 25,000,000 values (the data file is streamed from the browser's disk into the folder, hash-checked, with the same new / same / ours / edited / foreign handling as any file), the PyTorch script and notebook files above it (the script's zip streams the data file from the disk; the notebook leaves it out and names it), and the disk path run in real Chrome 140 and 158, Edge 158 and Firefox 146 (8,000,000 rows, 40,000,000 values, every check equal; Firefox has no folder picker, so its folder write was not run; the WebKit build available has no origin-private file system and stops with the ceiling's message, as designed); **P** three of the 102 steps folded in SQL, each held to the step's table (Interpolation, IP address conversion, Advanced filter: 93 of 192 now), and the Python twin of Interpolation made to give the step's numbers. **Built in the seventh part** (D-53, `../mvs/spikes.md` "Seventh part"): **D** the website's export above 25,000,000 values: the engine writes the Parquet file to the browser's own disk (the origin-private file system), it is hashed as a stream and streamed into the zip, and the data file of a code export does the same (tables of 8,000,000 and 19,000,000 rows of 5 columns run through the real engine and zip writer in a real Chrome: hashes, rows and sums equal, no file left); **B** the cold first draw of the dashboard measured (five fresh starts of the packaged build, last reply 3.9-5.7 s, median 4.5 s). **Built in the sixth part** (D-52, `../mvs/spikes.md` "Sixth part"): **D** the page's limit is 50,000 rows (it was 200,000), a table the page had saved parsed is a cursor above it like any other, and the readers that need rows take a table of up to 200,000 whole (`WHOLE_READ_MAX_ROWS`) and refuse a larger one with its name; **P** a step that is not SQL, and a join or union that does not fold, run in the page over a table the engine holds when it has at most 200,000 rows (read whole, said in the log), and stop with the reason above it; **B** two filters on one column in one `CALCULATE` intersect, in the evaluator and in SQL; the Keras script run on a file the engine wrote (TensorFlow 2.21, 6,000 rows, validation accuracy 0.9675); what keeps the old registries reachable measured (nothing: 74.1 → 74.4 MB after 32 syncs, after a collection); the slicer and the date table over 10,000,000 rows timed in the packaged build (text 251 / 365 / 419 / 550 / 624 / 713 / 781 ms for 1 to 7 regions, date 276 / 419 / 575 / 676 / 785 / 886 / 1,064 ms). **Open, and why:** **D** the Node script's own ceiling (5,000,000 values), and a browser whose worker has no origin-private file system keeps the old ceiling; **P** the 83 steps that do not fold in SQL (each named with its reason in plan 04, which says which were read through and left: fill series and describe statistics carry rules for series and spreadsheet statistics that a fold could not be held to the page's; autocorrelation, resample series, compare tables, consolidate, the signal steps, drift detection, parse values, schema discovery and promote header were read on 12 December and left) and flows over inline datasets (JavaScript, by design: an inline dataset has at most 50,000 rows); a row-wise step beyond the 21 now runs in the page when the table has at most 200,000 rows; **B** the slicer series in the Vite front end with the orders of the packaged series (the fifth part's series repeated one order, which a page cache answers without the engine). Plan 18's **X1** (the first large native request of a window takes about 1 s) is closed for the packaged build: seven fresh starts gave 145–213 ms for the first call (spikes, last table of "A dataset's new version run without the Studio…"); in the window with the front end from Vite it was 0.9–1.4 s in 20 of 25 starts and no warm-up removed it. Not re-checked in a window: the Gather fix (D-39) and X5's Train of 10,000 pictures in a packaged build.

Most of this is **web code** (shared by the website and the desktop, decision N-4): edit `../DLWAY`, run the web's own tests (`npx vitest run <files>`,
`npx tsc --noEmit`, `npx eslint <files>`), then `studio:sync -- --accept` in the desktop and its checks. Every web change keeps the website working.

---
## Part D: every dataset a cursor source (plan 03 step 7) (1–2 weeks)

The page holds datasets of up to 50,000 rows as JavaScript arrays (`LEGACY_INLINE_MAX_ROWS`, lowered from 1,000,000 to 200,000 on 10 December: D-48, and to 50,000 on 11 December: D-52,
`lib/dataHub/model/toLegacyDataSource.ts`), and the consumers listed below read `rows`. The goal (plan 03): "page memory with a
1M-row dataset open stays under 200 MB", which also removes most of Part M's risk at the source: **met in a window (98 MB above an empty project)**.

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
3. **Lower the limit** in steps (1,000,000 → 200,000 → 50,000, all done: D-48, D-52; going on to the preview size was judged to gain nothing, 50,000 rows being about 20 MB) as the consumers stop needing rows;
   each step is a build patch on `toLegacyDataSource.ts` in the desktop first, then a web change once both apps do it.


### Inventory (step 1, written 7 December 2026 from a search of `rows`/`records` reads on a data source and a read of those lines)

The flat registry is built in `components/studio/StudioShell.tsx` (`legacyDataRegistryFromProject`, `lib/dataHub/model/toLegacyDataSource.ts`);
a dataset is `inline` (`headers`, `rows`, `records`: two copies of every row, as arrays and as objects) up to
`LEGACY_INLINE_MAX_ROWS` (50,000 now; 200,000 until 11 December, 1,000,000 when this table was written), `cursor` (`blobKey`, `rowIndex`, `totalRows`, no rows; `engineRead` when the engine can read it) above that. Who reads
the rows:

| Consumer | Where (reads of `.rows`/`.records`) | What it needs | What the engine gives instead | State |
|---|---|---|---|---|
| Data Hub, ingest and preview | `components/studio/DataHub.tsx` (about 40: building a source from a parse, spilling to the store, the preview grid) | the first rows of a file, then the whole file in the store | the grid pages through the engine already; ingest makes the arrays once and writes the blob | arrays made at ingest; not moved (a file above the limit never makes them) |
| Dashboard | `components/studio/Dashboard.tsx` (about 35: widget data, slicer values, distinct lists, calculated fields, impact of a change, write-back, "explain value", export of the rows under a mark), `dashboard/chartData.ts`, `filterEngine.ts` | aggregates by the shelves, distinct values of a field, a sample of 50 rows, the rows under a mark | `dashboard/engine/` (D-43): every chart's numbers and the slicer values in SQL, a sample of 5,000 rows | datasets over the limit: moved (D-43); inline datasets of a Data Hub version from 20,000 rows on the desktop and with no date or list column: moved (D-46); the others, and the website: JavaScript |
| Code editor | `components/studio/CodeEditor.tsx` (about 13: `hubData` is `JSON.stringify(records)` in the snippet) | the rows as data for a script, 200 for the preview | a file path (the version's Parquet) for the script, the first 200 rows by a query | over the limit: stops with the reason (`assertWholeReadable`); up to it: not moved |
| Model Builder, code and shapes | `components/studio/builder/tfCodeGenerator.ts` (about 20: the class names are `records.map(String)` made distinct and sorted, the first row, the row count), `lib/ml/builderDataset.ts` (`rows` and `records` mapped once more) | the distinct values of the target, the first row, `count(*)` | three small queries | not moved; it generates from the 50,000-row sample of a table over the limit |
| Model Builder, browser training | the generated TF.js code reads every row into tensors | all rows, as numbers | nothing: the browser's training needs them in the page | **trains on every row** of a table over the limit, a page of 20,000 rows at a time (D-50: the engine holds out, shuffles and counts, the generated code asks `dlway.pull`; up to 10,000,000 rows; run in a window over 1,000,000); the code files (Keras, Node, script, notebook) still carry the 50,000-row seeded sample (D-48) |
| Model Builder, PyTorch path | `lib/portable/data/exportVersion.ts` (`dataset.records` into `writeParquet`, the hold-out split by `assignSplit` over the records) | the feature columns as numbers, the target, the split | `COPY (SELECT … ) TO 'data.parquet'` in the engine; the split needs the target column only (stratified by it), which is one column fetched | over the limit: **exports the whole table** (D-49: the engine writes the file, the split is the page's own algorithm over two columns; up to 25,000,000 values through the page, up to 20,000,000 rows when the native engine's file is kept by Rust, D-50); the sample is still what the script, notebook, Keras and Node exports carry |
| Fine-Tune | `components/studio/finetune/useFineTune.ts`, `lib/fineTune/datasets.ts` (a large file is loaded whole as `records` through `largeLoad`) | the columns a recipe names, to build text examples | a streamed read of those columns to a JSONL file | reads through the engine with its own cap (`ML_MAX_ROWS` = 200,000) |
| PrepFlow | `lib/ml/preprocessing/datasetLoader.ts` (`parsed.rows` into a `DataFrame`; a cursor source is read whole), `PrepFlowPanel/index.tsx` (`dfFromRecords`) | the table as a `DataFrame` | Part P step 4b (the run of folded steps as one query), and chunks of 50,000 rows for a step that is not SQL | datasets over the limit: step 4b built with the fitted states and joins and unions (D-45); a row-wise step that does not fold runs in slices of 50,000 rows (8 steps), any other stops with the reason; inline datasets: not moved |
| Small tables | `lib/ml/modelTables.ts`, `lib/experiments/liveTables.ts`, `lib/pipelines/report/chartResults.ts`, `PrepFlowPanel/DatasetBrowserPanel.tsx`, `RelationalFeaturesForm.tsx`, `erd/ERDCanvas.tsx`, `dashboard/liveModelSources.ts` | a table of a few hundred rows made by the app itself, or a sample | nothing to change | stays |

Reading it: the three consumers that hold the most rows (Dashboard, Model Builder's two paths, PrepFlow) each need a different
engine query, and none of them can drop `rows` until its replacement exists; lowering the limit before then would make a
dataset vanish from them (they see only what is in the registry). That order is the one in step 2.

**Done when:** with a 1,000,000-row dataset open in Data Hub, PrepFlow, Dashboard and Model Builder, the page's heap
(M1's measurement) stays under 200 MB above an empty project; every consumer's result unchanged on the test datasets.

**Status (10 December 2026).** Built (D-48): the limit is **200,000** and a dataset above it is an engine-read source; the Dashboard (D-43, D-46) and PrepFlow (D-45) read engine tables; PrepFlow
runs eight row-wise steps in slices of 50,000 rows and any other step that would read a table over the limit whole stops with the reason (`assertWholeReadable`, also the Code editor's
`hubData`); Model Builder trains, exports and writes code from a 50,000-row seeded reservoir sample it makes in the engine (`getRandomSample`); Fine-Tune reads through the engine. **Heap, in the
window:** 126 MB empty, 224 MB with PrepFlow, the Dashboard and Model Builder opened in turn on a 1,000,000-row dataset: 98 MB above, under the target of 200 MB (`../mvs/spikes.md`, "The row
limit, the page's heap and the open items"). **Built after (10 December, third part):** the portable project's data file for a whole table above 200,000 rows (D-49), with the split in the engine and the classes read there. **Built after (11 December):** browser training on the whole of such a table (D-50; the asynchronous code is the paged script, `dlway.pull`, so `tfCodeGenerator.ts` stayed synchronous).
**Built after (11 December, later):** the generated code files on the whole of such a table (D-51), the Data Hub's table views over the 1,000,000-row dataset and the packaged build's Data Hub, ERD and heap, measured in a window (`../mvs/spikes.md` "Fifth part"); and the limit lowered to **50,000** with the readers that need rows taking a table of up to 200,000 whole and PrepFlow running a step the engine cannot in the page on such a table (D-52, "Sixth part": a 100,000-row Parquet file in a window, a filter in the engine and a PCA after it in the page, Train on every row). The website's export above 25,000,000 values was built later on 11 Dec (D-53), and the folder write, the script and notebook files and three more folds after it (D-54). **Open:** see the list at the top.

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

**Done when:** at least the table-operation steps fold (target: tier 1 from 40 to 90+, every remaining JavaScript step named with why it cannot fold); a 10-step SQL-tier flow over
10,000,000 rows runs on the desktop without rows entering the page (heap measured) and gives the same file as the JavaScript run on 100,000 rows; the formula suite agrees.

**Status (10 December 2026).** Built and recorded: step 4a to **90 of 192** steps (93 since D-54, 98 since D-55, 108 since D-56, 109 since D-57) with the other 102 (83 now) named in groups with their reasons (D-47; plan 04 "Why the other 102 steps do not
fold"), with a desktop parity case for every fold (147 cases over 86 steps on 10 December, 157 over 89 after D-54, 175 over 95 after D-55: JavaScript = DuckDB-WASM = the native engine, pandas where it can run the case); step 4b with the fitted states and
joins and unions of engine tables (D-45); a row-wise step that does not fold run in slices of 50,000 rows (21 steps since the third part: D-45) and the saved file copied into the store by Rust with no bytes through
the page (D-45); the 10,000,000-row flow (4.8 s, saved in 8.4 s: spikes); step 7: the formula proofs on both paths (D-41) and the Dashboard's calculated fields and measures through
`lib/formula/sql.ts`, also for inline datasets of 20,000 rows or more on the desktop (D-46). The page's synchronous readers (the Data Grid and the preview panels) still use the rows, so a formula
in them is still JavaScript. PrepFlow's Python runtime agrees with the steps for Normalize and Stopword removal and, since the third part, for the nine other steps it wrote differently (D-47: every one of the 147 parity cases
runs through the runtime, 89 of them in pandas, 0 differ). A union of an engine table with a table the page holds folds when a column is a date, and, since 11 December, so does a join on date keys (D-50: SQL's equality, which is the page's to the microsecond; 30 joins against the in-memory step). Since 11 December (D-52) a step that is not SQL, and a join or union that does not fold, run in the page over a table the engine holds when it has at most 200,000 rows (read whole, said in the log), and stop with the reason above that. **Open:** the 102 steps that do not fold in SQL (by design: each is named with its reason in plan 04) and flows over inline datasets (JavaScript, by design: they hold at most 50,000 rows now).

## Part B: the Dashboard on SQL (plan 05 steps 1 and 2) (1–2 weeks)

**Status (10 December 2026).** Step 1 is built for the datasets over the limit (D-43) and for inline datasets of a Data Hub version from 20,000 rows on the desktop (D-46): every chart
type's numbers in SQL, proven equal to `chartData.ts` by a data diff of 420 cases and the inline cases (`__tests__/live/dashboardEngine.live.test.ts`, DuckDB-WASM); the website and
smaller datasets still draw with `chartData.ts`; a table with a list or struct column stays in JavaScript, and, since the third part, a table with a date column goes to the engine too (D-46). Step 2: calculated fields and
formula measures go through `lib/formula/sql.ts` (D-43); the DAX lowering (D-44) is wired into the ERD preview with the interpreter as the fallback, and a Pivot table button on the ERD's measures panel opens the model pivot
(`ModelPivotPanel.tsx`: rows, one column and measures picked, the answer from the engine or the evaluator, the DAX shown); the matrix's exact median is one `quantile_disc` list. **Measured in a window (10 December, spikes):** the slicer over 10,000,000 rows, 567–682 ms at one region to **980–1,014 ms
at six** (1,191 ms before; the seventh not driven), so the target of under 1 s holds up to four regions and is borderline at five and six; the threshold of 20,000 rows (kept); all 74 chart
types over a 1,000,000-row dataset (0 errors; the types that need fields the test dashboard did not give say so); the DAX preview (first call 10.5 s → 1.45 s after the tables are written as JSON).
**Open:** the slicer and the date tables in the packaged build (not timed there), and a first draw of a dashboard that is not dominated by noise. Measured on 11 December in a window with the Vite front end: the slicer's seventh region over 10,000,000 rows (median 962 ms), the date tables against text ones (alike once drawn), the pivot panel (fixed for measures in the simple language, D-51).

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
- **Lowering `LEGACY_INLINE_MAX_ROWS` before a consumer is moved makes datasets vanish from it** (a consumer sees only what is in the registry): the 200,000 limit of 10 December and the 50,000 limit of 11 December were each taken with the consumers changed in the same stretch of work (breaking change accepted by the user): the whole-table readers (`assertWholeReadable`, 200,000 rows) came first.
- **Fit-on-train steps** (scaling, encoding) fold by asking the engine what they learn from the train rows (D-40) and hand the learned state back as `fittedStates` (D-45; `fitOnEngine.ts`). The random resamplers fold (D-47); the neighbour-based ones (SMOTE and the hybrids, NearMiss) stay in memory.
