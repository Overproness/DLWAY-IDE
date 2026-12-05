# 16 — Fitting the Studio into the IDE: what was never built

Written 4 December 2026, from the audit in [../mvs/STATUS.md](../mvs/STATUS.md). Size of the whole: **XL**. Steps are
independent unless said. Ask before changing the web repository.

## Step 1: one project, web and desktop (L) — design first

The two apps cannot read each other's records today. The desktop keeps them in `.dlway/project.db` and neither reads
nor writes `.dlway/project.json` or `dlway.json`'s project entry; only the web's code editor (not included) mirrors
that manifest, and the web keeps datasets in browser storage. Only the portable export (`dlway/`) crosses. The FYP
proposal promises reopening without conversion ([../mvs/07-proposal-alignment.md](../mvs/07-proposal-alignment.md)).

1. Write down what the web actually puts in a folder, and what each side needs from the other.
2. Decide with the user: the web learns to read `project.db`, or both write a shared set of files.
3. Build it, then run the three round-trip checks in [../mvs/40-quality-and-release.md](../mvs/40-quality-and-release.md) §3.

Do this after plan 13 step 1: anything read from a folder must be treated as someone else's.

## Step 2: the IDE sees the Studio (M)

- Studio jobs in the Jobs panel, with cancel (03 N-12).
- Explorer: "Open in Data Hub", "Prepare with PrepFlow", "Open in Model Builder", "Open in Dashboard".
- Commands: Import Data, Train on GPU, Show Jobs.
- Generated code goes to `models/<design>/` (or the module's folder) and asks before replacing a file
  (`src/application/studio/ideBridge.ts` `writeFiles` overwrites without asking today).
- A project tree (datasets, designs, runs, dashboards) if the user wants it: decision D-12 removed the side bar view.

**Done in part, 4 December.** The Studio's queued and running jobs (imports, profiling, pipeline runs) show in the
IDE's Jobs panel as "Studio: <title>" with their stage and percentage, and Stop cancels them (the frame answers
`jobs()` and `cancelJob()`, `application/studio/studioJobs.ts`). The Explorer's menu has "Open in Data Hub" on files
the Data Hub imports; the palette has "DLWAY: Import Data into the Data Hub..." (system file dialog) and "DLWAY: Train
on GPU (Model Builder)". When the Studio writes files into the project (`writeFiles`), a file that exists with other
content is replaced only after a yes. Real window: a 3M-row import listed and stopped from the panel (job
"cancelled"); the replace question kept the file on No and replaced it on Yes; unchanged content is written without
asking. Later the same day: the Explorer's menu also has "Prepare with PrepFlow", "Open in Model Builder" and "Open in
Dashboard": the file is imported as with "Open in Data Hub", and once it is a dataset of the project it becomes the
active one and the module opens on it (`importFiles(paths, then)`; the Shell tells the new dataset from earlier ones
with the same name). Real window: PrepFlow opened with the new CSV attached, Model Builder with `Dataset:
builder_test.csv`, Dashboard with it active. Not yet: generated code in `models/<design>/`; a project tree.

## Step 3: git and the editor (S to M)

[../mvs/modules/22-code-search-git.md](../mvs/modules/22-code-search-git.md): run records take the commit and "dirty"
flag from the real repository (M-CD-1); "open code" actions open IDE tabs (M-CD-2, M-CD-3).

**M-CD-1 done, 4 December.** `overrides/lib/repro/capsule/git.ts`: a run's reproducibility capsule records the
project folder's real commit, branch and dirty flag (`git_project_state`, Rust `domain/vcs/git.rs`; read-only, with
fsmonitor off and no locks, so it is safe in a folder that is not trusted). The app's own state does not make a
project dirty: `.dlway/`, and `.aim/`, `.kortex/` and `.cursor/debug.log`, which the IDE writes into an open folder
(New Project's `.gitignore` now lists them). Real window: clean repository → `dirty: false`; a change under `.dlway/`
→ still clean; a new project file → dirty; a folder without git → null.

**M-CD-2 and M-CD-3, 4 December.** No override of `workspace-store.ts` is needed: its `applyFileChanges` and
`openWorkspaceFile` send window events that the frame's editor role (`desktop/host/editorRole.ts`) answers with the
IDE's `writeFiles` and `openFile`. The modules that write code and open it (PrepFlow's Python, Fine-Tune's script,
Export Portable's files, the Builder's requirements) ask to open the file about 100 ms after the write; a write through
the IDE can take longer, and may first ask before replacing a file, so writes now run one after another and an open
waits for the writes asked for before it (a failed write says why in a toast instead of being dropped). Real window:
PrepFlow's "Python" wrote `generated/prepflow.py` and the IDE's active tab was that file with the generated code.

## Step 4: module extras (M to L)

- Deployment "Run locally" (static server for web builds; Python apps as a job with a URL) and `deploy/<name>/`.
- Model Builder: "Debug in IDE" on a GPU run; fixture tests on `iris-mlp` and `digits-cnn`. **Done 5 December
  (the debugging part):** "Debug the next run in the IDE" in the Train menu (PyTorch engine) starts the next Train's
  run in the IDE's debugger instead of as a background process: Rust prepares the run without starting it
  (`portable_run_prepare`, the device following Settings → Hardware acceleration), the frame asks the IDE through the
  bridge (`debugPython`, which offers to install debugpy only after asking), follows the run's events while the debug
  session lasts and records it (`portable_run_record`). Checked in the dev build on the MNIST CNN (CUDA, 5 epochs).
- Experiments: reveal the run's folder.
- The Projects module (recent projects, details, rename, clean-up of unused files): plan 10.
- SQLite connections (the web's engine list has no SQLite) and MySQL (a dependency with an open advisory, D-10):
  ask the user whether they are still wanted.

## Step 5: remove the duplicates (S to M)

[../mvs/30-consolidation.md](../mvs/30-consolidation.md) X-1 to X-5. The old PyTorch ML Studio waits for plan 02.

## Step 6: keep the vendored web code honest (M)

**Done in part, 4 December.** `studio-sync` records the web file behind each override (`VENDOR.json` `overridden`)
and stops when the web changes one of them, or a file a build patch edits (`PATCHED_FILES` from
`scripts/vite-studio.mjs`), until it is reviewed and run with `--accept`. It also checks the override contract: an
override must export every name the Studio imports from the web file (`export *` followed). `npm run studio:typecheck`
fails on any error beyond the three known ones in the web's `research/execution/browser.ts` and runs in CI
(`mvs.yml`). API router tests (`desktop/api/__tests__/router.test.ts`, 5) found and fixed a model name like `../etc`
passing the detail route's check. The vendored copy equals the web working tree (no file differs). Later the same day:
`scripts/check-architecture.mjs` (run by `npm test`) also checks the Studio boundary, with no baseline: IDE code
imports from `src/studio/` only the bridge (`studio/desktop/bridge.ts`) and the web's help content; the frame's host
(`src/studio/desktop/`) imports the IDE's code only from `src/infrastructure/` (checked with a file breaking each rule).
And `npm run studio:test` runs the web repository's own tests for the vendored libraries (`__tests__/{dataHub,
portable,preprocessing,builder,experiments,kaggle}`) against the code the desktop ships: from a test, `@/x` and the
web's source resolve to the override, else the vendored copy (`webTestResolver` in `scripts/vite-studio.mjs`),
packages to this repository's copies; a web module the desktop does not vendor fails its test on import instead of
loading the web's copy beside the vendored one. The web repository is only read (working folder for its fixtures,
Vitest's cache kept here). First result: **2,652 tests pass, 42 fail**, each with a reason in
`scripts/studio-test-known-failures.json`: 18 TensorFlow.js variable-name clashes in this setup, 6 for the native data
engine replacing the browser's DuckDB worker (by design), 6 tests needing unvendored web modules, 5 sql.js in Node, 4
two copies of React, 2 from uncommitted web changes, 1 that fails on the same code in the web (two Transform tools share
an icon). A new failure fails the script. `deploy` is left out: its run does not finish in this setup (not looked into
yet). Not in CI yet: the web's tests change ahead of the vendored copy (the script notes when the web is not at the
vendored commit or has uncommitted changes).

The web's parity suites (`__tests__/parity`, p00–p20, golden values on GlobalMart Mini; run once with
`DLWAY_STUDIO_TEST_SUITES=parity`): **16 of 31 files cannot load** because they need web modules the desktop does not
vendor: the semantic model (`lib/model/tableCalc`, `quickMeasures`, `autoDate`, `modelAsCode`, `aggregations`),
workbook import (`lib/dataHub/parse/importWorkbook`), PDF tables, the profile report, parameter search, partial
dependence, paginated reports, the dashboard's question answering and combine-on-import. The other 15 files: 538 tests
pass, 12 fail (9 in p13-dashboards, 2 in p15-workflow-b, 1 in p13-dashboard-document). So the web has grown features
the desktop's manifest (`src/studio/manifest.json`) does not carry yet: the next `studio:sync` should decide which
come over.

- Sync with the web (9 commits and 25 files behind on 4 December), from a clean web tree.
- `studio-sync`: record the hash of each web file an override or build patch replaces, and fail when it changes.
- Override contract tests (02 H-6); run the web's own tests for the vendored libraries (02 H-16); tests for the API
  router; include `studio:typecheck` and an architecture rule for `src/studio/` in the checks.
