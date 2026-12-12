# 04. PrepFlow, Transform and formulas

**Goal.** Cleaning and preparing data runs natively: in DuckDB where the step is expressible in SQL, in Python where a
library is needed, and in Rust for the rest. The page builds the flow and shows previews; it does not process rows.

**Size XL.** Removes: B2 and B1 (see the README's three bottlenecks). (PrepFlow's Python target comes with plan 06).

## Today

- **PrepFlow has 114 steps implemented in JavaScript:** `lib/ml/preprocessing/` (30,700 lines). The step code is in
  `transforms/`, the runner in `pipeline.ts`, the worker in `worker-entry.ts`. Flows run in the page or in a page
  worker. Its target selector offers "Browser · JavaScript" or "Jupyter · connect first".
- **PrepFlow already writes Python** (pandas) for each step: `lib/ml/preprocessing/pythonCodeGenerator.ts`. That is
  what the Jupyter target runs.
- **Data Hub Transform** (`lib/dataHub/transform/`, 9,200 lines) folds steps that are expressible as SQL down to the
  engine ("SQL steps fold down to the engine · later steps run locally"). Steps after the first one that cannot fold
  run in JavaScript. A full run happens on "Apply"; the preview is a 10k-row sample.
- **The formula engine** (`lib/formula/`, 9,900 lines: calculated columns, measures, a DAX-like language) evaluates in
  JavaScript. It also generates SQL (`lib/formula/sql.ts`) and pandas (`lib/formula/pandas.ts`) for the same
  expressions.

## Design: three tiers per step, cheapest first

| Tier | Where | When |
|---|---|---|
| 1. SQL | Native DuckDB | The step is a pure table transformation (filter, select, rename, cast, fill with a constant or a statistic, dedupe, sort, group, join, pivot, window, string and date functions, formulas via `lib/formula/sql.ts`) |
| 2. Python | Project environment through plan 06 (pandas, scikit-learn) | The step needs a library: TF-IDF, imputation by model, outlier models, encoders that are fitted. The code already exists in `pythonCodeGenerator.ts` |
| 3. Rust | `domain/prep/` | Steps that are neither, or that must work without Python: string distance and fuzzy grouping (`stringDistance.ts`, `valueSimilarity.ts`), supervised binning, phonetic grouping. Port the web's algorithm (decision N-2) |

The JavaScript implementation stays as the reference and the fallback until each step's native tier has passed its
parity test.

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | **Inventory.** A table of all 114 steps: which tier, why, and whether Transform already folds it. Generate it from `lib/ml/preprocessing/registry.ts` and the Transform folder's SQL compiler; write it into this file | Table complete; counts per tier known |
| 2 | **Parity harness.** For each step: fixture input tables (types, nulls, unicode, dates), run the JavaScript step and the native tier, and compare. Exactly for tiers 1 and 3; within a numeric tolerance for fitted Python steps | Harness runs in CI (Node + a Rust test binary + Python when present) |
| 3 | **PrepFlow target "This computer".** With plan 06 in place, make it the default on the desktop and check the Jupyter target runs whole flows | A flow of 10 steps runs through Python and saves a version |
| 4 | **SQL tier.** Extend the Transform folding compiler to every tier-1 step, and give PrepFlow the same compiler, so a run of consecutive tier-1 steps becomes one SQL query. This is shared logic: web repository (decision N-4) | 100% of tier-1 steps fold; a 10M-row flow of SQL steps runs without rows entering the page |
| 5 | **Rust tier** for the tier-3 steps | Parity tests green |
| 6 | **Mixed flows.** Run the flow natively end to end in Rust's orchestration: SQL segments in DuckDB, Python steps given a Parquet file and returning one, Rust steps in between. The page sees only the preview sample and the step statistics | A flow mixing all three tiers on 5M rows completes; page memory flat |
| 7 | **Formulas:** calculated columns and measures through `lib/formula/sql.ts` when the expression compiles; JavaScript only for the rest | Same values on the formula test suite (`lib/formula` tests) |
| 8 | Turn off the JavaScript path per step once its native tier has been green in the real window for a week; keep it reachable with a developer switch | — |

## Benchmarks

- **PrepFlow:** a 10-step flow on 100k, 1M and 10M rows, JavaScript against native.
- **Transform:** "Apply" on 10M rows.
- **Formulas:** a measure over 10M rows.

## Risks

- **Semantics differ between JavaScript, SQL and pandas** (null handling, rounding, date parsing, string comparison and
  case). The parity harness is the guard, and differences found go to the web repository as fixes, not desktop special
  cases.
- **Sample previews and full runs must agree.** Run the same plan on the sample and on the full table; never two code
  paths.

## Step 3, PrepFlow on "This computer" (5 December 2026)

- **The default.** The desktop attaches "This computer" (the project's Python) at start-up, and the web's rule sends
  a flow to Jupyter whenever a kernel is attached. But the Python PrepFlow writes needs seven packages whatever the
  steps (numpy, pandas, scikit-learn, imbalanced-learn, scipy, nltk, rapidfuzz: `CORE_REQUIREMENTS`) and installs the
  missing ones, which the desktop refuses in a person's own environment. In the test project's CUDA environment
  (without imbalanced-learn, nltk and rapidfuzz) every run stopped with that refusal. Now Python is the default only
  when the project's Python has all seven (`overrides/lib/desktop/prepflowRuntime.ts`, by `pyenv_packages`; two build
  patches on `PrepFlowPanel/index.tsx`), else the browser; the menu still offers "Jupyter · Python". Real window: the
  CUDA environment gives "Browser · JavaScript", `D:\Installed\Python` (all seven) "Jupyter · Python".
- **A whole flow in Python.** Ten steps on iris (trim, case, rename, filter, z-score, derived column, drop missing,
  deduplicate, sort, remove a column) ran on the attached kernel in 2 s (150 → 54 rows, 5 columns) and "Save result"
  wrote it as version 2 of iris.csv. Two steps first chosen, `round-numbers` and `duplicate-column`, have no Python in
  the web's runtime ("Remote Python support is not implemented"): the inventory above counts 82 such steps; a flow
  with one of them has to run in the browser.

- **Asking to install (the user's answer, 5 December).** "Ask the user to allow us to install these packages in an
  environment for faster processing; the user can deny and use the slower browser." When the project's Python lacks
  some of the seven, PrepFlow shows a line under its header naming the environment and the missing packages, with
  **Install** (`pyenv_install` into that environment, pip's last line shown while it runs, Stop) and **Use the
  browser** (remembered for that environment; asked again only when the person chooses "Jupyter · Python" while
  packages are still missing). After an install PrepFlow checks again and Python becomes the default.
  `overrides/lib/desktop/{prepflowRuntime.ts,PrepFlowInstallOffer.tsx}`, one more patch on `PrepFlowPanel/index.tsx`,
  unit tests in `overrides/lib/desktop/__tests__/prepflowRuntime.test.ts`.

## Parity harness (step 2, SQL tier, 4 December 2026)

`node scripts/parity/prep-sql.mjs` runs 46 cases over 36 of the 40 SQL-foldable steps (`scripts/parity/prep-sql-cases.mjs`:
a fixture table with mixed case, non-ASCII letters, empty cells, negative and fractional numbers, booleans, a quoted
comma and a duplicate row) on the vendored code: each step as JavaScript (`PipelineRunner`) and its folded SQL (the
Transform folder, typed where needed) in DuckDB-WASM. It writes the SQL with both results to
`src-tauri/tests/fixtures/prep_sql_cases.json`, and the Rust test
`domain::studio::engine::tests::prep_steps_fold_to_the_same_rows_natively` runs every case on the native engine.

- **Native = DuckDB-WASM on all 46 cases** (checked to fail when one expected cell is changed). It runs with the
  other `domain::studio` tests in CI.
- **JavaScript ≠ SQL in 2 cases**, a difference in the web's shared logic (the app picks SQL or JavaScript by table
  size, so a person can get either), for the web repository:
  1. *Sort rows* on text: JavaScript orders without regard to case (`Karachi`, `KARACHI`, `lahore`, `Lahore`), SQL by
     byte value (`KARACHI`, `Karachi`, `Lahore`, `lahore`).
  2. *Aggregate / Group by* `sum` of a group whose values are all empty: JavaScript gives 0, SQL gives NULL.
- Not covered yet: 4 foldable steps (edit-cells, row-split, replace-errors, format-column: settings that fold not
  worked out), dates, and the Python and Rust tiers (their steps do not exist natively yet).

**State on 7 December 2026 (the two differences above are fixed: D-28 and D-38).** The harness now has 86 cases; JavaScript = DuckDB-WASM = native DuckDB on all of
them, and `scripts/parity/prep-pandas.py` runs 50 of them through the Data Hub's pandas code and 68 through PrepFlow's own Python: 0 differ (six differences in
PrepFlow's Python were fixed on the way, D-37 and D-40). Tier 1 is 54 of 192 (the inventory below was regenerated). Step 4 is **partly** done: 14 more steps fold since
the 4 December count of 40, among them the nine that learn from the data, which fold by asking the engine what they learn from the train rows (D-40,
`lib/dataHub/transform/foldFit.ts`). **Open:** 4a (the other table-operation steps), 4b (PrepFlow runs a run of folded steps as one query: the numbers a fitted step
learns must still reach `fittedStates`), step 7 (the formula suites now run on both paths and agree, D-41; calculated columns and measures are not yet routed through
`lib/formula/sql.ts` in the app), the 10,000,000-row measurement, and steps 5, 6 and 8.

**State on 12 December 2026 (latest): tier 1 is 109 of 192** (Run a saved recipe folds when every step of the recipe does, D-57; see "Folded on 12 December 2026 (D-57)" and "Why the other 83 steps do not fold"). **State on 12 December 2026 (later): tier 1 is 108 of 192** (ten text steps folded after the 98 below, by running the step's own code on the column's distinct values; see "Folded on 12 December 2026 (D-56)" and "Why the other 84 steps do not fold"). **State on 12 December 2026: tier 1 is 98 of 192** (Add file and line, URL parsing, As-of join, Time between dates and Pivot folded after the 93 of 11 December; see "Why the other 94 steps do not fold"). **State on 11 December 2026 (later): tier 1 is 93 of 192** (Interpolation, IP address conversion and Advanced filter folded after the 10 December count below; see "Why the other 99 steps do not fold"). **State on 10 December 2026: tier 1 is 90 of 192, the target of 90+ is met.** 36 steps folded since the 54 of 7 December, each with a live proof on a real DuckDB
(`__tests__/live/*Fold.live.test.ts`: the whole `__tests__/live` folder passes, 160 tests on DuckDB-WASM). Desktop parity cases (JavaScript = DuckDB-WASM = native DuckDB) were added only for the two
text steps of the last group: the fixture test `prep_steps_fold_to_the_same_rows_natively` passes over 90 cases of 52 steps, and the other 34 new folds are held by the live proofs alone. First 23 steps (Add rows, Correct P-values,
Assert not null / range / unique, Correlation matrix, Create table, Demote header, Derive columns, Expand rows, Extract date parts, Fill dates, Generate sequence, Join, Lorenz
curve, Outlier flag, Outlier treatment, Polynomial features, Sample rows, Sessionize, Target encoding, Union, Weight-of-evidence encoding); then 13 steps
(`foldBuild.ts`: Generate date table, Generate random data, Sample size and power, Transpose, Split dataset; `foldStats.ts`: Survival curve, Signal magnitude; `foldSpecial.ts`: Geo
calculate, Hashing encoding, Random under-sampling, Random over-sampling, Normalize values within a delimited cell, Stopword removal). A step folds only inside the settings
where its SQL is exactly the step's result: otherwise the folder refuses and the step runs in the page (on a table the engine holds, the run stops with the reason, D-45).
The refusals are the same few everywhere: a column the table does not have, or of a type the step reads another way; text that is not plain ASCII where JavaScript and SQL
differ in letter case, spaces or sorting (the two text steps above, Find and replace, Explode to rows, Hashing); a table with a column named like one the folders use for
themselves (`_rn`, or starting `__`); a resampler on a table with a `split` column; more than a million rows (or 100,000 copies) for a seeded draw, which is worked out in
JavaScript and written into the query as one letter for each row; a table made from settings with more than 20,000 cells. **Found on the way (not the SQL's, not fixed):**
PrepFlow's Python runtime writes **Normalize values within a delimited cell** and **Stopword removal** another way than the steps (it ignores the output delimiter, the dedupe
and the unmapped setting, matches the mapping's words without lower-casing the data's, takes the custom stopwords as one comma-separated text where the Studio's form gives a
list, and uses scikit-learn's stopword list where the step has its own 179 words), so the four parity cases of those steps are marked `prepflowPython: false` in
`scripts/parity/prep-sql-cases.mjs` and skipped by `prep-pandas.py` (the other 86 cases: 0 differ). Joins and unions of tables the engine holds run through PrepFlow
(`prepflowEngine.live.test.ts`: inner, left and union, each with both tables in the engine, the lookup in the page, and the left table in the page; the rows are compared as a
set, a database returns a join's rows in no fixed order, and a fuzzy join stops the run with its reason).


## Inventory (step 1, 4 December 2026)

Generated from the vendored code by `node scripts/prep-inventory.mjs --markdown` (it loads the step registry and asks
the code itself): **192 registered steps** (the plan's 114 was an older count). "SQL today": the Transform folder
compiles the step to DuckDB SQL (`compileSql.ts` or the typed compiler `compileTypedSql.ts`). "pandas today":
Transform's pandas generator (`codegen/pandas.ts`) or PrepFlow's Python runtime (`pythonCodeGenerator.ts`) handles
it. The tier is provisional, from today's code: 1 when it folds to SQL, 2 when only pandas has it, 3 when it runs only
in JavaScript. Steps 4 and 5 move steps between tiers (many tier-3 steps are plain table operations that belong in
SQL: they simply have no folder yet).

| | Count |
|---|---|
| Steps | 192 |
| Fold to SQL today (tier 1) | 109 |
| pandas only (tier 2) | 20 |
| JavaScript only (tier 3) | 63 |

By category:

| Category | Steps | Tier 1 (SQL) | Tier 2 (pandas only) | Tier 3 (JavaScript only) |
|---|---|---|---|---|
| aggregate | 18 | 8 | 1 | 9 |
| audio | 2 | 0 | 2 | 0 |
| cleaning | 24 | 20 | 2 | 2 |
| code | 1 | 0 | 1 | 0 |
| combine | 7 | 2 | 0 | 5 |
| datetime | 3 | 3 | 0 | 0 |
| derive | 10 | 9 | 0 | 1 |
| encoding | 7 | 7 | 0 | 0 |
| featureEngineering | 13 | 2 | 2 | 9 |
| imaging | 13 | 0 | 0 | 13 |
| imbalance | 6 | 2 | 4 | 0 |
| mlprep | 3 | 2 | 1 | 0 |
| row | 8 | 8 | 0 | 0 |
| scaling | 3 | 2 | 1 | 0 |
| signal | 13 | 1 | 0 | 12 |
| specialized | 2 | 2 | 0 | 0 |
| structural | 32 | 24 | 3 | 5 |
| text | 15 | 11 | 2 | 2 |
| timeseries | 8 | 3 | 0 | 5 |
| validation | 4 | 3 | 1 | 0 |

Every step:

| Step | Category | SQL today | pandas today | Tier |
|---|---|---|---|---|
| `adjust-p-values` Correct P-values | aggregate | yes |  | 1 |
| `aggregate-group-by` Aggregate / Group By | aggregate | yes | yes | 1 |
| `bootstrap-interval` Bootstrap Interval | aggregate |  |  | 3 |
| `correlation-matrix` Correlation Matrix | aggregate | yes | yes | 1 |
| `count-rows` Count rows | aggregate | yes | yes | 1 |
| `describe-statistics` Descriptive Statistics | aggregate |  | yes | 2 |
| `event-windows` Time Windows | aggregate |  |  | 3 |
| `fit-distribution` Fit Distribution | aggregate |  |  | 3 |
| `forecast-series` Forecast | aggregate |  |  | 3 |
| `goal-seek` Goal Seek | aggregate |  |  | 3 |
| `kaplan-meier` Survival Curve | aggregate | yes | yes | 1 |
| `linear-solver` Linear Solver | aggregate |  |  | 3 |
| `lorenz-curve` Lorenz Curve | aggregate | yes | yes | 1 |
| `regression-analysis` Regression | aggregate |  |  | 3 |
| `sample-size-calculator` Sample Size and Power | aggregate | yes |  | 1 |
| `sessionize` Sessionize | aggregate | yes | yes | 1 |
| `statistical-test` Statistical Test | aggregate |  |  | 3 |
| `what-if-table` What-If Table | aggregate |  |  | 3 |
| `mel-spectrogram` Mel Spectrogram Extraction | audio |  | yes | 2 |
| `resample-waveform` Audio Waveform Resampling | audio |  | yes | 2 |
| `bin` Bin numbers into groups | cleaning | yes | yes | 1 |
| `deduplicate-rows` Record Deduplication | cleaning | yes | yes | 1 |
| `dictionary-replace` Spell-check against a list | cleaning | yes |  | 1 |
| `drop-constant-columns` Constant Column Removal | cleaning | yes | yes | 1 |
| `drop-missing-rows` Row-Wise Missing Value Removal | cleaning | yes | yes | 1 |
| `fill-forward-backward` Forward and Backward Fill | cleaning | yes | yes | 1 |
| `find-replace` Find and replace | cleaning | yes | yes | 1 |
| `fuzzy-cluster` Fuzzy String Clustering | cleaning |  | yes | 2 |
| `impute-constant` Missing Value Imputation (Constant) | cleaning | yes | yes | 1 |
| `impute-model` Fill empty cells from the other columns | cleaning |  |  | 3 |
| `impute-statistic` Missing Value Imputation (Statistic) | cleaning | yes | yes | 1 |
| `interpolate-numeric` Interpolation (Linear / Quadratic) | cleaning | yes | yes | 1 |
| `label-noise-diagnostics` Label Noise Diagnostics | cleaning |  | yes | 2 |
| `merge-duplicates` Merge duplicates into one record | cleaning |  |  | 3 |
| `normalize-delimited-tokens` Normalize Values Within a Delimited Cell | cleaning | yes | yes | 1 |
| `outlier-flag` Outlier Detection | cleaning | yes | yes | 1 |
| `outlier-treatment` Outlier Treatment | cleaning | yes | yes | 1 |
| `percentile-flag` Percentile Classification Flag | cleaning | yes | yes | 1 |
| `phonetic-fingerprint` String Phonetic Fingerprinting | cleaning | yes | yes | 1 |
| `remove-errors` Remove errors | cleaning | yes | yes | 1 |
| `replace-errors` Replace errors | cleaning | yes | yes | 1 |
| `round-numbers` Round numbers | cleaning | yes | yes | 1 |
| `standardize-values` Standardize Values | cleaning | yes | yes | 1 |
| `winsorize` Outlier Clipping / Winsorization | cleaning | yes | yes | 1 |
| `custom-code` Custom Code | code |  | yes | 2 |
| `compare-tables` Compare two tables | combine |  |  | 3 |
| `consolidate` Consolidate tables | combine |  |  | 3 |
| `geocode-places` Geocode from a table of places | combine |  |  | 3 |
| `join` Join | combine | yes | yes | 1 |
| `record-linkage` Link records (probabilistic) | combine |  |  | 3 |
| `scd-merge` Update a slowly changing dimension | combine |  |  | 3 |
| `union` Union / Append | combine | yes | yes | 1 |
| `date-difference` Time between dates | datetime | yes | yes | 1 |
| `extract-date-parts` Date/Time Component Extraction | datetime | yes | yes | 1 |
| `fill-datetime` Datetime Forward/Backward Fill | datetime | yes | yes | 1 |
| `column-math` Arithmetic on a column | derive | yes | yes | 1 |
| `conditional-column` Conditional column | derive | yes | yes | 1 |
| `derive-column` Derive Column (Formula) | derive | yes | yes | 1 |
| `derive-columns` Custom columns (several formulas) | derive | yes | yes | 1 |
| `duplicate-column` Duplicate column | derive | yes | yes | 1 |
| `fill-series` Fill series | derive |  |  | 3 |
| `index-column` Index column | derive | yes | yes | 1 |
| `percent-of-total` Percent of total | derive | yes | yes | 1 |
| `rank-column` Rank | derive | yes | yes | 1 |
| `running-total` Running total | derive | yes | yes | 1 |
| `frequency-encode` Frequency / Count Encoding | encoding | yes | yes | 1 |
| `hashing-encode` Hashing Encoding | encoding | yes | yes | 1 |
| `one-hot-encode` One-Hot Encoding | encoding | yes | yes | 1 |
| `ordinal-encode` Ordinal / Label Encoding | encoding | yes | yes | 1 |
| `rare-label-grouping` Rare Label Grouping | encoding | yes | yes | 1 |
| `target-encode` Target / Mean Encoding | encoding | yes | yes | 1 |
| `woe-encode` Weight of Evidence (WoE) Encoding | encoding | yes | yes | 1 |
| `association-rules` Association Rules (Market Basket) | featureEngineering |  |  | 3 |
| `cluster-features` Cluster Distance Features (K-Means) | featureEngineering |  | yes | 2 |
| `cluster-quality` Cluster Quality (choose k) | featureEngineering |  |  | 3 |
| `cluster-rows` Cluster Rows | featureEngineering |  |  | 3 |
| `detect-anomalies` Detect Anomalies | featureEngineering |  |  | 3 |
| `geo-calculate` Geo Calculate | featureEngineering | yes |  | 1 |
| `graph-analysis` Graph Analysis | featureEngineering |  |  | 3 |
| `learn-rules` Learn Rules | featureEngineering |  |  | 3 |
| `polynomial-features` Polynomial and Interaction Features | featureEngineering | yes | yes | 1 |
| `project-rows` Project Rows | featureEngineering |  |  | 3 |
| `relational-features` Relational Aggregation Features | featureEngineering |  | yes | 2 |
| `select-features` Select Features | featureEngineering |  |  | 3 |
| `shortest-paths` Shortest Paths | featureEngineering |  |  | 3 |
| `image-augment` Image Spatial Augmentation | imaging |  |  | 3 |
| `image-blur` Blur or sharpen images | imaging |  |  | 3 |
| `image-color-mask` Pick out a colour | imaging |  |  | 3 |
| `image-contrast` Grey, contrast and brightness | imaging |  |  | 3 |
| `image-edges` Detect edges | imaging |  |  | 3 |
| `image-measure` Measure images | imaging |  |  | 3 |
| `image-morphology` Grow, shrink and clean shapes | imaging |  |  | 3 |
| `image-normalize` Image Channel Normalization | imaging |  |  | 3 |
| `image-quality-check` Image Quality / Blur Detection | imaging |  |  | 3 |
| `image-resize` Image Resizing | imaging |  |  | 3 |
| `image-shapes` Find outlines, lines and circles | imaging |  |  | 3 |
| `image-texture` Describe texture | imaging |  |  | 3 |
| `image-threshold` Threshold images (black and white) | imaging |  |  | 3 |
| `near-miss` NearMiss Under-Sampling | imbalance |  | yes | 2 |
| `random-oversample` Random Over-Sampling | imbalance | yes | yes | 1 |
| `random-undersample` Random Under-Sampling | imbalance | yes | yes | 1 |
| `smote` SMOTE Oversampling | imbalance |  | yes | 2 |
| `smote-enn` SMOTE-ENN Hybrid | imbalance |  | yes | 2 |
| `smote-tomek` SMOTE-Tomek Hybrid | imbalance |  | yes | 2 |
| `data-valuation` Data Valuation (KNN Shapley) | mlprep |  | yes | 2 |
| `row-split` Split rows into train, validation and test | mlprep | yes |  | 1 |
| `split-dataset` Dataset Split (Train / Val / Test) | mlprep | yes | yes | 1 |
| `add-row-origin` Add the source file and line of each row | row | yes |  | 1 |
| `advanced-filter` Advanced filter | row | yes |  | 1 |
| `filter-rows` Filter Rows | row | yes | yes | 1 |
| `keep-duplicates` Keep duplicates only | row | yes | yes | 1 |
| `keep-rows` Keep or remove rows by position | row | yes | yes | 1 |
| `reverse-rows` Reverse rows | row | yes | yes | 1 |
| `sample-rows` Sample rows | row | yes |  | 1 |
| `sort-rows` Sort Rows | row | yes | yes | 1 |
| `min-max-scaling` Min-Max Scaling | scaling | yes | yes | 1 |
| `pca` PCA / SVD Dimensionality Reduction | scaling |  | yes | 2 |
| `z-score-standardization` Z-Score Standardization | scaling | yes | yes | 1 |
| `signal-calibrate` Calibrate to units | signal |  |  | 3 |
| `signal-despike` Remove spikes (Hampel) | signal |  |  | 3 |
| `signal-detrend` Remove drift (detrend) | signal |  |  | 3 |
| `signal-envelope` Envelope | signal |  |  | 3 |
| `signal-filter` Filter (Butterworth) | signal |  |  | 3 |
| `signal-magnitude` Vector magnitude | signal | yes |  | 1 |
| `signal-notch` Remove mains hum (notch) | signal |  |  | 3 |
| `signal-peaks` Find peaks | signal |  |  | 3 |
| `signal-resample` Resample to a fixed rate | signal |  |  | 3 |
| `signal-smooth` Smooth | signal |  |  | 3 |
| `signal-spectrogram` Spectrogram | signal |  |  | 3 |
| `signal-spectrum` Spectrum (FFT) | signal |  |  | 3 |
| `signal-window-features` Window features (for learning) | signal |  |  | 3 |
| `ip-convert` IP Address Conversion | specialized | yes | yes | 1 |
| `url-parse` URL Parameter Parsing | specialized | yes | yes | 1 |
| `add-rows` Added Rows | structural | yes |  | 1 |
| `apply-per-group` Apply Steps to Each Group | structural |  |  | 3 |
| `as-of-join` As-Of Temporal Join | structural | yes | yes | 1 |
| `blend-data` Blend Data | structural |  |  | 3 |
| `build-structured` Build JSON / XML from columns | structural |  |  | 3 |
| `cast-type` Data Type Casting | structural | yes | yes | 1 |
| `column-select` Keep / Remove Columns | structural | yes | yes | 1 |
| `create-table` Blank Table | structural | yes |  | 1 |
| `demote-header` Headers as first row | structural | yes | yes | 1 |
| `drop-empty-records` Entirely Empty Record Pruning | structural | yes | yes | 1 |
| `edit-cells` Edited Cells | structural | yes | yes | 1 |
| `expand-rows` Expand Rows | structural | yes | yes | 1 |
| `explode-to-rows` Explode Delimited Column to Rows | structural | yes | yes | 1 |
| `flatten-hierarchy` Flatten Hierarchy | structural |  | yes | 2 |
| `format-column` Format Column | structural | yes | yes | 1 |
| `generate-date-table` Generate Date Table | structural | yes |  | 1 |
| `generate-random-data` Random Data | structural | yes |  | 1 |
| `generate-sequence` Generate Sequence | structural | yes | yes | 1 |
| `hash-column` Hash Column | structural | yes | yes | 1 |
| `melt` Unpivoting / Melting | structural | yes | yes | 1 |
| `merge-columns` Merge Columns | structural | yes | yes | 1 |
| `parse-structured` Parse JSON / XML | structural |  |  | 3 |
| `parse-values` Parse Values | structural |  |  | 3 |
| `pivot` Pivoting / Transposing | structural | yes | yes | 1 |
| `promote-header` Row-to-Names Header Promotion | structural |  | yes | 2 |
| `rename-column` Rename Column | structural | yes | yes | 1 |
| `reorder-columns` Reorder Columns | structural | yes | yes | 1 |
| `sanitize-column-names` Column Name Sanitization | structural | yes | yes | 1 |
| `schema-discovery` Automated Schema Discovery | structural |  | yes | 2 |
| `split-column` Split Column | structural | yes | yes | 1 |
| `transpose` Transpose | structural | yes | yes | 1 |
| `use-recipe` Run a Saved Recipe | structural | yes |  | 1 |
| `detect-language` Detect Language | text | yes |  | 1 |
| `extract-keywords` Extract Keywords | text | yes |  | 1 |
| `normalize-case` Text Case Normalization | text | yes | yes | 1 |
| `regex-extract` Regex Parsing and Extraction | text | yes | yes | 1 |
| `remove-stopwords` Stopword Removal | text | yes | yes | 1 |
| `score-sentiment` Score Sentiment | text | yes |  | 1 |
| `sentence-embed` Sentence Embedding (HF Transformers) | text |  | yes | 2 |
| `stem` Stemming / Lemmatization | text | yes | yes | 1 |
| `tag-text` Tag Text | text | yes |  | 1 |
| `text-similarity` Text Similarity | text |  |  | 3 |
| `text-tokens` Text Tokens | text | yes |  | 1 |
| `tfidf-vectorize` TF-IDF Vectorization | text |  | yes | 2 |
| `tokenize` Text Tokenization | text | yes | yes | 1 |
| `topic-model` Topic Model (LDA) | text |  |  | 3 |
| `trim-whitespace` Whitespace Trimming | text | yes | yes | 1 |
| `autocorrelation` Autocorrelation (ACF and PACF) | timeseries |  |  | 3 |
| `decompose-series` Decompose (trend, season, remainder) | timeseries |  |  | 3 |
| `detect-changepoints` Detect Change Points | timeseries |  |  | 3 |
| `difference-series` Difference | timeseries | yes |  | 1 |
| `event-paths` Event Paths (Sankey data) | timeseries |  |  | 3 |
| `lag-lead` Lag / Lead Temporal Offsets | timeseries | yes | yes | 1 |
| `resample-series` Resample (to a period) | timeseries |  |  | 3 |
| `rolling-window` Rolling Window Aggregations | timeseries | yes | yes | 1 |
| `assert-not-null` Assert Not Null | validation | yes | yes | 1 |
| `assert-range` Assert Value Range | validation | yes | yes | 1 |
| `assert-unique` Assert Unique Values | validation | yes | yes | 1 |
| `drift-detection` Feature Drift Detection | validation |  | yes | 2 |

## Why the other 83 steps do not fold (10 December 2026, corrected 11 and 12 December)

Every step that is still tier 2 (pandas only) or tier 3 (JavaScript only) in the table above, in one group each. The reason is what the group needs, read from what the steps
do: the folds written were each held to the step's table on a real DuckDB, the ones below were not tried (except the five read through again, named at the end), so a group's reason is the expected one, not a fold that failed. An earlier version of this list had 102 steps and said none could be folded; that was wrong for three of them, which were then tried and folded (below).

- **Pictures (13).** `image-*` steps work on pixel arrays with kernels and connected components; SQL has no arrays of that shape and the digits would differ. `image-augment`, `image-blur`, `image-color-mask`, `image-contrast`, `image-edges`, `image-measure`, `image-morphology`, `image-normalize`, `image-quality-check`, `image-resize`, `image-shapes`, `image-texture`, `image-threshold`.
- **Signals and audio (14).** recursive filters, FFTs, window functions and peak search over a whole series; the last digits of an FFT differ between implementations, so a fold could not be held to the step's table. `signal-calibrate`, `signal-despike`, `signal-detrend`, `signal-envelope`, `signal-filter`, `signal-notch`, `signal-peaks`, `signal-resample`, `signal-smooth`, `signal-spectrogram`, `signal-spectrum`, `signal-window-features`, `mel-spectrogram`, `resample-waveform`.
- **Statistics with a distribution, a solver or a resample (13).** the t, F and chi-squared tails, iterative fits, solvers, a seeded resample drawn by the step's own generator over the whole table, and decompositions that carry state from row to row. `statistical-test`, `regression-analysis`, `fit-distribution`, `bootstrap-interval`, `goal-seek`, `linear-solver`, `what-if-table`, `describe-statistics`, `drift-detection`, `autocorrelation`, `decompose-series`, `detect-changepoints`, `forecast-series`.
- **Series and windows of time (4).** periods that have no rows are added, and the calendar is the step's own, or a series is carried on from the first cells. `event-windows`, `resample-series`, `fill-series`, `event-paths`. (`interpolate-numeric` is no longer in this group: it folds, see the end.)
- **Models, clusters and neighbours (17).** nearest neighbours, a forest, a rule learner, a projection or an iterated fit: not a query. The random resamplers (Random under- and over-sampling) fold because their draw depends on the rows' places and the seed alone; these do not. `cluster-features`, `cluster-quality`, `cluster-rows`, `detect-anomalies`, `project-rows`, `select-features`, `learn-rules`, `association-rules`, `impute-model`, `label-noise-diagnostics`, `data-valuation`, `relational-features`, `pca`, `smote`, `smote-enn`, `smote-tomek`, `near-miss`.
- **Graphs (2).** a table of ties turned into centralities or routes: iterative over the whole graph. `graph-analysis`, `shortest-paths`.
- **Text that answers for a row from all the rows, or from a model (4).** TF-IDF and a topic model learn from the whole column, text similarity compares each text with the others, and a sentence embedding runs a model in a worker. `tfidf-vectorize`, `text-similarity`, `topic-model`, `sentence-embed`. (The other eight text steps of this group, `tokenize`, `text-tokens`, `stem`, `extract-keywords`, `score-sentiment`, `detect-language`, `tag-text` and `regex-extract`, fold since 12 December, D-56: see below. The earlier reason for `regex-extract`, that a JavaScript pattern and an RE2 pattern read some patterns differently, no longer holds: the pattern is run by JavaScript, not by DuckDB.)
- **Matching that is not exact (3).** an edit distance between the values of a whole column, or a score and a rule for each field of the merged record. `fuzzy-cluster`, `merge-duplicates`, `record-linkage`. (`phonetic-fingerprint` in its add-column mode and `dictionary-replace` against a typed list or a column fold since 12 December, D-56.)
- **Tables made from two or more tables, or from a layout (11).** the rows or columns of the result depend on what the data holds in a way a fixed query cannot say: Promote header works every column's type out again from the rows below; a lookup service (`geocode-places`); a change or a merge with its own rules; the comparison and consolidation steps need the fold plumbing for more than a join or a union, and have their own rules for what is equal. `compare-tables`, `consolidate`, `blend-data`, `scd-merge`, `geocode-places`, `promote-header`, `flatten-hierarchy`, `build-structured`, `parse-structured`, `parse-values`, `schema-discovery`. (`pivot` and `as-of-join` are no longer here: they fold, in the forms named at the end.)
- **Steps that run other code or other steps (2).** `custom-code` is the person's own code; `apply-per-group` runs a whole recipe once for each group, and a query cannot run the recipe's steps per group in general. `custom-code`, `apply-per-group`. (`use-recipe` is no longer here: it folds when every step of the recipe folds, D-57, below.)
- **Single steps (0).** This group held `date-difference`, `url-parse`, `add-row-origin`, `ip-convert` and `advanced-filter`; all five fold now (D-54, D-55), in the forms named at the end.

**Since 11 December 2026 (D-52):** these steps no longer stop over a table the data engine holds: when the table has at most 200,000 rows the runner reads it whole (`SELECT *`), runs the step in the page and says so in the log; above 200,000 it stops with the step's name and the row count. The steps were not folded. Three were read through again for a fold (the sources of `as-of-join`, `fill-series` and `compare-tables`) and left as they are: the as-of join parses its keys with JavaScript's `Date` and keeps the right table as a snapshot, the series fill follows a spreadsheet's rules for what continues a run, and the table comparison has its own rules for keys and equality; a SQL version of any of them would need each rule proven equal to the page's on cases that exercise it (as the 90 folds were), which was not done then. (`as-of-join` was done on 12 December, D-55: see the end.)

**Folded on 11 December 2026 (D-54), three of the 102.** The earlier list said the step's results could not be held equal; that had not been tried. Each was then written as a fold, held to the step's table on a real DuckDB (`__tests__/live/interpolateFold.live.test.ts`, `ipConvertFold.live.test.ts`, `advancedFilterFold.live.test.ts` in the web repo, with cases that break each rule, checked by changing the SQL and seeing the tests fail), and added to the desktop's `scripts/parity/prep-sql-cases.mjs` (10 cases; JavaScript = DuckDB-WASM = native DuckDB, and the generated Python in a real pandas). Each folds only in the forms it can prove, and otherwise the step stays in memory as before:

- **`interpolate-numeric`** (`foldSeries.ts`): linear (the two nearest known cells by row position) and quadratic (the three nearest), edges carried on or left empty, a tie going to the earlier row, as the step does; the SQL numbers the rows once (`AS MATERIALIZED`), counts the known cells on each side and picks the nearest by a count of the cells strictly nearer. Float columns; a whole-number or fixed-point column only when it has no gap (nothing to fill). A column called `_rn` or `_c1`, `_w1`, `_t1` and the like keeps the step in memory. One million rows of three columns on DuckDB-WASM: 1.5 s linear, 2.1 s quadratic (200,000 rows: 0.34 s and 0.46 s). Found on the way: the step's generated pandas code (`interpolate(limit_direction="both")`, a spline for "quadratic") did not give the step's numbers (the edge cells, the curve); it now follows the step, to the last digit (`prepflowPandasParity.live.test.ts`).
- **`ip-convert`** (`foldSpecial.ts`): to a whole number from text whose cells with three dots are four plain digit groups (at most 15 digits, spaces round them); a cell JavaScript's `Number()` or `parseInt()` could read another way ("0x10.1.1.1", "1e1.0.0.1", 16 digits) keeps the step in memory. To text from a whole-number column (up to 2^53 - 1) or from text of plain digits. Another direction than the two, a missing column, or a new column's name already used: in memory.
- **`advanced-filter`** (`foldFilter.ts`, with `parseCriterion` taken out of `lib/dataHub/series/criteria.ts`): groups of conditions on a number column (`sales > 100`), a text column's equality with a word (trimmed, ignoring case) or a wildcard (`*`, `?`), or `=` / `<>` alone, with "unique only" and the kept columns. NaN in a column used, a text cell with a character outside printable ASCII in a column used (case folding and `trim` differ from JavaScript's there), or unique-only over a column that holds one: in memory.

**Folded on 12 December 2026 (D-55), five more.** `date-difference` and `as-of-join`, which the paragraph above had left, were tried after all, with the rules of the step read from its source and proven on cases. Held to the step's table, its note and (where it learns something) its state on a real DuckDB (`addRowOriginFold`, `urlParseFold`, `asOfJoinFold`, `dateDifferenceFold`, `pivotFold` in `__tests__/live`, 19 tests; each fold's SQL was changed on purpose, one rule at a time, and a test failed each time), added to `scripts/parity/prep-sql-cases.mjs` (18 cases: 175 over 95 steps in all), and the same restraint as before: each folds only in the forms it can prove, and otherwise the step stays in memory.

- **`add-row-origin`** (`foldWrangle.ts`): the source name as text and the line as `firstLine` + the row's place (2 if not given; a whole number up to 1e12). A column called `_rn`, both names empty or equal, or a first line that is not a whole number: in memory.
- **`url-parse`** (`foldSpecial.ts`): only when every non-empty cell is an address written plainly: `http` or `https`, a host of letters, digits and hyphens whose last label starts with a letter (so it is no IPv4 address, and has no `xn--`), no user and password, a port up to 65535, no `.` or `..` segment, no `%`, space or non-ASCII character, no `+` in a query (where `searchParams` decodes it). The parts are `hostname`, `pathname`, `protocol`, `port`, `search`, `hash`, `origin` and `param:key` (a key of letters, digits, `.`, `_`, `~`, `-`). Any other cell, an empty text, a repeated or unknown part, or a new column's name already used: in memory (which counts the parse errors the fold has none of). Also run against `new URL` on 3,000 random addresses.
- **`as-of-join`** (`foldSpecial.ts`): the right table (at most 50,000 rows, as the step's own `fit` snapshots it) goes into the query as values and is joined by `ASOF LEFT JOIN`: the last right row not after the left time, rows at one time going to the later one, an optional tolerance, and the state the step learns. The left column must be text of a date, or a date with a time and `Z` (up to 3 decimals, from year 1000) that exists on the calendar (`new Date` takes many other layouts and rolls 30 February over to March); the right times must not be NaN or infinite, the right columns must not clash with the left's nor mix types. An empty right column list gives nothing to add. Otherwise: in memory.
- **`date-difference`** (`foldDates.ts`, new): two text columns whose cells are empty or `YYYY-MM-DD` with an optional `hh:mm[:ss]` (a `T` for the space) and real calendar days from year 1000; day, week, hour, minute, and complete or calendar month, quarter and year. A step that counts to today, a unit the step does not know, or a column the engine holds as a date (the page reads it as milliseconds, which the step does not read) stays in memory.
- **`pivot`** (`foldReshape.ts`, new): the plain form: one row label, one header column, one value column (text or whole numbers for the labels and headers), sum, average, smallest, largest, count or first (the number ones need a number column), a fill for empty places, the headers as the step's own `fit` sorts them (as text, by JavaScript's order). Totals, more row labels or value columns, a layout other than flat, a column for empty headers, more than 200 headers, or a value column with NaN or an infinity: in memory.

**Folded on 12 December 2026 (D-56), ten text steps, by value.** The steps below give each cell its answer from that cell alone, so they were not written again in SQL: the fold asks the engine for the column's distinct texts (the first to appear first, each with how many rows have it; at most 20,000), runs the step's OWN `fit` and `transform` on a one-column table of those texts, writes the answers into the query as a table of values (`LEFT JOIN (VALUES …) … ON column = text`, rows kept in their own order), and works out again from the answers and the counts only the note the step writes. The cells are thus the step's own, to the last digit, and the rows never leave the engine. `foldByValue.ts` in the web repo; 10 tests on a real DuckDB (`byValueFold.live.test.ts`, 10 tests, among them a random differential), and each rule of each fold was broken on purpose and a test failed (not shown by any test: the guards that the step's own refusal makes redundant, which no input can reach, and the thousands separator of the tag-text note, which the tests' small counts cannot show). A column that is not text, a column the table lacks, more than 20,000 distinct texts, a table with a column called `_rn` or starting `__`, and anything the step itself would refuse or fail on keep the step in memory.

- **`stem`**, **`score-sentiment`**, **`detect-language`**, **`text-tokens`**, **`tokenize`** (all three schemes; the whitespace vocabulary is counted from the distinct texts and their row counts, most common first, a tie to the word that came first, as the step counts it), and **`regex-extract`** (the pattern is run by JavaScript, so it reads as the page reads it; the note is worked out again from the pattern over the distinct texts, because a group that took no part in a match is empty in the answer). A new column whose name another column has is replaced as `put` replaces it; a clash `tokenize` could not write stays in memory.
- **`phonetic-fingerprint`**, only the add-column mode (the cluster mode picks the most frequent spelling of a code over all the rows, and stays in memory), for the text columns named or all of them; a table with a column of a type the page would read as text but the fold does not know (a UUID, a time, a list) keeps it in memory.
- **`dictionary-replace`**, values or words, a typed list or the values of a column (trimmed as JavaScript trims, those seen at least `minCount` times, counted by DuckDB over the rows, at most 50,000 different), with its report column; the correction of each distinct value is the step's own `correctText` (taken out of the transform), and only the values it changes are written into the query. An empty list gives the table as it was; a report column named like a column of the table, a list column that is not text, or a table that names a column of a type the fold does not know keeps it in memory.
- **`extract-keywords`**, RAKE with the keywords added as a column (the other methods and the list for the whole set count over every row), and **`tag-text`**, the layout with a column of tagged text and a count (entities, parts of speech, a dictionary; the layout with a row for each thing found numbers the rows of the table and stays in memory).

Held to the desktop's cases: 21 added to `scripts/parity/prep-sql-cases.mjs` (a table of sentences, `texts`; 20 fold, so 195 cases over 105 steps in all, JavaScript = DuckDB-WASM = native DuckDB, and the Rust test `prep_steps_fold_to_the_same_rows_natively` passes over all 195; the twenty-first, the cluster mode of phonetic fingerprinting, says `inMemory`: it stays in memory with those settings but is still run through pandas).

**Found on the way, in PrepFlow's Python runtime:** the Python of Stemming (null cells turned into empty text, no simple algorithm, no JSON list), Text Tokenization (a plain word list, none of the three schemes) and Phonetic fingerprinting (another Soundex, another column name, no cluster mode) did not give the step's table. They now follow the step rule for rule (the white space of JavaScript, the djb2 hash on UTF-16 units with 32-bit arithmetic, the vocabulary by count and first place, the step's own Soundex with the H and W rule); `prep-pandas.py` reports 0 of 183 differ (15 of 16 changes made to the Python on purpose were caught; the sixteenth, the order of the 32-bit shift in the hash, gives the same number by arithmetic). The Python Porter stemmer is NLTK's, held to the step's only on the fixture's words. The runner used to skip without a word any step whose Python stopped with an error; it now counts those four steps' errors as differences and lists the others, and that showed that PrepFlow's Python of IP address conversion stopped on a padded address (` 8.8.8.8 `) and on a whole number read as `167772161.0`, and the cast to whole number on a column with an empty cell (both fixed on 12 December, D-57, below).

**Folded on 12 December 2026 (D-57): `use-recipe`, and the Python of IP address conversion and Data type casting.** **Run a saved recipe** folds when every step of the recipe folds (`foldRecipe.ts`, web, new; registered in `compileTypedSql.ts`, so Transform's pipelines, PrepFlow's graph over an engine table and the data pipelines all take it): the recipe's steps, with the values given to its parameters put in (`stepsOfRecipe`), are folded one after the other, each onto the query of the one before, and the step's one line (`Ran “name”: 3 steps`, with the quirks of the step's own wording: "step" is singular only when the recipe has one step in all, the steps switched off are not counted, ", the newest saved copy" for a recipe that follows the latest) is written as the step writes it. Before each inner step it asks what `runSteps` asks: no second table, nothing that runs in the background (Hash Column does), no setting left empty (`validateParams`: Keep rows with no count folds on its own, so it is the recipe's look that stops it), no column the table lacks at that point (`validateStepAgainstSchema`, on the columns the engine says the query has), no formula that cannot be read; and after each fold the engine must be able to bind the query (a fold that names a column the table lacks stops the recipe folding), a check that did not hold keeps the step in memory (it stops the recipe in memory, with its words), and a recipe of more than 60 steps stays in memory. A recipe inside a recipe folds. Held to the step's table and line on a real DuckDB (`recipeFold.live.test.ts`, 8 tests: four steps in order, the order that matters, steps switched off, one step and none, the two `follow` wordings, parameters given as text and as numbers in a formula, a recipe in a recipe, 60 and 61 steps, no rows and 3,000 rows, and what must stay in memory: a step that does not fold, a recipe run for each group, custom code, a column the table lacks, a column the recipe makes only after the step, an empty setting, a check that fails, Hash Column, a parameter nobody declared or with no value, no recipe picked); each guard was removed in turn and a test failed (the exceptions: the second-table guard, the guard for a step that is only `workerRequired`, and the formula check are unreachable behind the inner step's own refusal, because no step that folds has those flags or accepts a formula the step's check rejects; and `fitAsync` and `mainThreadOnly`, which Hash Column carries together, so removing both fails a test and either alone does not; they stay as guards). A number given whole to a filter's value reaches the filter as a number, which the filter's fold does not take, so that recipe stays in memory (a text value, and a number inside a formula, fold). **Known limit:** the column types the check reads come from the engine's names for them, the way the page reads a table the engine holds; a step in memory works out its own types, so a column of one type there and another here could in principle let a step through that the step in memory would stop at (the folds give the same cells either way). 3 desktop parity cases (a recipe of three steps, a recipe with a parameter and a step switched off that follows the latest copy, a recipe in a recipe): 201 cases over 106 steps, JavaScript = DuckDB-WASM = native DuckDB; PrepFlow's Python says "run this step in the Browser runtime" for the step. **Found on the way, fixed:** PrepFlow's Python of **IP address conversion** ignored the direction (always to a whole number), wrote its new column under `outputColumn` where the step says `newColumnName`, stopped on a padded address and on `167772161.0`, and turned an address the step cannot read into a Python error where the step makes it empty; it now follows the step (both directions, the same column or a new one, empty cells empty, the failures counted, an unreadable address or number empty) for addresses written plainly and says "run this step in the Browser runtime" for the groups JavaScript's `Number()` could read another way (empty, a sign, an exponent, `0x` digits), text outside ASCII, a whole number of more than 15 digits and a new column named like an old one; the Python of **Data type casting** cut non-integral numbers with an error, did not strip commas or read an empty text as empty, read `yes`, `no`, `on` and `off` another way and wrote the other types (time, duration, currency, percentage, binary, with the zone) as text; it now follows the step for numbers, whole numbers (cut at the point), true/false (the step's words and `1.0`/`0.0`) and text, with a failed cast empty and `error` stopping the run, and says "run this step in the Browser runtime" for the other types, `keep_original`, rules, a whole number past 64 bits or infinite, and text outside ASCII (dates keep their old reading and are not held to the step). Both are held in a real Python: `prepflowPandasParity.live.test.ts` (2 tests, exact equality of columns and cells, including 12-cell and 14-cell tables of the awkward forms and the refusals) and the desktop runner (`prep-pandas.py`: 191 cases, 0 differ; the two steps are now in its strict set, so a stop on a case is a difference); 31 changes made to the Python on purpose: 23 are caught (22 by the runner, one of them only after a case for a number cast to true/false was added; one, the direction left out, only by the web test, because the runner fills the step's default direction); the other 8 give the same table: the wrap to 32 bits is masked anyway, a space round a whole address is stripped again group by group, the failure counts only appear in the note, the type of a column of numbers the runner compares as text, and one that cannot be reached (an empty cell never arrives as NaN).

**Found on the way (D-55):** PrepFlow's generated Python of Pivot (pandas `pivot_table`: columns not named `<header column>_<header>`, a header with no value dropped) and of URL parsing (`urlparse`: three fixed columns, the `extract` setting ignored) did not give the step's table; both now follow the step for the plain forms and say "run this step in the Browser runtime" for what they do not write (`prepflowPandasParity.live.test.ts`, two tests; `prep-pandas.py` 0 of 162 differ).

Not folded after trying to read them (11 December): `fill-series` and `describe-statistics` (a t quantile and about twelve spreadsheet-style statistics). Read through on 12 December and left: `autocorrelation` (the partial-autocorrelation recursion), `resample-series` (group keys, fills and aggregations in the step's own order), `compare-tables` and `consolidate` (more than a join or a union, and the step's own rules for what is equal), `signal-*` (sessions and gap bridging), `drift-detection` (a fit-fold). The other 83 keep the reasons above, and on 12 December `parse-values` (the parser guesses the type of a column from every value), `schema-discovery` and `promote-header` (both infer a type with `Date.parse`, which SQL cannot be held to) and the steps that read a whole column (`fuzzy-cluster`, `text-similarity`, `topic-model`) were read and left.
