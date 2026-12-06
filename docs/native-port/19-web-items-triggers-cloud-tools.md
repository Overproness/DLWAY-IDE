# 19. Web items, native triggers, and tools for cloud AI providers

Written 6 December 2026, at the user's request: "build these properly" for the larger items of the 6 December report:

- the JavaScript ≠ SQL differences in PrepFlow's shared logic, and `hampel`'s per-window sorts;
- the web items left in earlier plans: [02](02-training-on-pytorch.md) B (more layers), [03](03-data-engine-and-files.md)
  step 7 (every dataset a cursor source), [04](04-prepflow-transform-formula.md) steps 4 and 7 (the SQL tier, formulas
  as SQL), [05](05-analytics-and-dashboard.md) steps 1 and 2 (the Dashboard on SQL, measures and DAX as SQL),
  [10](10-deployment.md) step 1 (an ONNX target for PyTorch runs);
- file-arrival and new-dataset-version triggers for native pipeline runs, and a run started in the Studio while the
  same pipeline runs natively;
- the agent's tools with cloud providers (today only a local Ollama model gets them).

Build [18](18-page-memory-and-fixes.md) first (the memory fix is urgent, and its step 0 syncs the web). The rules are
18's. **Delete this file when everything in it is built**, after recording measurements in `docs/mvs/spikes.md` and
decisions in `docs/mvs/decisions.md`; delete the earlier plan files whose last open items this finishes (02, 03, 04,
05 and 10 when their other steps are done too; say which in the report).

Size of the whole: **XL, several weeks.** Parts are independent except where the order table says so. Most of this is
**web code** (shared by the website and the desktop, decision N-4): edit `../DLWAY`, run the web's own tests
(`npx vitest run <files>` in `../DLWAY`, `npx tsc --noEmit`, `npx eslint <files>`), then `studio:sync -- --accept` in
the desktop and its checks. Every web change keeps the website working: test it in the web app too (`npm run dev` in
`../DLWAY`, the page at `http://localhost:3000`), not only in the desktop.

## Decisions to confirm (defaults used if the user says nothing)

| # | Question | Default (recommended) |
|---|---|---|
| D1 | How does "Sort rows" order text, in every tier (JavaScript, SQL, pandas)? | **Ignoring case first, then exactly, by Unicode code point** (`Karachi`, `KARACHI`… sorted as `karachi` first). The same in all three tiers on every machine, no ICU needed. Accented letters sort after `z` (as in DuckDB and pandas today); the browser's `localeCompare` (today's JavaScript) puts `é` next to `e` but depends on the computer's language. |
| D2 | The sum of a group whose values are all empty | **0** (JavaScript and pandas give 0 today; make SQL give 0 too) |
| D3 | Live tests of the cloud providers' tool loop | **Ask the user for keys** (Anthropic, OpenAI, Gemini) at the start of Part C; without them, test against recorded replies and the local Ollama's OpenAI-compatible endpoint only, and say so |
| D4 | 02 B, layers the browser has no layer for (group/instance/RMS norm, adaptive pooling, subtract, split, attention, transformer) | **Trainable on PyTorch, deployable through the ONNX target (Part E)**, marked "not in the browser" in the layer rail |

---

## Part S: JavaScript ≠ SQL in PrepFlow's shared logic (2 days)

Found by plan 04's parity harness (`scripts/parity/prep-sql.mjs`; `scripts/parity/prep-sql-cases.mjs`; fixture
`src-tauri/tests/fixtures/prep_sql_cases.json`). The app picks SQL or JavaScript by table size, so a person gets one or
the other for the same step.

### S1. Sum of an all-empty group (D2)

*Aggregate / Group by* `sum` where every value of a group is empty: JavaScript 0, SQL NULL. With D2: the SQL folds
(`lib/dataHub/transform/compileSql.ts` and `compileTypedSql.ts`, the aggregate step's fold) write `coalesce(sum(x), 0)`;
check the same for `count` (already 0), and list what `mean`, `min`, `max`, `median`, `std` give for an all-empty group
in each tier (expected: empty in all; fix any that differ). pandas (`lib/ml/preprocessing/pythonCodeGenerator.ts`,
`lib/dataHub/transform/codegen/pandas.ts`): `sum` with `min_count=0` (pandas' default) gives 0; check the generated
code does not pass `min_count=1`.

### S2. Sorting text (D1)

Today: JavaScript `String(a).localeCompare(String(b))` (`lib/ml/preprocessing/transforms/row/sortRows.ts`,
`compareValues`); SQL `ORDER BY col` (byte order); pandas `sort_values` (code-point order, case first). Three answers.

With D1, one definition, written once in the web as `compareText(a, b)`: compare `a.toLowerCase()` and
`b.toLowerCase()` by code point (not by UTF-16 unit: walk with `codePointAt`), then `a` and `b` by code point; numbers
and dates as today; empties where they are today (check `nulls first/last` in each tier and keep the JavaScript one).

- JavaScript: `compareValues` uses it.
- SQL fold (`foldSortRows`): `ORDER BY lower(col) [DESC], col [DESC]` (DuckDB compares UTF-8 bytes, which is code-point
  order). Check DuckDB's `lower` against JavaScript's `toLowerCase` on the fixture's non-ASCII letters and on `İ`, `ẞ`,
  `Σ`; where they differ (JavaScript's full case mapping), document the case in the step's help, or (if DuckDB's is
  simple mapping and differs on common letters) write the fold as `ORDER BY lower(col)` with an `icu`-free mapping
  table of the differing letters. Decide by what the test shows.
- pandas: `sort_values(by=[key, col], key=…)` with a temporary lower-cased column, `kind="stable"`.
- The Data Hub grid's own column sort and the Dashboard's table sort: find them (`grep -rn "localeCompare"` in
  `components/studio/dataHub`, `components/studio/dashboard`) and use the same rule where they sort data rather than
  names in a menu.

**Done when:** the parity harness has no JavaScript ≠ SQL case left (add cases: accents, `İ`, digits inside text,
mixed case ties, empties), a pandas run of the same cases agrees (run through "This computer" in the test project's
managed environment), and the Rust fixture test still passes (regenerate the fixture). Web unit tests for
`compareText`. `decisions.md`: D1 and D2 with the reason. Tell the user in the report that existing flows may sort
accented text differently than before on the website.

## Part H: `hampel` without per-window sorts (half a day)

Web `lib/signal/smooth.ts` `hampel(x, window, sigmas)`: for each sample, copies its window (cut at the ends), sorts it
for the median, then sorts the absolute deviations for the MAD. Use the sorted sliding window `medianFilter` now has
(insert the entering value, remove the leaving one, binary search, `copyWithin`; the window grows and shrinks at the
ends exactly as `hampel`'s does). The MAD from the sorted window without sorting: the deviations below the median, read
from the median outwards, increase, and so do those above it, so the k-th smallest deviation is the k-th of two sorted
sequences (a binary search over the two, O(log w)); take the two middle ones for an even count, as `median` does.
`|v − med|` is computed from the same values, so the result is the same double. NaN anywhere: keep the old path, as
`medianFilter` does.

**Done when:** a web test holds the new `hampel` to the old one (kept as `hampelBySorting` in the test or the module)
on random signals with ties, ±0, ±Infinity, windows larger than the signal and even windows, and a 1,000,000-sample
signal takes under 2 s (record the before). Vendored by the next `studio:sync`.

## Part T: native triggers, and a Studio run during a native one (3–4 days)

**Status, 6 December: T1 and T3 built and checked in the real window (decision D-30, spikes "Files that arrive with no Studio open"). T2 not built:** see D-30 for why; what it would need is below.

Plan 17 J left: "file-arrival and new-dataset-version triggers still need the Studio (Rust's watcher could start them,
but which files are new is the frame's record); a run the frame starts by hand while the native clock runs the same
plan is not stopped (the plan's lock only orders native runs)."

Read first: `src-tauri/src/domain/pipelines/{plan,run,clock}.rs`, `application/commands/pipelines.rs` (the watcher,
`pipelines_frame`, `NATIVE_RUNNING`), `src/studio/desktop/host/{nativePlans,nativePlanLowering,nativeSchedule,
nativeScheduleRules,pipelineClock}.ts`, web `lib/pipelines/types.ts` (`PipelineTriggerConfig`: `fileArrival` with
`folder`, `pattern`, `fileParameter`, `seen`; `datasetVersion` with `datasetId`, `lastVersionId`) and
`lib/pipelines/triggers.ts`, `schedule.ts` (how the web decides a trigger is due and records what it saw).

### T1. File arrival

1. **Lowering.** A plan carries the trigger: `{ kind: "fileArrival", folder, pattern, fileParameter, seen }`
   (`seen` as the frame last recorded it). A `read` step bound to the trigger's `fileParameter` (today "a setting
   bound to a run-time variable" blocks the plan) lowers to `read { fromTrigger: true, reader }` with the reader picked
   by the arriving file's extension at run time (the same table `duckdbReader` uses; Part F's readers for workbooks,
   SQLite, Arrow, NumPy). Other settings bound to run-time variables still block.
2. **Rust.** The watcher (`pipelines_watch`, notify, debounced) already sees files appear. For each plan with a
   file-arrival trigger, when the frame is not running (`frame_running()` false): list the folder (the pattern as the
   web's `filePattern.ts` matches it: port its few rules and test them against the web's cases), compare with the
   plan's `seen` plus the native record `.dlway/pipelines/<id>/native-state.json` (`seen` and the runs it made), and
   run the plan once per new file, oldest first, with the file as the `read` step's path (added to the run's
   `allowed_paths`). Record each file in the native state before the run starts, so a crash does not run it twice.
3. **Adoption** (as J5 does for schedules): when the frame loads, it reads the native state, merges the natively-seen
   files into the trigger's `seen` (the web's record), and notes the native runs in the pipeline's history ("Ran
   without the Studio: saved …"); then Rust clears the native state's `seen` entries the frame now has.
4. **While the frame runs**, the frame's own trigger logic decides, as today; Rust does nothing for these plans.

### T2. New dataset version

New versions are made by the Studio (an import, a pipeline's save, PrepFlow's "Save result"), so the frame is
usually there when one appears and fires the trigger itself. The native path covers a version made just before the
Studio closes (the frame's check is debounced), and a `project.db` changed while no frame is loaded (another window on
the same folder, if plan 01's folder lock allows one, or a copy of the folder synchronised from elsewhere).

1. Lowering: `{ kind: "datasetVersion", datasetId, lastVersionId }`, and the `read` step of that dataset lowered as
   "the newest version" (today a plan reads the version it was lowered with).
2. Rust reads the newest version of a dataset from the project's records (`.dlway/project.db`, the records layout of
   plan 01; add a read-only query in `domain/studio/records.rs`: dataset id → newest version id and its stored file),
   on the watcher's change events for `project.db` (debounced), when the frame is not running. A newer version than
   `lastVersionId` (and than the native state's) runs the plan with that version's file.
3. Adoption: the frame sets the trigger's `lastVersionId` from the native state when it loads.

### T3. A Studio run while the same pipeline runs natively, and the reverse

1. A native run holds `.dlway/pipelines/<id>/native.lock` (pid and start time). Add `pipelines_plan_busy(root, id)`:
   the lock's holder if it is alive.
2. Frame: a build patch on the web's run start (find the single entry the Run button, the scheduler, the agent's
   capability and the API use: `lib/pipelines/runs/`) asks it first; when busy: "This pipeline is running without the
   Studio (since 14:02). Wait for it, or stop it in the Jobs panel." with **Wait** (start when the lock is released)
   and **Stop it** (`jobs_cancel` of that run's job).
3. The reverse: the frame writes `.dlway/pipelines/<id>/frame.lock` (the app's pid) while it runs a pipeline and
   removes it after; the native clock, the triggers and `dlway-cli run-pipeline` (a separate process) check it and wait
   or say "DLWAY is running this pipeline now".

**Done when (real window, dev build, then once packaged):** with no Studio module open, a CSV dropped into a watched
folder runs its plan within 2 s and saves the expected file; opening the Data module then shows the run and does not
run the file again; a dataset version added while no frame is loaded runs its pipeline (a Rust test on a fixture
`project.db`; in the real window, a version saved in the Studio and the module closed at once);
pressing Run in the Studio during a native run of the same pipeline shows the sentence, and **Wait** starts it after.
Rust tests: pattern matching, the native state (crash between record and run), lock liveness. vitest: lowering of both
triggers, adoption.

## Part C: the agent's tools with cloud providers (3–5 days)

**Status, 6 December: built (decision D-31, spikes "The agent's tools on every wire"). Run for real through Ollama's `/v1` only; the three cloud endpoints are untried (no keys); Gemini's own `generateContent` format was replaced by its OpenAI-compatible endpoint.**

`src-tauri/src/domain/ai/engine/tool_loop.rs` runs the agent's tools (the IDE's `src/tool_registry.ts`, the `dlway_*`
Studio tools among them) only for a local Ollama model on its own API (`wants_tool_loop`); every other provider gets
one completion (`autonomous.rs` → `single_shot_completion` in `streaming.rs`) and never sees a tool.

1. **One loop, three wire formats.** Split `ollama_tool_loop` into the loop (turns, approvals through
   `run_in_window`, Stop, `MAX_TURNS`, the activity log, result cutting) and a `Wire` per format, each with
   `request(messages, tools) -> body`, `parse_stream(chunk) -> {text, tool_calls, done}`, `tool_result(call, text) ->
   message`:
   - **Ollama** `/api/chat` (today's code);
   - **OpenAI chat completions** (`tools` as `{type:"function", function:{name, description, parameters}}`,
     streamed `delta.tool_calls` assembled by index, results as `role:"tool"` with `tool_call_id`): OpenAI, Azure
     OpenAI (deployment URL, `api-version`), LiteLLM, DeepSeek, Groq, OpenRouter, Mistral, xAI, the "highway" family
     if it speaks this shape, and Ollama's `/v1` endpoint (today excluded);
   - **Anthropic Messages** (`tools` with `input_schema`; streamed `content_block_start` of type `tool_use` with
     `input_json_delta`; results as a user turn of `tool_result` blocks with `tool_use_id`; the system prompt in
     `system`);
   - **Gemini** `generateContent`/`streamGenerateContent` (`tools: [{functionDeclarations}]`, the schema converted
     to Gemini's OpenAPI subset: no `additionalProperties`, enums as strings; `functionCall` parts; results as
     `functionResponse` parts).
2. **Which tools.** Cloud models get the full tool set the IDE sends (not the local essential subset), with the same
   approval levels (`approval_level`, `classify_tool`), and longer results (`MAX_RESULT_CHARS` per provider: 8,000
   local, 30,000 cloud).
3. **Keys and egress.** Keys from the keychain as today (13 step 3); requests through the same client and egress
   rules as `single_shot_completion`.
4. **`wants_tool_loop`** becomes "the request has tools and runs in the foreground", for every provider with a wire.

**Tests.** Rust unit tests per wire with recorded streams (a tool call split across chunks, two calls in one turn, a
call with no arguments, an error reply, Stop mid-stream), and a loop test against a local `axum` server replaying a
two-turn conversation. **Real window:** the local Ollama through `/v1` (OpenAI wire) with `qwen2.5:7b`, a question that
needs `dlway_inventory`; the cloud providers live only with keys the user gives (D3). **Done when:** each wire's tests
pass and the agent answers with tools through at least the OpenAI wire in the real window; plan 14 step 4 updated.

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

**Done when:** with a 1,000,000-row dataset open in Data Hub, PrepFlow, Dashboard and Model Builder, the page's heap
(M1's measurement) stays under 200 MB above an empty project; every consumer's result unchanged on the test datasets.

## Part P: PrepFlow's SQL tier and formulas as SQL (plan 04 steps 4 and 7) (1–2 weeks)

Plan 04's inventory: 192 steps, 40 fold to SQL today (Transform's compiler), 70 pandas only, 82 JavaScript only; many
of the 82 are plain table operations with no folder yet.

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
   fixes, as in Part S).

**Done when:** at least the table-operation steps fold (target: tier 1 from 40 to 90+, every remaining JavaScript step
named with why it cannot fold); a 10-step SQL-tier flow over 10,000,000 rows runs on the desktop without rows entering
the page (heap measured) and gives the same file as the JavaScript run on 100,000 rows; the formula suite agrees.

## Part B: the Dashboard on SQL (plan 05 steps 1 and 2) (1–2 weeks)

The Dashboard draws "inline" datasets in JavaScript (`components/studio/dashboard/chartData.ts`, `filterEngine.ts`,
`aggregate.ts`) and "cursor" datasets through SQL (`widgetQuery.ts`, `aggregateCursor.tsx`, `queryBatching.ts`,
`resultCache.ts`).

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

## Part E: an ONNX target for PyTorch-trained runs (plan 10 step 1) (3–5 days)

The runner exports `model.onnx` when the `onnx` package is in the environment (`lib/portable/runner/python/train.py`).
Deployment already builds ONNX bundles (`lib/deploy/bundle/build.ts` `onnxModelEntry`, `importOnnx.ts`
`importedModelEntry`, the parity gate `lib/deploy/onnx/gate.ts`), but a PyTorch run reaches Deployment only as the
TF.js model rebuilt from its weights (`lib/portable/weights/tfModel.ts`).

1. Importing a run (`lib/portable/importRuns.ts`) keeps its `model.onnx` as a file of the model artifact.
2. Deployment offers, for such a model, "ONNX (exported by PyTorch)" besides TF.js; the bundle uses that file
   (`importedModelEntry`), and the parity gate compares ONNX Runtime Web's predictions with the run's own predictions
   on its held-out rows (`predictions` the runner writes, or `predict.py` run once through "This computer").
3. A layer the browser does not have (Part L, D4) makes ONNX the only target, said in the target list.
4. The desktop's "Serve on This Computer" (`domain/infer/serve.rs`) offered for the same file from Deployment
   (plan 10 step 2's rest), and `dlway_app.py` checked against the project's environment.

**Done when:** the MNIST CNN trained with PyTorch deploys with ONNX in the real window and the preview predicts
(7 and 3, as the TF.js one did); the parity gate passes; a web unit test for the import keeping `model.onnx`.

**State, 6 December (evening).** Steps 1 and 2 built and checked in the real window: `keepImportedOnnx` / `keepKnownOnnx`
(`lib/portable/importRuns.ts`), `runsWithOnnx` / `recordedAnswersFrom` (`lib/deploy/native.ts`), `deployRunOnnx`,
`RunOnnxNote.tsx` (Deployment start page, "Exported by PyTorch"), the recorded-answers check in `useOnnxImport.ts`. The
MNIST CNN run deployed from its own file: all 32 recorded rows agree, the preview answers 7 (99.9 %) and 3 (100 %), the
labels are 0–9. Web tests `__tests__/portable/importRunsOnnx.test.ts`, `__tests__/deploy/onnxRecords.test.ts`.
**Still open:** step 3 (the "ONNX only" sentence is for layers with no browser twin: it comes with Part L groups 5–6)
and step 4 (the Deployment screen's "Serve on This Computer": a host hook such as `window.__dlwayLocalServe` that the web
card calls with the file's bytes, a Rust command that takes bytes; and `dlway_app.py` run against the project's
environment).

## Part L: more layers in the portable IR (plan 02 B) (2+ weeks)

`lib/portable/ir/layerSupport.ts` lists what is portable today (dense, conv2d, pools 2D, norms, dropout, activations,
add, concatenate, LSTM/GRU/SimpleRNN) and why the rest is not. Per layer (plan 02's list), in this order:

| Group | Layers | Browser layer (TF.js) |
|---|---|---|
| 1 | `embedding` | yes |
| 2 | `conv1d`, `max_pool1d`, `avg_pool1d`, `global_max_pool2d`, `spatial_dropout1d`, `alpha_dropout` | yes |
| 3 | `depthwise_conv2d`, `separable_conv2d`, `conv2d_transpose`, `conv3d`, `conv1d_transpose` | yes (check `conv1d_transpose`) |
| 4 | `bidirectional`, `time_distributed`, `repeat_vector`, `permute`, `multiply`, `average` | yes |
| 5 | `multi_head_attention`, `self_attention`, `cross_attention`, `positional_encoding`, `transformer_encoder`, `transformer_decoder`, `feed_forward` | no real attention in the browser today |
| 6 | `group_norm`, `instance_norm`, `rms_norm`, `adaptive_avg_pool2d`, `subtract`, `split`, `mish` | no |

Each layer: an IR op and its shape rule (`lib/portable/ir/core.ts`, `shapes.ts`, `fromBuilderGraph.ts`), the PyTorch
lowering (`lower/pytorch.ts`), the weight layout (`ir/weightLayout.ts`, `weights/convert.ts`), the TF.js topology for
import and deployment (`weights/tfModel.ts`) when the browser has the layer, and an oracle case in
`__tests__/portable/oracle.ts` so `pytorchParity.test.ts` holds PyTorch's forward pass to TF.js's (1e-5) and
`weightsParity`/`roundTrip` hold the weights. Groups 5 and 6 (D4): PyTorch only; the parity test compares with a NumPy
reference of the layer instead of TF.js, the rail says "trains on PyTorch; deploys as ONNX", and the browser engine
refuses the design with that sentence.

The parity tests need Python with `torch`: `DLWAY_PYTHON` set to an environment the user allowed (the WSL
`/mnt/d/envs/pytorch` for tests run from WSL; for Windows runs, the test project's DLWAY-managed environment; never
install into `D:\DL_Frameworks\envs\pytorch` without asking).

**Done when:** each group's layers are in `PORTABLE_LAYER_TYPES` with passing parity tests; a text model
(embedding → conv1d → global pool → dense) and a small transformer encoder train on CUDA from the Model Builder in the
real window; the first deploys with TF.js, the second with ONNX (Part E).

---

## Order and size

| Order | Part | Size | Needs |
|---|---|---|---|
| 1 | H (`hampel`) | S | — |
| 2 | S (JS ≠ SQL) | S–M | D1, D2 |
| 3 | T (triggers, runs) | M | — |
| 4 | C (cloud tools) | M | D3 for live tests |
| 5 | E (ONNX target) | M | — |
| 6 | L (layers), groups 1–4, then 5–6 | L | E for groups 5–6 |
| 7 | D (cursor sources) | L | 18 Part M first |
| 8 | P (SQL tier, formulas) | L | D for flows over the limit |
| 9 | B (Dashboard on SQL) | L | P step 7 for measures; D |

H, S, T and C are independent and can be done in any order; E before L's groups 5–6; D, P and B are one track
(page memory at the source). After each part: the web's tests, `studio:sync -- --accept`, the desktop's checks
(`npm test`, `npm run typecheck`, `npm run studio:check`, `npm run studio:typecheck`, `npm run studio:test`, the Rust
tests), the real window, docs, a line in `PROGRESS.md`. At the end, one packaged release build with each part's
real-window check repeated once, then delete this file.

## Risks

- **Changing shared web logic changes the website.** Every Part S change is user-visible (sort order); say it in the
  report and in the web's changelog if it keeps one.
- **Part D, P and B are large and touch the busiest web code** (Data Hub, PrepFlow, Dashboard). Other sessions may be
  editing the same files: check `git status` in `../DLWAY` before each change, keep changes small and in separate
  files where possible.
- **Native triggers run without anyone watching.** A wrong pattern or a missed `seen` record runs a pipeline on every
  file again: the native state is written before each run, and the first run of a newly lowered file trigger only
  records what is already there (as the web does), never runs it.
- **Cloud tool loops cost money.** A runaway loop is capped by `MAX_TURNS`; show the turn count in the chat and keep
  Stop working mid-stream.
