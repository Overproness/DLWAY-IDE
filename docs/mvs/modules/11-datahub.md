# 11 — Data Hub (with Connections)

> **Audit, 4 December 2026.** The module runs. CSV import, drag and drop, PostgreSQL and Kaggle search were checked; most of the table was not. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/DataHub.tsx` (3,937 lines) + `datahub/` (88 files, ~24,700 lines); logic in `lib/dataHub/` (300 files, ~40,600 lines), `lib/database/`, `lib/kaggle/`, `lib/huggingface/` |
| Runtime closure | 1,324 files, ~216,900 lines (the largest module) |
| Desktop approach | **Vendored as is.** Desktop work is at the seams: files (polyfill), the data engine (DuckDB-WASM + range reads), Kaggle/HF/databases (03) |
| Estimate | **7 d** |

## 1. What the web module does

The entry point for data: import (files, folders, URLs, paste, samples, Kaggle, Hugging Face, live databases, cloud drives, devices), a dataset library with versions, previews by format, profiling (statistics, quality checks, correlations), schema editing, a transform window, structure (folders of images and annotations), an ERD/data model, lineage and version diffs, integrity checks, and the Connections screen with a SQL panel. Datasets are versioned and content-hashed (`lib/dataHub/model/`), parsed in workers, and queried with DuckDB-WASM.

## 2. MVS scope

**Must work**

1. **Import from disk**: CSV, TSV, JSON, JSONL, Parquet, Excel (`.xlsx`) through "Add data" (file picker → polyfill), drag and drop from Windows Explorer (spike S-6), and "Open in Data Hub" from the IDE Explorer.
2. **Folder import** of an image classification folder (class sub-folders) through the structure path.
3. **Samples** (Iris is bundled locally).
4. **Library**: list, rename, delete, active dataset (flows to PrepFlow, Dashboard, Model Builder).
5. **Preview grid** with types; **profile** on demand (statistics, missing values, distributions, correlations); results cached per version as on the web.
6. **Versions and lineage**: a new version per change; diff two versions; lineage graph.
7. **SQL** over datasets with DuckDB (the SQL panel), save the result as a dataset.
8. **Kaggle**: save a key, search, view, download into the project, import.
9. **Hugging Face**: search datasets, see splits and sizes, import a Parquet split into the project (streamed), or attach "live" (range reads).
10. **Connections**: PostgreSQL, MySQL, SQLite: add, test, browse schema, preview, read-only query into a dataset.

**Comes along** (best effort; tested in QA, fixed if cheap): the other ~50 parsers in `lib/dataHub/parse/` (HDF5, NetCDF, GeoTIFF, PDF tables, DOCX, Avro, Arrow, NPY/NPZ, safetensors, ONNX, DICOM, NIfTI, SPSS, SQLite files, archives…), schema editor, transform window, ERD/data model, integrity checks, health view, EDA panel, import from URL (through the WebView's `fetch`; hosts without CORS fail with the web's message).

**Off on the desktop**: Google Drive, OneDrive, cloud buckets, database writes and write policies, MongoDB/SQL Server/Snowflake/BigQuery (connector cards say "coming to Desktop"), OCR of scanned documents (Tesseract/GLM off), device capture over WebUSB/Serial (best effort, may be off after S-1).

## 3. How it comes over

**Seams it uses**

| Need | Seam |
|---|---|
| Picking files and folders, reading them | File System Access polyfill (02 H-8, 03 N-1) |
| Where dataset bytes live | `.dlway/blobs/` through the `lib/dataHub/storage/opfs.ts` override |
| Engine | DuckDB-WASM served from `src/public/duckdb/`; large local files by asset-protocol URL with range reads (`registerFileURL`, spike S-2) |
| Kaggle, HF, databases | `/api/studio/kaggle/*`, `huggingface/*`, `database/*` desktop handlers (03 N-4, N-5, N-6) |
| Parsing workers | Unchanged (`lib/dataHub/workers/`), served by Vite |

**Overrides specific to the Data Hub**

| Web file | Override |
|---|---|
| `lib/dataHub/engine/duckdb.ts` (only if S-2 needs it) | Add a path-based registration: when a file comes from the polyfill and is larger than the threshold, register `convertFileSrc(path)` with `registerFileURL` instead of the `File` |
| Cloud drive and bucket registries (`lib/cloudDrive/`, `lib/objectStore/`) | Return no providers |
| The connector catalogue (`components/studio/datahub/database/engineMeta.ts` or its data source) | Mark unsupported engines "coming to Desktop" |
| `lib/dataHub/remoteSync.ts`, `sourceWatch.ts` (if they poll the server) | Check during M-DH-1; override only if they call web routes |

## 4. Desktop integration

- Explorer → "Open in Data Hub" on data files: imports the file as a new dataset (copy into blobs) or, for files over the threshold, as a **linked** source pointing at the path (the web's source-link model, `lib/dataHub/sourceLinks.ts`), so a 5 GB file is not duplicated.
- The DLWAY side bar shows datasets and versions; clicking selects it in the Data Hub.
- Notebook hand-off (C-2 stretch): a DataFrame output can be imported.
- Python access: datasets exported to the portable layout (`dlway/datasets/<slug>/v<N>/data.parquet`) when a design is exported; for ad-hoc use, "Copy Python snippet" shows `pd.read_parquet("…/.dlway/blobs/…")` for the active version (small new button in the desktop override of the dataset menu, or a command).

## 5. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-DH-1 | Bring-up: open the tab, fix every crash on the empty and Iris paths; list web route calls reached and confirm each has a handler or a `501` | 1 d |
| M-DH-2 | File import paths: picker, drag and drop (S-6), Explorer command; CSV/TSV/JSON/JSONL/Parquet/Excel round trip into `.dlway/blobs/`; versions survive restart | 1.5 d |
| M-DH-3 | Large files: threshold, linked sources, range-read registration (S-2), the 1 GB message if S-2 failed | 1 d |
| M-DH-4 | Profile, SQL panel, save-as-dataset; lineage and version diff | 0.5 d |
| M-DH-5 | Kaggle flow end to end on the N-4 handlers | 0.5 d |
| M-DH-6 | Hugging Face flow: search, import a split, live attach; gated repo with token | 1 d |
| M-DH-7 | Connections on the N-6 handlers: the three engines; unsupported engines' cards | 1 d |
| M-DH-8 | Feature-map pass: hide off features (cloud drives, buckets, writes), check best-effort parsers with the web's fixture files (`DLWAY/tests/datasets/`) and record results | 0.5 d |

## 6. Acceptance

| Check | Result |
|---|---|
| Import each of CSV, TSV, JSON, JSONL, Parquet, XLSX; preview and profile them; restart the IDE; they are still there | Partly: CSV passed (3 Dec), kept after reopening; the other five formats not checked |
| Drag a CSV from Windows Explorer onto the Data Hub | Passed 3 Dec with real files through DevTools drag events (not dragged by hand) |
| A 2 GB Parquet file: `SELECT count(*)` and a filter work without memory growing past ~500 MB (or the clear message if S-2 failed) | Not checked; range reads are not built and one file opened in the page is limited to 512 MB |
| Image folder with three class folders imports as a labelled dataset | Partly: a folder with a subfolder imported (3 Dec); as a labelled image set not checked |
| SQL query result saved as a new dataset with lineage back to its source | Not checked |
| Kaggle: search "titanic", download, import `train.csv` | Partly: search passed (2 Dec); download and import not checked |
| Hugging Face: import a split of a public dataset; attach one live and query it | Not checked; a token cannot be saved |
| PostgreSQL and SQLite: connect, browse, preview, query into a dataset; MySQL the same | Passed: PostgreSQL (2 Dec); SQLite and MySQL 8.4 (5 Dec, D-24) |
| The active dataset appears in PrepFlow, Dashboard and Model Builder | Partly: PrepFlow and Dashboard used imported data (3 Dec) |

## 7. Risks

- **Memory**: everything parsed in the WebView counts against its memory. Keep the size guard honest; native DuckDB is the first post-MVS item.
- **Many parsers, little testing on the desktop**: the best-effort list is large; record results instead of fixing everything.
- **Excel and other heavy parsers** load big libraries; they stay lazy (they already are on the web).
