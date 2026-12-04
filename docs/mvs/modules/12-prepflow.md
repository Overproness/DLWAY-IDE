# 12 — PrepFlow (visual data preparation and EDA)

> **Audit, 4 December 2026.** One step was run and saved as a version in the app; the rest of the table was not run. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/PrepFlowPanel/index.tsx` + `PrepFlowPanel/` (59 files, ~10,500 lines); transforms in `lib/ml/preprocessing/` (~31,000 lines, 90+ transforms); SQL compilation and recipes in `lib/dataHub/transform/` |
| Runtime closure | 473 files, ~82,100 lines (the most self-contained big module) |
| Desktop approach | **Vendored as is.** Needs only the file seam and DuckDB-WASM; custom Python steps go to the local kernel |
| Estimate | **3 d** |

## 1. What the web module does

A node graph (Source → Steps → Output) over a dataset, with a large transform library: cleaning, type casting, encoding, scaling, imbalance handling, feature engineering, reshaping, date/time and time series, text, images, audio, joins, validation and drift checks. Automated EDA (missing values, distributions, correlations, class balance). Pipelines compile to SQL and run in DuckDB where possible (`compileSql.ts`, `compileTypedSql.ts`, `compileMultiInputSql.ts`), falling back to a step runner in a worker (`hooks/use-preprocessing-worker.tsx`, `lib/ml/preprocessing/worker-entry.ts`). Results save as a new dataset version; **recipes** keep content-hashed lineage and can be re-applied to other datasets (`recipeStore.ts`). Code generation exists under `lib/dataHub/transform/codegen/`.

## 2. MVS scope

**Must work**

1. Open PrepFlow on the active dataset; the canvas, parameter forms, column header menus and type badges.
2. These steps at least, previewed and run: drop/rename/reorder columns, cast types, filter rows, drop duplicates, fill missing (constant/mean/median/mode), drop missing, one-hot and label encoding, standard and min-max scaling, train/validation/test split, sort, sample, join two datasets, group-by aggregate, derived column (formula).
3. Run via DuckDB (SQL path) on the whole dataset; save the output as a **new version** of the dataset or a new dataset, with lineage.
4. Save, list, re-open and re-apply a **recipe** to another dataset version.
5. EDA panel on the source and on any step's output.
6. **Export the flow as Python** (pandas) code into a workspace file, opened in Monaco (if `codegen/` covers it; else this item moves to "comes along").

**Comes along**: the rest of the transform library through the worker path (imbalance, text, imaging, audio, time-series, validation/drift), parameter search, explain-cell, from-examples.

**Off on the desktop**: steps that run user JavaScript in the sandbox worker (`lib/ml/preprocessing/sandboxBridge.ts` needs `'unsafe-eval'`, 02 H-12): shown as unavailable with the reason.

**Changed on the desktop**: custom **Python** steps (`lib/ml/preprocessing/sandboxBridge.ts` spawns the Python worker for them) run in the project's environment through the kernel-backed `pyodide-worker.js` (02 H-12, 03 N-10), with real pandas instead of Pyodide's. Formulas translated to pandas (`lib/formula/pandas.ts` with the helpers in `lib/formula/pythonRuntime.ts`) run the same way.

## 3. How it comes over

- Vendored entry `PrepFlowPanel/index.tsx`; it is mounted by the host with the props the web shell passes (`projectId`, `activeDataset`, `availableDatasets`, `onOpenDataHub`, …).
- Seams: files (02 H-8), DuckDB-WASM, the kernel-backed Python worker (N-10).
- Overrides: none expected beyond the shared ones; `sandboxBridge.ts` reports "not available on Desktop" (feature map).

## 4. Desktop integration

- PrepFlow is a tool of the Data Hub on the web (sidebar sub-item); on the desktop it is its own tab, also openable from a dataset's context menu in the DLWAY side bar ("Prepare with PrepFlow").
- Recipes show in the project tree; a recipe can be used as a Pipelines step (modules/15).
- "Export Python" writes `prep/<recipe-name>.py` (ask before overwrite).

## 5. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-PF-1 | Bring-up with Iris and a 1M-row CSV; fix crashes; check the worker fallback loads under Vite | 1 d |
| M-PF-2 | The must-work step list end to end (preview → run → save version → lineage) | 1 d |
| M-PF-3 | Recipes: save, re-apply to another version, show in the tree; Python export to a workspace file | 0.5 d |
| M-PF-4 | Python custom step through the kernel-backed worker; JavaScript sandbox steps marked off | 0.5 d |

## 6. Acceptance

| Check | Result |
|---|---|
| Iris: fill missing, one-hot encode, scale, split; saved as version 2 with lineage to version 1 | Partly: one step saved as a version (3 Dec); not this four-step flow |
| 1M-row CSV: a filter + group-by flow runs in DuckDB in under 10 s on the reference laptop | Not checked |
| A recipe saved on one dataset re-applies to another with the same columns | Not checked |
| A Python custom step runs in the project's `.venv` | Not checked |
| Exported Python reproduces the saved version's row count and columns when run in the terminal | Not checked |

## 7. Risks

- The JS-fallback path runs in a worker on data copied into the WebView; very large datasets should stay on the SQL path. The UI already says which path a step takes; check the message is visible.
