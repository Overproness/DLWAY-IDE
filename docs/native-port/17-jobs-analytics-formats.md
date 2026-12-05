# 17. Jobs in Rust, the remaining analytics, and native file formats

Written 5 December 2026, at the user's request ("Rust job queue, the other analytics ports, native spreadsheet import:
create a comprehensive plan for them and then build them"). It finishes what plans [03](03-data-engine-and-files.md)
step 4, [05](05-analytics-and-dashboard.md) steps 5 to 7 and [07](07-pipelines-and-jobs.md) steps 2, 5 and 6 left
open, now that the web repository may be changed (the user, 5 December). Size of the whole: **XL**; the three parts are
independent and are built in the order below, each part finished (wired, tested, checked in the real window) before
the next starts, so the work can stop at any part boundary and still be useful.

Rules from the README hold: the page asks and Rust answers with what is on screen; Rust when it can, Python when a
library or the GPU is the point; never install into a person's own environment without asking; the website's answer
is the reference (golden tests), and the web code stays the fallback when the native path cannot answer.

## Part F: native file formats (first)

**Why first.** It is the one the user named, it is self-contained, and every consumer benefits at once: a format the
page parses is limited to **16 MB and 200,000 rows** (`PARSED_TABLE_MAX_BYTES`, `PARSED_TABLE_MAX_ROWS` in
`lib/dataHub/engine/readableTable.ts`), and the whole file goes through page memory (SheetJS for spreadsheets).

**Today.** A workbook imported into the Data Hub keeps its raw bytes as the asset's `blob` and the table the person
picked as `parsedTable` (JSON). Every reader (`readableTable`, `parseNonNativeTable`: profiling, PrepFlow's loader,
pipelines' dataset versions, `toLegacyDataSource`) prefers the asset's `parquet` copy when it has one, else parses the
bytes again in a worker, else uses the saved JSON. On the desktop the blob is a file in the project's store on disk.

**Design.**
1. `src-tauri/src/domain/studio/formats/` reads a file on disk and writes **Parquet** through the native DuckDB (an
   appender into a temporary table, then `COPY … (FORMAT PARQUET)`), returning the headers, the row count and the
   Parquet path. The table is **the web parser's table**: same header rule (first row, trimmed, empty → `column`),
   same cells (numbers as numbers, booleans as `true`/`false` text, dates as the ISO text the web gives, empty as
   empty), same sheet default (the first). Columns are typed the way `readableTable` types them (all numbers → DOUBLE,
   all booleans → BOOLEAN, else VARCHAR), so SQL over the Parquet copy gives what SQL over the page's table gave.
   - Spreadsheets: `.xlsx .xlsm .xlsb .xls .ods` with the `calamine` crate (pure Rust). Sheet list with sizes, one
     sheet, or a cell range.
   - Then, reusing the same writer: SQLite tables (`rusqlite`, already a dependency), Arrow IPC/Feather (`arrow`'s IPC
     reader, if the dependency tree already has it; else DuckDB's own reader), `.npy` 1-D/2-D numeric arrays.
     Avro, SPSS, HDF5 and NetCDF stay on the web parser (Avro needs a new crate; the others need C libraries:
     plan 06's Python when present).
2. **Wiring, desktop only** (overrides and build patches; the web keeps its parser):
   - **Import**: a workbook from the disk that is over the page's limits is converted natively and imported as its
     Parquet table (the large-table path of plan 03 step 2, `overrides/lib/desktop/largeTables.ts`), so a 200 MB
     workbook imports instead of failing.
   - **Readers**: `readableTable`/`parseNonNativeTable` ask Rust first for these formats, with the blob's path in the
     store; the answer is a Parquet file the engine reads by path, so profiling, PrepFlow and pipelines work on the
     whole table with no 16 MB or 200,000-row limit and without the rows passing through the page.
3. **Parity**: a Node script runs the web's `parseXlsx` (and the other web parsers) on the fixture files and writes
   the tables as JSON; a Rust test converts the same files and compares the tables cell by cell.

| # | Step | Done when |
|---|---|---|
| F1 | `formats::spreadsheet` (calamine) → Parquet, sheet listing; command `formats_convert` | Rust tests on small xlsx/xls/ods fixtures |
| F2 | Golden tables from the web parser (`scripts/parity/formats-golden.mjs`) and the Rust parity test | Same table, cell for cell, on every fixture |
| F3 | Wiring: readers and the large-workbook import | Real window: a workbook over 16 MB / 200,000 rows imports, profiles and opens in PrepFlow; a small one gives the same profile as before |
| F4 | SQLite tables, Arrow IPC, npy through the same writer, with parity fixtures | Same |

## Part J: jobs and pipelines in Rust (second)

**Today** (plan 07): Rust owns *when* (the clock, step 3: timers and the folder watcher call the frame's own
scheduler). The frame runs every step through its adapters (54 of them, `lib/pipelines/adapters/`), keeps runs in its
records (mirrored to `.dlway/project.db` as opaque rows), and its jobs show in the IDE's Jobs panel (plan 16 step 2).
Nothing runs without the Studio frame, and a run dies with the frame.

**Design.**
1. **Job queue** (`src-tauri/src/domain/jobs/`): jobs with an id, a kind, a title, a state (queued, running,
   succeeded, failed, cancelled, interrupted), progress, a log tail and a result, persisted in the project's
   `.dlway/jobs.db` (SQLite) so they outlive the frame and the app: on start, a job left running is marked
   interrupted. A cancel token per job. Events to the windows; the IDE's Jobs panel lists them with the Studio's.
   Long native work runs as jobs: format conversions (Part F), large-table conversion, native pipeline runs.
2. **Native pipeline plans.** Rust cannot run the web's adapters, and porting 54 adapters is not the aim. Instead the
   frame **lowers** a pipeline revision to a native plan when every step of it can be lowered, and saves it in the
   project (`.dlway/pipelines/<pipeline id>.native.json`, written when the pipeline is published and refreshed when a
   run starts). The first steps that lower: read a dataset (its file in the store and its reader), a PrepFlow recipe
   whose steps all fold to SQL (the web's own `compileSteps`), run SQL, save files (CSV, Parquet, JSON lines into the
   project). A plan is SQL over files, which Rust runs in DuckDB.
3. **Headless runner**: `dlway run-pipeline <project folder> <pipeline name or id>` runs a pipeline's native plan from
   a terminal or CI, prints each step, and exits 0 or 1. It does not open a window. The run is recorded in the job
   store, so the app shows it.
4. **The clock runs native plans itself** when the Studio frame is not loaded; with the frame loaded it keeps asking
   the frame (the web's run history and approvals stay the one record of a run the person started there).

| # | Step | Done when |
|---|---|---|
| J1 | Job store and queue (`domain/jobs`), commands `jobs_list`, `jobs_cancel`, events; Part F's conversions run as jobs; the IDE's Jobs panel shows Rust jobs | Rust tests: enqueue, run, cancel, interrupted after a restart; real window: a conversion shows and can be stopped |
| J2 | Lowering in the frame (desktop module, using the web's `compileSteps` and dataset resolution) and the plan file | A published "Export a cleaned dataset" pipeline has a plan; a pipeline with a step that cannot lower has none and says which step |
| J3 | Native executor in Rust | The plan's output equals the frame run's output (same rows) on the pipeline templates that lower |
| J4 | Headless runner (`dlway run-pipeline`) | "Export a cleaned dataset" runs from a terminal with the app closed; exit code 1 and a sentence when the plan is missing |
| J5 | The clock runs native plans when the frame is not loaded | A schedule fires and the plan runs with no Studio frame |

## Part A: the remaining analytics (third)

**Today** (plan 05): `lib/stats` is ported to `domain::analytics` and held to the web's outputs (516 cases), but not
wired: its callers are synchronous and pass small inputs. Signal (1,340 lines), vision (2,230), text (1,090), the ML
helpers (7,450), explanations and error analysis (6,490) are JavaScript in the page.

**Where a port pays.** Not where a screen passes a few dozen numbers (a round trip costs more than the JavaScript),
but where the work is **over a whole dataset**: PrepFlow's signal and text steps over a column of every row, the error
analysis over every prediction of a test set, clustering and projections over a dataset. So the analytics are wired
through **dataset references**: Rust reads the columns from the engine (DuckDB), runs the ported function, and returns
the web function's JSON.

**Design.**
1. Golden tests first, as for `lib/stats`: `scripts/parity/analytics-golden.mjs` gains cases for each ported folder;
   the Rust port matches to 1e-9 relative (stated exceptions).
2. A command `analytics_on_dataset(module, function, dataset, columns, args)`: the engine reads the columns, the
   ported function runs, the web's JSON comes back.
3. Web changes (allowed now), small and kept to the entry points: an async variant of each wired entry point
   (`…Async`) that uses the desktop bridge when it is there and the JavaScript otherwise; the screens that work on
   whole datasets call it.

| # | Step | Done when |
|---|---|---|
| A1 | Port `lib/text` (tokenising, stemming, keywords, TF-IDF, similarity, sentiment) with golden cases | All cases agree |
| A2 | Port `lib/signal` (FFT, filters, peaks, spectra, resampling) with golden cases | All cases agree |
| A3 | `analytics_on_dataset` and the async entry points; PrepFlow's text and signal steps over a column use it on the desktop | Real window: a text step over 1M rows runs natively and gives the same column as in the page on a sample |
| A4 | The ML helpers used on whole datasets (k-means, PCA, isolation forest, association rules), then explanations/errors | Same, per helper |
| A5 | `lib/vision` for PrepFlow's image steps over many images | Same |

## Order, and what is not in this plan

F1–F4, then J1–J5, then A1–A5. Not here: a Rust port of every pipeline adapter (the lowering covers the data steps;
training, deployment and AI steps already call native services from the frame), the DAX lowering (plan 05 step 2),
and the web's own run history moving to Rust (the frame keeps it).

## Risks

- **Spreadsheet dates.** SheetJS turns a date cell into a JavaScript `Date` in the computer's time zone and the web
  writes it as UTC text, so the same file gives different text on computers in different zones. The native reader
  must give what the web gives on the same computer; the parity test pins the time zone.
- **Two runs of one pipeline** (the frame's and a native one) must not overlap: the clock asks the frame first, and a
  native run takes the pipeline's lock in the job store.
- **The size of Part A.** Each folder is independent; the work stops at a folder boundary.

## State

(Updated as the steps land.)
