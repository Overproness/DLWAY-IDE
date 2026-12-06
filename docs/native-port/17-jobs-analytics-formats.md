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
   succeeded, failed, cancelled, interrupted), progress, a log tail and a result, persisted in
   `jobs.db` (SQLite, in the DLWAY home folder: every project's jobs in one list) so they outlive the frame and the
   app: on start, a job left running is marked interrupted. A cancel token per job. Events to the windows; the IDE's Jobs panel lists them with the Studio's.
   Long native work runs as jobs: format conversions (Part F), large-table conversion, native pipeline runs.
2. **Native pipeline plans.** Rust cannot run the web's adapters, and porting 54 adapters is not the aim. Instead the
   frame **lowers** a pipeline revision to a native plan when every step of it can be lowered, and saves it in the
   project (`.dlway/pipelines/<pipeline id>/native.json`, beside the frame's copy of the pipeline; written when the
   pipeline is published and refreshed when it runs or the project's data changes). The first steps that lower: read a dataset (its file in the store and its reader), a PrepFlow recipe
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

**F1 and F2 done (5 December 2026).** `src-tauri/src/domain/studio/formats/`:
- `js.rs`: JavaScript's `String(n)`, SheetJS's `fmt_is_date` (character for character), its two serial-date
  conversions (`numdate` for .xlsx/.ods, `parse_date_code` for .xls/.xlsb: they round differently), `parseDate`,
  `parse_isodur`, and `utc_to_local` + `toISOString` with the time zone's full history (`chrono-tz`; the page's zone
  is sent with the request, the computer's otherwise).
- `table.rs`: rows staged as text in a DuckDB file next to the output, then one `COPY … (FORMAT PARQUET)` that casts the
  all-number columns to DOUBLE: the types `readableTable` gives. Repeated names get `_1` (DuckDB compares names
  without case).
- `spreadsheet.rs`: calamine; .xlsx and .xlsb streamed cell by cell inside the declared dimension (the extent of the
  cells when none is declared, as SheetJS does), .xls and .ods a sheet at a time.
- `binary.rs`: what calamine does not give: an .xls sheet's declared range (BIFF `DIMENSIONS`, which calamine reads
  and drops); SheetJS-written .xls mended in memory (its allocation table is padded with end-of-chain marks, which the
  compound-file reader refuses though Excel opens it); .xlsb compact cell records (`BrtShort…`) detected, because
  calamine skips them without a word: such a workbook is refused natively and read by the page.
- Commands `formats_convert(source, { sheet, timeZone })` and `formats_sheets(source)` (names, visibility, declared size).

Golden (`scripts/parity/formats-golden.mjs` → `tests/fixtures/formats_golden.json`, Asia/Karachi pinned): 22 cases,
SheetJS-written .xlsx/.xlsm/.xlsb/.xls/.ods (every kind of cell, a sheet whose range starts at B3, a hidden sheet, a
missing sheet name), a hand-written Excel-style .xlsx (shared and rich strings, inline and formula strings, built-in,
custom and implicit date formats, `t="d"`, errors, styled empty cells, a missing row, cells past the dimension, no
dimension, rows out of order), the 1904 epoch, and the research iris file: **22 of 22 equal, cell for cell**.

Known differences (none in the golden): a date in a *header* cell (the page writes `Date.toString()`, with the zone's
long name from ICU; native writes ISO); a formula cell saved without a value (SheetJS 0, native empty; Excel always
saves values); date detection in .xls/.xlsb/.ods follows calamine's format rules (in .xlsx it is SheetJS's own); an .ods
number with a date *style* stays a number (calamine does not read .ods styles; dates as spreadsheet programs write
them, `office:date-value`, agree); a date past JavaScript's range (the page fails, native keeps the number); repeated
column names (the page keeps them and DuckDB then refuses the table; native renames them).

**F3 and F4 done (6 December 2026).**
- `others.rs`: SQLite tables (`rusqlite`, read-only; the asked table, else the first by name as SQLite sorts names;
  integers and reals are numbers, a blob is `<n bytes>`), Arrow IPC files and streams (`arrow`; numbers, 64-bit
  integers as numbers when safe, else digits; booleans as `true`/`false`; dates and timestamps as milliseconds, as
  apache-arrow 21 gives them; strings and dictionary strings; a column of a nested type is left to the page), and
  `.npy` arrays (1-D: one column named after the file; 2-D: `col_0…`; 64-bit integers as digits; more dimensions: the
  page's one-row listing). The page caps SQLite and Arrow at 100,000 rows; native reads them all.
- `mod.rs` tells the files apart by content (SQLite and Arrow and NumPy marks, then the workbook kinds; an Arrow stream,
  which has no mark, by its name or the page's format id). Commands `formats_convert(source, { table, timeZone,
  format, fileName })` (`sheet` still accepted) and `formats_tables(source)`: a workbook's sheets with their declared
  sizes, a database's tables with their rows and columns, an Arrow or NumPy file's one table.
- **Import** (`overrides/lib/desktop/largeTables.ts`): a workbook, SQLite database, Arrow file or NumPy array from the
  disk past 16 MB, or whose first sheet or table has more than 200,000 rows, and every OpenDocument sheet, is read
  natively and imported as its Parquet table. Below the limits the page reads it as before (a 150-row workbook: the
  same asset, the same profile computed in the page).
- **Readers** (`overrides/lib/dataHub/engine/readableTable.ts`): `readableTable` for these formats past the limits (or
  when the page refuses the rows) asks Rust for the Parquet copy of the store file, made once a session, and the
  engine reads it by path. Below the limits the web's reader runs.
- **A large Parquet file is kept whole** (build patches in `scripts/vite-studio.mjs`): the page imports a Parquet
  file past 100,000 rows as its first 100,000 (its preview and saved table) and the readers then used that part. On
  the desktop such an asset gets `parquet` (the copy reads prefer) pointing at its own file and the full row count
  from the footer, and PrepFlow reads it through the engine (up to its own one-million-row limit) instead of the saved
  part. This covers the native imports above and the large text tables of plan 03 step 2.

Golden: 46 cases (the 22 workbook cases, a SQLite database with four tables including an empty one and one whose name
needs quoting, an Arrow file and a two-batch Arrow stream with 19 column types, ten `.npy` arrays): **46 of 46 equal**.
Rust tests: the golden, sizes and detection, a store file named by its hash.

Real window (dev build, 6 December): a 38 MB workbook with 1,000,000 rows imported in 17 s, profiled over 1,000,000
rows (0.3 s) and opened in PrepFlow with 1,000,000 rows; a 19 MB SQLite database (600,000 rows) in 3.1 s; a 24 MB
`.npy` (1,000,000 × 3) in 3.6 s; the readers on the same files 2.9 s (SQLite), 4.0 s (NumPy), 18 s (workbook, dev
profile). Packaged release build, convert only: workbook 10.9 s, SQLite 2.3 s, NumPy 3.1 s (docs/mvs/spikes.md).

Known differences beyond F2's: a 1-D `.npy` column is named after the file, as the page's import names it (the page's
table readers name it `value`, and so do the native readers); SQLite integers past 2^53 are rounded, as sql.js
rounds them.

**J1 done (6 December 2026).** `src-tauri/src/domain/jobs/`: a job has an id, a kind, a title, the project, a state
(queued, running, succeeded, failed, cancelled, interrupted), a percent and a stage, the last 200 lines of its log, a
result or an error, and its times. Kept in `jobs.db` (SQLite, WAL) in the DLWAY home folder, so the list outlives the
frame and the app; a job is owned by the process that started it (`pid:start time`), and on start a job still queued
or running under a process that is gone is marked interrupted. Two run at once, the rest wait in order; a stop sets
the job's flag and calls its hooks (a DuckDB conversion is interrupted through its `InterruptHandle`); progress is
saved at most every 250 ms; the newest 500 finished jobs are kept. Each change is sent to the windows (`dlway-job`).
Commands `jobs_list`, `jobs_cancel`, `jobs_clear_finished`. Part F's reads (`formats_convert`: "Reading <file>", with
rows read and a percent from the declared size) and the large-table conversion (`engine_convert_parquet`) run as jobs.
The IDE's Jobs panel lists them with the Studio's jobs and the IDE's own, and its Stop button stops them; a stopped
import says "Reading <file> was stopped." instead of falling back to the page. Each source is asked on its own, so a
Studio frame busy with the import no longer holds the panel up. Rust tests: run, queue, cancel, interrupted after a
restart. Real window: importing a 1,000,000-row workbook showed "Reading big-1m.xlsx, 81,920 rows read, 8%", and Stop
ended it at 12%.

**J2 done (6 December 2026).** The frame lowers each published pipeline (`src/studio/desktop/host/nativePlans.ts`,
the rules in `nativePlanLowering.ts`) and Rust checks and writes the plan (`src-tauri/src/domain/pipelines/plan.rs`,
commands `pipelines_plan_save`, `pipelines_plan_remove`, `pipelines_plans`). A plan is a list of steps:
- `read`: a dataset version's file, resolved as a run resolves it (`resolveDatasetVersion`; the Parquet copy when the
  asset has one), by its path relative to the project folder (its store), with the Data Hub's DuckDB reader for the
  format (`duckdbReader('@file')`); workbooks, SQLite, Arrow and NumPy files are read by Part F's readers.
- `sql`: a recipe step's SQL from the web's own compiler (`resolvePipeline` with the step's parameter values, then
  `compileSteps` over the view of the step before it, `"step_<id>"`), as a run folds a single-table recipe.
- `save`: "Save files" with the same file name (`<dataset>-v<n>.csv` for a dataset read as it is), the same folder
  rules (`parseFolderPath`, checked again in Rust), and the same rename, replace or stop when the file is there;
  `copy` for a dataset saved as it is stored (its own bytes), else CSV, JSON lines, or Parquet (a recipe's result
  saved as stored).

A pipeline with a step that does not lower gets a plan with no steps and `blocked: { step, operation, reason }`:
any other operation ("Train on Text or Pictures runs only in the Studio."), a recipe step with no SQL form (named), a
recipe that joins another dataset, "Save files" with CSV options, partitions, a file per value, appending, a label,
masking or another format, a dataset with a sensitivity label, kept in partitions or read in place, a step with a
breakpoint or "carry on when it fails", a setting bound to a run-time variable, a pipeline that saves no file. The
plan is lowered again when the pipeline is published, changed (its trigger too) or run, and 4 seconds after the
project changes (a new dataset version), and Rust writes it only when the steps changed. A deleted, archived or
unpublished pipeline loses its plan.

Real window (dev build): "Export a cleaned dataset" over a 5,000-row CSV and a recipe (keep rows, upper-case a
column) published → a three-step plan (read, the recipe's SQL, save `j2-sales.csv (transformed).csv` into
`pipeline-output`); the same with a title-case step → blocked at `clean`: 'The step "Text Case Normalization" of the
recipe … has no SQL form; the page runs it.'; with a training step → blocked at `train`; a dataset whose stored file
is gone → blocked at `read`. Tests: 3 Rust (checks, save once, list, remove), 5 vitest (the template, file names and
formats, a workbook, every reason to stop, step order).

What a native run does not do that the frame's does (by design, D-26): it reads the dataset versions the plan was
lowered with; it makes no Data Hub dataset version, run record, lineage or activity entry; a recipe's result is saved
without a version number in its name (the frame names it after the version it creates). A SQLite or Arrow dataset
between 100,000 and 200,000 rows: the frame reads the 100,000 rows the import kept, a native run the whole table.

**J3 done (6 December 2026).** `src-tauri/src/domain/pipelines/run.rs`: each step's table is a DuckDB view
(`"step_<id>"`) over the file it reads (the reader with the file's path; a workbook, database, Arrow or NumPy file read
by Part F's reader into Parquet first) or over the views before it; a save writes one with `COPY` (CSV with a header,
numbers written as JavaScript writes them, as the Studio's CSV is: `7`, not DuckDB's `7.0`; JSON lines; Parquet) or
copies a stored file's bytes, beside the target first and then moved into place, with the Studio's rename, replace or
stop. Every file the plan reads is checked before anything runs ("its file is no longer there … Open the project in
DLWAY so the plan is written again."). The plan's SQL runs in a closed engine: DuckDB's `enable_external_access =
false` with `allowed_paths` (the files it reads) and `allowed_directories` (the folders it saves to, the cache), no
extension installed or loaded, the settings locked; a test shows a plan that reads or writes elsewhere, or unlocks the
settings, fails. One run of a pipeline at a time (`native.lock` in its folder, naming the process; taken over when that
process has gone). The app runs a plan as a job (`pipelines_plan_run`, kind `pipeline-run`, "Running <pipeline>"):
each step a stage and a log line, the saved files at the end, Stop interrupts the engine.

Real window (dev build): the same pipeline run by the frame and by its plan writes **the same bytes**: "Export a
cleaned dataset" with a recipe over 5,000 rows (frame 7.2 s, native 0.12 s), the same with no recipe (the CSV copied),
a 150-row workbook saved as CSV. A 600,000-row Parquet dataset saved as CSV: the frame refuses ("converting it to CSV
here is limited to 200,000"), the native run writes the 600,000 rows (15 MB) in 0.1 s. Rust tests: 6 (the template,
rename/replace/fail, copy, JSON lines, Parquet, the closed engine, a blocked plan, a missing file, a stop, the lock, a
workbook).

**J4 done (6 December 2026).** The command line DLWAY already ships beside the app (`dlway-cli`, the terminals'
`dlway`, `application/portable_cli.rs`) has `dlway run-pipeline <project folder> <pipeline name or id>` and
`dlway pipelines <project folder>`. It finds the plan by id, else by name (any case; several of one name: it asks for
the id), prints each step and each saved file, and exits 0; with no plan it exits 1 with a sentence that lists the
pipelines that have one, and with a plan that needs the Studio it exits 1 with the step and the reason. The run is a
job in the same job store (`jobs.db` in the DLWAY home), so the app's Jobs panel lists it; Ctrl+C stops it as the
panel's Stop does (between steps, or the engine interrupted), and nothing more is saved. `dlway pipelines` lists the
plans: the steps of those that run, the reason of those that cannot.

Real terminal, the app closed (dev build):
```
> dlway run-pipeline D:\dlway-claude-proj-a "J2 export 1796517555020"
Running "J2 export 1796517555020" (revision 1, 3 steps) in D:\dlway-claude-proj-a
1/3 Read j2-sales.csv
2/3 Apply J2 cleanup, recipe
3/3 Save j2-sales.csv (transformed).csv to pipeline-output
Saved pipeline-output/j2-sales.csv (transformed) (2).csv (121761 bytes, 4995 rows, a file of that name was kept)
Done in 0.1 s: 1 file saved.
```
exit 0; `"Weekly export"` (no such pipeline): exit 1, "… has no plan for a pipeline "Weekly export". A pipeline gets
one when it is published in DLWAY with this folder open. Pipelines it has plans for: …"; a pipeline with a training
step: exit 1, "J2 train … cannot run without the Studio (step train): Train on Text or Pictures runs only in the
Studio." Tests: the lookup (id, name, none, several), exit codes, a run as a job logged and stopped by its id.


**J5 done (6 December 2026).** A plan now carries its pipeline's **schedule**: the times an enabled daily, interval or
cron trigger comes due, worked out in the frame with the web's own rules (`nextTime` of the scheduler: time zones,
business calendars, cron), from the trigger's next due time, at most 1,000 times and a month ahead; a plain interval
also carries its length, and Rust goes on past the list by itself (`src/studio/desktop/host/nativeScheduleRules.ts`,
`nativeSchedule.ts`). A plan is lowered again whenever its trigger moves (after each scheduler pass), so its first time
is always the next one the Studio has not run.

The **native clock** (`domain/pipelines/clock.rs`, the loop in `application/commands/pipelines.rs`) starts 20 seconds
after DLWAY does and looks at the open folder's plans when the folder is trusted and the frame's scheduler is not
running. It uses the scheduler's rules: a time is due 2 seconds early; the times that passed while nothing ran make one
run, for the latest, or none when the schedule skips missed times and the latest is more than 5 minutes old; one run a
pass. A time up to the trigger's `lastTriggeredAt` (+2 s) counts as run by the Studio. Each run is a `pipeline-run` job
(the Jobs panel shows it); what the clock did is kept beside the plan (`native-clock.json`: the due time, when, how it
went, the files saved).

**Handover.** The frame's scheduler tells Rust before each pass that it runs (`pipelines_frame`; 90 seconds without a
pass and Rust takes over again). When the native clock is running a plan at that moment, the pass waits for it
(`pipelines-native-run` says when it is done); otherwise it first **adopts** what the native clock did: a trigger whose
next due time the clock handled moves past it as the scheduler would have moved it (`lastTriggeredAt` the native run,
`lastMessage` "Ran without the Studio: saved …", the next time after it), only if no one changed the trigger meanwhile.
Rust marks itself running before its last look at the frame, so one of the two always sees the other.

Real window (dev build, test project, a 1-minute interval on "J2 export", the 3-step recipe export):

| What | Result |
|---|---|
| Studio module opened, schedule set; the Studio runs 01:09:31 | plan lowered again 2 s later, first time 01:10:31 |
| DLWAY restarted, no Studio module opened | the native clock runs 01:10:31 at 01:10:29 and 01:11:31 at 01:11:29 (jobs, `(3).csv`, `(4).csv`) |
| Data module opened | trigger adopted: next 01:12:31, last run 01:11:29, "Ran without the Studio: saved …"; plan lowered again from 01:12:31 |
| 01:12:31 | run once, by the Studio (`-v2 (3).csv`); the native clock did nothing |
| DLWAY closed for 3 times (01:13:31, 01:14:31, 01:15:31), restarted without the Studio | one run at 01:16:12, for 01:15:31 |
| Schedule cleared | the plan has no schedule; nothing more ran |

Tests: Rust `clock` (due times, slack, missed times once or skipped, an interval past its list, a time the Studio ran,
the state file); vitest `nativeScheduleRules` (the times a plan carries, adoption, a skipped time, a schedule that ends).

Left as limits: file-arrival and new-dataset-version triggers still need the Studio (Rust's watcher could start them,
but which files are new is the frame's record); a run the frame starts by hand while the native clock runs the same
plan is not stopped (the plan's lock only orders native runs).

**Part A: where it pays (spike, 6 December 2026).** The web's functions in JavaScript (Node 24, the vendored code)
over a million short reviews or a million samples:

| Function | 1,000,000 | | Function | 1,000,000 samples |
|---|---|---|---|---|
| `cleanTokens` (stop words, stems) | 21.5 s | | `rfft` | 0.96 s |
| `sentences` | 14.1 s | | `sosfiltfilt` (4th order) | 94 ms |
| `detectLanguage` | 10.4 s | | `medianFilter` (51) | 3.5 s |
| `scoreSentiment` | 4.3 s | | `savitzkyGolay` (31, 3) | 51 ms |
| | | | `welch` | 198 ms |

So the text steps are the work worth moving; the signal functions are already fast in the page, except the median
filter (A2 below).

**A1 done (6 December 2026).** `src-tauri/src/domain/analytics/text/`: `lib/text` in Rust, function by function:
tokenising (`tokenize.rs`: ICU's word and sentence rules, as the page's `Intl.Segmenter`, from ICU4X
`icu_segmenter`), the stop-word lists and the sentiment lexicon (generated from the web's files), the Porter stemmer,
language detection, VADER-style sentiment, RAKE, n-grams and chi-squared terms, TF-IDF vectors and similarity groups,
LDA topics (the web's `mulberry32` random numbers, so the same seed gives the same topics). `js.rs` holds what
JavaScript does its own way: its white space, `trim`, string length and order in UTF-16 units, `Math.min`/`max` with
NaN, Unicode letter and number classes. Golden: 347 text cases (34 texts in 20 languages and scripts, a corpus with
labels) added to `analytics-golden.mjs`; **863 of 863 cases agree** (1e-9).

Two limits, both left to the page:
- **Words of Chinese, Japanese, Thai, Lao, Khmer and Burmese.** The page's ICU splits them with its dictionaries and
  models; ICU4X's differ (6 of 40 Chinese sentences split differently from Chrome's ICU 78). `tokenize::page_only`
  names these scripts; a text that has them is never split into words natively (the golden test skips those cases
  for the functions that split words; sentences, language and sentiment of such texts are compared and agree).
- **`tagging.ts`** (named entities, parts of speech, dictionary tags): its rules are regular expressions with
  look-behind over the gazetteer of `lib/geo`; the Tag Text step stays in the page.

**A2 not built (decided 6 December 2026).** The spike above: over a million samples, the signal functions PrepFlow's
signal steps use take 51 ms to 1 s in the page, so a round trip to Rust would save almost nothing, and a port of
`lib/signal` (1,340 lines, checked against SciPy) would be a second copy to keep in step for no gain. The one slow
function is the running median (`medianFilter`, 3.5 s at a 51-sample window; `hampel` is the same loop): it sorts every
window afresh. The fix belongs in the web's `lib/signal/smooth.ts` (a sorted window updated one sample at a time gives
the same medians without sorting each window), for the website too, and **is made there** (6 December 2026, not
committed): `medianFilter` keeps its window sorted (a binary search and a shift of at most `size` numbers a sample;
equal values keep their arrival order, so even the sign of a zero is the same; a signal with a NaN is sorted window by
window as before), 3.5 s down to about 0.15 s over a million samples at a window of 51. The new test
`__tests__/signal/medianWindow.test.ts` holds it to sorting every window over ties, zeros of both signs, infinities, a
window wider than the signal and a gap, and the 73 reference cases against SciPy still pass. The desktop's vendored copy
takes it at the next `studio:sync` (it was not run: the web tree holds other people's unfinished dashboard work, which a
sync would copy too). `hampel` has the same per-window sorts, twice, and is left as it is.

**A3 done (6 December 2026).** Two differences from the plan's step table, both on purpose. The column is **given by the
page** (the step already holds it; `analytics_on_dataset` would have had Rust read from the engine what the page has
just read), and the web's steps are not given async entry points: **build patches** (`scripts/vite-studio.mjs`, which
fail loudly if their anchor changes) make `textTools.ts` import its `lib/text` functions from
`overrides/lib/desktop/textKernels.ts` and make the step runners (`runFitTransform`, `runTransform`, the graph runner)
`await runPrepared(step, table, settings, run)` before they run a step. So the web's step still runs, unchanged.

- **Rust** (`domain/analytics/text/batch.rs`, commands `analytics_text_rows` and `analytics_call`): for a whole column,
  `cleanTokens`, `sentences` and `detectLanguage` over every text in parallel (rayon); the texts cross as one body,
  NUL between them (a `Uint8Array`, not JSON), the results as fields and records split by U+001F/U+001E. A text the
  page must do itself is answered with U+0001 and the step then runs the web's function for that row: a text holding
  one of the marks, a lone surrogate, or words of Chinese, Japanese, Thai, Lao, Khmer or Burmese. The other kernels go
  by the web's module and function name with JSON arguments (`analytics_call`: word pairs, chi-squared terms, the LDA
  model, similarity groups).
- **Exact by construction.** Each function the step calls gets Rust's result only for the very text, in the order Rust
  was given it, with the same options (a cursor per function; a corpus function is checked argument for argument);
  otherwise it runs the web's own. A step the web changes therefore falls back to the page's functions, never to other
  results. A step settings Rust does not take (a locale) is left to the page whole.
- **Routed:** Text Tokens (from 20,000 rows), Detect Language (20,000), Extract Keywords' word pairs and word–class
  chi-squared terms (20,000), Topic Model (50,000: below that Rust is slower than the page, 2.4 s against 1.6 s at 20,000
  rows; at 100,000 it is 5.0 s against 9.7 s), Text Similarity (500 to 5,000 rows). **Not routed, measured and left to
  the page:** Score Sentiment, Extract Keywords' RAKE (per row and over the whole column), Tag Text (not ported).
  A corpus step (word pairs, chi-squared terms, similarity) with one text that cannot go to Rust runs in the page whole.

Real window (release Rust, front end from Vite; 1,000,000 synthetic reviews, 5,026 of them empty; the page's time is
the web's own step in the same window, a fresh renderer for each, since the page's run leaves about 10 GB behind and
runs the renderer out of memory on the second step):

| Step | Page | Native | |
|---|---|---|---|
| Text Tokens, English stop words and stems | 36.2 s | 6.4 s | 5.6× |
| Text Tokens | 33.0 s | 7.3 s | 4.5× |
| Detect Language | 11.8 s | 4.4 s | 2.7× |
| Extract Keywords, word pairs | 36.1 s | 5.9 s | 6.1× |
| Extract Keywords, word–class chi-squared | the renderer ran out of memory (twice) | 6.4 s | |
| Score Sentiment (not routed) | 4.9 s | 4.4 s | 1.1× |
| Extract Keywords, RAKE per row (not routed) | 4.6 s | 5.2 s | 0.9× |
| Extract Keywords, RAKE over the column (not routed) | 3.9 s | 7.4 s | 0.5× |

Where a native step's time goes (100 MB of texts): building the body 0.35 s, the body crossing to Rust and the answer
back 1.5 s (a floor: the same call with nothing to do), the kernel 1 to 2 s, reading the answer 0.06 s, then the web's
step with the answers in hand. That floor is why a cheap kernel gains nothing.

**Same answers as the page:** Text Tokens with stems compared value for value over 1,000,000 rows (identical: 5 columns,
the same counts and messages); all twelve step variants over 200,000 rows including empty cells, a text with U+001F, a
lone surrogate and Chinese, Japanese, Thai and Korean texts (identical; the corpus steps ran in the page there, as they
should); the topic model over 100,000 rows (identical topics). Tests: `analytics::` in Rust (the golden: 988 cases, and
the batch kernels), vitest `textKernelRows` (6: the transport, the cursor).

**A5 done (6 December 2026).** `src-tauri/src/domain/analytics/vision/`: fourteen of `lib/vision`'s operations on a
picture (Gaussian, box, median and bilateral blur, unsharp mask, Sobel, Scharr, Laplacian, Canny, threshold with Otsu,
adaptive threshold, morphology, histogram equalisation, CLAHE), with JavaScript's number rules replicated (a
`Uint8ClampedArray` store rounds half to even, `Math.round`, `Math.fround`, V8's `Math.hypot`), the median by a sliding
histogram. The page's Gaussian kernel is sent as binary f64, never as JSON (serde has no round-trip float parsing).
Golden: 125 picture cases (grey and colour, 1×1 to 40×24, flat pictures, every operation and its edge settings, the
error messages) added to `analytics-golden.mjs`: **all agree, pixel for pixel** (988 of 988 cases in the file).
Command `analytics_vision_step`; a build patch has `visionSteps.ts` call `applyStepNative` where it called `applyStep`;
PrepFlow runs its picture steps in a worker, which cannot call Tauri, so there the request goes over a
`BroadcastChannel` to the frame (`host/workerNative.ts`), which asks Rust.

Sent to Rust: **median blur and bilateral blur on pictures of 500,000 pixels or more.** A picture crosses to Rust and
back at about 22 ms a megabyte (500 ms for a 3000 × 2000 photo), so only where the page is slower than that does it pay:

| One call | 1024 × 768 | 3000 × 2000 |
|---|---|---|
| Median blur, page / native | 334 ms / 105 ms | 2.6 s / 750 ms |
| Bilateral blur, page / native | about 360 ms / 120 ms | about 2.8 s / 900 ms |
| Morphology (not sent), page / native | 104 ms / 82 ms | 836 ms / 620 ms |
| Every other operation (not sent) | under 120 ms in the page | under 550 ms in the page |

The Blur step (median, size 5) through PrepFlow's step runner over 16 pictures (five 512 × 512, six 1024 × 768, two
3000 × 2000, three small): 2.8 s, with the page's pixels; the page's own `applyStep` over the same pictures 7.7 s.
In a PrepFlow worker (the path through the frame): median blur of a 2000 × 1500 picture 436 ms against 1.2 s, the
same pixels. MNIST-size pictures (28 × 28) stay in the page: reading takes 9 ms, the operation under 0.4 ms.
**Pixel-identical in the real window:** all sixteen step variants over 11 pictures (six 1024 × 768, two 3000 × 2000,
three small) and over 33 smaller ones (256 × 256 and 512 × 512), native against the page's `applyStep`.
Not ported (run in the page): contours, Hough lines and circles, local binary patterns, colour masks, grey and gamma and
other point operations (cheap in the page).

**A4 measured, not built (6 December 2026).** PrepFlow's ML steps over a million rows of five numeric columns, in the
page's code (Node 24):

| Step | 1,000,000 rows |
|---|---|
| PCA, two components | 1.1 s |
| Anomalies, Mahalanobis distance | 1.4 s |
| Association rules (250,000 baskets, 622,000 item rows) | 0.2 s |
| Cluster rows, k-means with one start | 2.9 s |
| Cluster rows, k-means with the default 20 starts | 10.8 s |
| Anomalies, isolation forest (100 trees) | 23.4 s |

Over 40 MB of numbers a call to Rust costs about a second each way (the text and picture steps above), so PCA,
Mahalanobis and the rules, which the page does in 1.5 s or less, gain nothing, as the signal functions did (A2).
The two that take longer, k-means with its restarts and the isolation forest, are the only ports that could pay, and
only on the largest tables (the work grows with the rows, so a table of 100,000 takes about a tenth of these times). They
are not built: each needs the web's random numbers and its floating-point order reproduced exactly (the isolation
forest's feature order comes from `Array.sort(() => random() - 0.5)`, whose comparison order is V8's TimSort), a golden
set, and a patch of `mlTools`. **Where the isolation forest's time goes is in the web's code, not in the language**:
each of its 100 trees shuffles all one million row numbers to keep 256 of them (`fitIsolationForest`, 100 million
random numbers); scoring is the smaller part. A partial shuffle would take it to a second or two, for the website too,
but it gives a different sample for the same seed, so it is a change of the web's results and is listed for the web
repository's owner, not made here. Explanations and error analysis (`lib/ml/explain`, `lib/ml/errors`) work on a sample
or on predictions already held by the page and were not measured.
