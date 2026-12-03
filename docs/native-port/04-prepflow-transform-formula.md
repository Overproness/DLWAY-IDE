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
