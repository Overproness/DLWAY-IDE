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
| Fold to SQL today (tier 1) | 54 |
| pandas only (tier 2) | 57 |
| JavaScript only (tier 3) | 81 |

By category:

| Category | Steps | Tier 1 (SQL) | Tier 2 (pandas only) | Tier 3 (JavaScript only) |
|---|---|---|---|---|
| aggregate | 18 | 2 | 5 | 11 |
| audio | 2 | 0 | 2 | 0 |
| cleaning | 24 | 14 | 7 | 3 |
| code | 1 | 0 | 1 | 0 |
| combine | 7 | 0 | 2 | 5 |
| datetime | 3 | 0 | 3 | 0 |
| derive | 10 | 8 | 1 | 1 |
| encoding | 7 | 4 | 3 | 0 |
| featureEngineering | 13 | 0 | 3 | 10 |
| imaging | 13 | 0 | 0 | 13 |
| imbalance | 6 | 0 | 6 | 0 |
| mlprep | 3 | 1 | 2 | 0 |
| row | 8 | 5 | 0 | 3 |
| scaling | 3 | 2 | 1 | 0 |
| signal | 13 | 0 | 0 | 13 |
| specialized | 2 | 0 | 2 | 0 |
| structural | 32 | 13 | 9 | 10 |
| text | 15 | 2 | 6 | 7 |
| timeseries | 8 | 3 | 0 | 5 |
| validation | 4 | 0 | 4 | 0 |

Every step:

| Step | Category | SQL today | pandas today | Tier |
|---|---|---|---|---|
| `adjust-p-values` Correct P-values | aggregate |  |  | 3 |
| `aggregate-group-by` Aggregate / Group By | aggregate | yes | yes | 1 |
| `bootstrap-interval` Bootstrap Interval | aggregate |  |  | 3 |
| `correlation-matrix` Correlation Matrix | aggregate |  | yes | 2 |
| `count-rows` Count rows | aggregate | yes | yes | 1 |
| `describe-statistics` Descriptive Statistics | aggregate |  | yes | 2 |
| `event-windows` Time Windows | aggregate |  |  | 3 |
| `fit-distribution` Fit Distribution | aggregate |  |  | 3 |
| `forecast-series` Forecast | aggregate |  |  | 3 |
| `goal-seek` Goal Seek | aggregate |  |  | 3 |
| `kaplan-meier` Survival Curve | aggregate |  | yes | 2 |
| `linear-solver` Linear Solver | aggregate |  |  | 3 |
| `lorenz-curve` Lorenz Curve | aggregate |  | yes | 2 |
| `regression-analysis` Regression | aggregate |  |  | 3 |
| `sample-size-calculator` Sample Size and Power | aggregate |  |  | 3 |
| `sessionize` Sessionize | aggregate |  | yes | 2 |
| `statistical-test` Statistical Test | aggregate |  |  | 3 |
| `what-if-table` What-If Table | aggregate |  |  | 3 |
| `mel-spectrogram` Mel Spectrogram Extraction | audio |  | yes | 2 |
| `resample-waveform` Audio Waveform Resampling | audio |  | yes | 2 |
| `bin` Bin numbers into groups | cleaning | yes | yes | 1 |
| `deduplicate-rows` Record Deduplication | cleaning | yes | yes | 1 |
| `dictionary-replace` Spell-check against a list | cleaning |  |  | 3 |
| `drop-constant-columns` Constant Column Removal | cleaning | yes | yes | 1 |
| `drop-missing-rows` Row-Wise Missing Value Removal | cleaning | yes | yes | 1 |
| `fill-forward-backward` Forward and Backward Fill | cleaning | yes | yes | 1 |
| `find-replace` Find and replace | cleaning | yes | yes | 1 |
| `fuzzy-cluster` Fuzzy String Clustering | cleaning |  | yes | 2 |
| `impute-constant` Missing Value Imputation (Constant) | cleaning | yes | yes | 1 |
| `impute-model` Fill empty cells from the other columns | cleaning |  |  | 3 |
| `impute-statistic` Missing Value Imputation (Statistic) | cleaning | yes | yes | 1 |
| `interpolate-numeric` Interpolation (Linear / Quadratic) | cleaning |  | yes | 2 |
| `label-noise-diagnostics` Label Noise Diagnostics | cleaning |  | yes | 2 |
| `merge-duplicates` Merge duplicates into one record | cleaning |  |  | 3 |
| `normalize-delimited-tokens` Normalize Values Within a Delimited Cell | cleaning |  | yes | 2 |
| `outlier-flag` Outlier Detection | cleaning |  | yes | 2 |
| `outlier-treatment` Outlier Treatment | cleaning |  | yes | 2 |
| `percentile-flag` Percentile Classification Flag | cleaning | yes | yes | 1 |
| `phonetic-fingerprint` String Phonetic Fingerprinting | cleaning |  | yes | 2 |
| `remove-errors` Remove errors | cleaning | yes | yes | 1 |
| `replace-errors` Replace errors | cleaning | yes | yes | 1 |
| `round-numbers` Round numbers | cleaning | yes | yes | 1 |
| `standardize-values` Standardize Values | cleaning | yes | yes | 1 |
| `winsorize` Outlier Clipping / Winsorization | cleaning | yes | yes | 1 |
| `custom-code` Custom Code | code |  | yes | 2 |
| `compare-tables` Compare two tables | combine |  |  | 3 |
| `consolidate` Consolidate tables | combine |  |  | 3 |
| `geocode-places` Geocode from a table of places | combine |  |  | 3 |
| `join` Join | combine |  | yes | 2 |
| `record-linkage` Link records (probabilistic) | combine |  |  | 3 |
| `scd-merge` Update a slowly changing dimension | combine |  |  | 3 |
| `union` Union / Append | combine |  | yes | 2 |
| `date-difference` Time between dates | datetime |  | yes | 2 |
| `extract-date-parts` Date/Time Component Extraction | datetime |  | yes | 2 |
| `fill-datetime` Datetime Forward/Backward Fill | datetime |  | yes | 2 |
| `column-math` Arithmetic on a column | derive | yes | yes | 1 |
| `conditional-column` Conditional column | derive | yes | yes | 1 |
| `derive-column` Derive Column (Formula) | derive | yes | yes | 1 |
| `derive-columns` Custom columns (several formulas) | derive |  | yes | 2 |
| `duplicate-column` Duplicate column | derive | yes | yes | 1 |
| `fill-series` Fill series | derive |  |  | 3 |
| `index-column` Index column | derive | yes | yes | 1 |
| `percent-of-total` Percent of total | derive | yes | yes | 1 |
| `rank-column` Rank | derive | yes | yes | 1 |
| `running-total` Running total | derive | yes | yes | 1 |
| `frequency-encode` Frequency / Count Encoding | encoding | yes | yes | 1 |
| `hashing-encode` Hashing Encoding | encoding |  | yes | 2 |
| `one-hot-encode` One-Hot Encoding | encoding | yes | yes | 1 |
| `ordinal-encode` Ordinal / Label Encoding | encoding | yes | yes | 1 |
| `rare-label-grouping` Rare Label Grouping | encoding | yes | yes | 1 |
| `target-encode` Target / Mean Encoding | encoding |  | yes | 2 |
| `woe-encode` Weight of Evidence (WoE) Encoding | encoding |  | yes | 2 |
| `association-rules` Association Rules (Market Basket) | featureEngineering |  |  | 3 |
| `cluster-features` Cluster Distance Features (K-Means) | featureEngineering |  | yes | 2 |
| `cluster-quality` Cluster Quality (choose k) | featureEngineering |  |  | 3 |
| `cluster-rows` Cluster Rows | featureEngineering |  |  | 3 |
| `detect-anomalies` Detect Anomalies | featureEngineering |  |  | 3 |
| `geo-calculate` Geo Calculate | featureEngineering |  |  | 3 |
| `graph-analysis` Graph Analysis | featureEngineering |  |  | 3 |
| `learn-rules` Learn Rules | featureEngineering |  |  | 3 |
| `polynomial-features` Polynomial and Interaction Features | featureEngineering |  | yes | 2 |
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
| `random-oversample` Random Over-Sampling | imbalance |  | yes | 2 |
| `random-undersample` Random Under-Sampling | imbalance |  | yes | 2 |
| `smote` SMOTE Oversampling | imbalance |  | yes | 2 |
| `smote-enn` SMOTE-ENN Hybrid | imbalance |  | yes | 2 |
| `smote-tomek` SMOTE-Tomek Hybrid | imbalance |  | yes | 2 |
| `data-valuation` Data Valuation (KNN Shapley) | mlprep |  | yes | 2 |
| `row-split` Split rows into train, validation and test | mlprep | yes |  | 1 |
| `split-dataset` Dataset Split (Train / Val / Test) | mlprep |  | yes | 2 |
| `add-row-origin` Add the source file and line of each row | row |  |  | 3 |
| `advanced-filter` Advanced filter | row |  |  | 3 |
| `filter-rows` Filter Rows | row | yes | yes | 1 |
| `keep-duplicates` Keep duplicates only | row | yes | yes | 1 |
| `keep-rows` Keep or remove rows by position | row | yes | yes | 1 |
| `reverse-rows` Reverse rows | row | yes | yes | 1 |
| `sample-rows` Sample rows | row |  |  | 3 |
| `sort-rows` Sort Rows | row | yes | yes | 1 |
| `min-max-scaling` Min-Max Scaling | scaling | yes | yes | 1 |
| `pca` PCA / SVD Dimensionality Reduction | scaling |  | yes | 2 |
| `z-score-standardization` Z-Score Standardization | scaling | yes | yes | 1 |
| `signal-calibrate` Calibrate to units | signal |  |  | 3 |
| `signal-despike` Remove spikes (Hampel) | signal |  |  | 3 |
| `signal-detrend` Remove drift (detrend) | signal |  |  | 3 |
| `signal-envelope` Envelope | signal |  |  | 3 |
| `signal-filter` Filter (Butterworth) | signal |  |  | 3 |
| `signal-magnitude` Vector magnitude | signal |  |  | 3 |
| `signal-notch` Remove mains hum (notch) | signal |  |  | 3 |
| `signal-peaks` Find peaks | signal |  |  | 3 |
| `signal-resample` Resample to a fixed rate | signal |  |  | 3 |
| `signal-smooth` Smooth | signal |  |  | 3 |
| `signal-spectrogram` Spectrogram | signal |  |  | 3 |
| `signal-spectrum` Spectrum (FFT) | signal |  |  | 3 |
| `signal-window-features` Window features (for learning) | signal |  |  | 3 |
| `ip-convert` IP Address Conversion | specialized |  | yes | 2 |
| `url-parse` URL Parameter Parsing | specialized |  | yes | 2 |
| `add-rows` Added Rows | structural |  |  | 3 |
| `apply-per-group` Apply Steps to Each Group | structural |  |  | 3 |
| `as-of-join` As-Of Temporal Join | structural |  | yes | 2 |
| `blend-data` Blend Data | structural |  |  | 3 |
| `build-structured` Build JSON / XML from columns | structural |  |  | 3 |
| `cast-type` Data Type Casting | structural | yes | yes | 1 |
| `column-select` Keep / Remove Columns | structural | yes | yes | 1 |
| `create-table` Blank Table | structural |  |  | 3 |
| `demote-header` Headers as first row | structural |  | yes | 2 |
| `drop-empty-records` Entirely Empty Record Pruning | structural | yes | yes | 1 |
| `edit-cells` Edited Cells | structural | yes | yes | 1 |
| `expand-rows` Expand Rows | structural |  | yes | 2 |
| `explode-to-rows` Explode Delimited Column to Rows | structural | yes | yes | 1 |
| `flatten-hierarchy` Flatten Hierarchy | structural |  | yes | 2 |
| `format-column` Format Column | structural | yes | yes | 1 |
| `generate-date-table` Generate Date Table | structural |  |  | 3 |
| `generate-random-data` Random Data | structural |  |  | 3 |
| `generate-sequence` Generate Sequence | structural |  | yes | 2 |
| `hash-column` Hash Column | structural | yes | yes | 1 |
| `melt` Unpivoting / Melting | structural | yes | yes | 1 |
| `merge-columns` Merge Columns | structural | yes | yes | 1 |
| `parse-structured` Parse JSON / XML | structural |  |  | 3 |
| `parse-values` Parse Values | structural |  |  | 3 |
| `pivot` Pivoting / Transposing | structural |  | yes | 2 |
| `promote-header` Row-to-Names Header Promotion | structural |  | yes | 2 |
| `rename-column` Rename Column | structural | yes | yes | 1 |
| `reorder-columns` Reorder Columns | structural | yes | yes | 1 |
| `sanitize-column-names` Column Name Sanitization | structural | yes | yes | 1 |
| `schema-discovery` Automated Schema Discovery | structural |  | yes | 2 |
| `split-column` Split Column | structural | yes | yes | 1 |
| `transpose` Transpose | structural |  | yes | 2 |
| `use-recipe` Run a Saved Recipe | structural |  |  | 3 |
| `detect-language` Detect Language | text |  |  | 3 |
| `extract-keywords` Extract Keywords | text |  |  | 3 |
| `normalize-case` Text Case Normalization | text | yes | yes | 1 |
| `regex-extract` Regex Parsing and Extraction | text |  | yes | 2 |
| `remove-stopwords` Stopword Removal | text |  | yes | 2 |
| `score-sentiment` Score Sentiment | text |  |  | 3 |
| `sentence-embed` Sentence Embedding (HF Transformers) | text |  | yes | 2 |
| `stem` Stemming / Lemmatization | text |  | yes | 2 |
| `tag-text` Tag Text | text |  |  | 3 |
| `text-similarity` Text Similarity | text |  |  | 3 |
| `text-tokens` Text Tokens | text |  |  | 3 |
| `tfidf-vectorize` TF-IDF Vectorization | text |  | yes | 2 |
| `tokenize` Text Tokenization | text |  | yes | 2 |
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
| `assert-not-null` Assert Not Null | validation |  | yes | 2 |
| `assert-range` Assert Value Range | validation |  | yes | 2 |
| `assert-unique` Assert Unique Values | validation |  | yes | 2 |
| `drift-detection` Feature Drift Detection | validation |  | yes | 2 |
