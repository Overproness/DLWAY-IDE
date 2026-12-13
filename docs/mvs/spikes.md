# Spike results

Checked on 1 December 2026 with a production build, headless Chrome 100+ and the app's CSP applied as Tauri applies it (HTML pages only, script nonces filled in). **Not yet checked inside the real WebView2 window or on Linux.**

| Spike | Result | Consequence |
|---|---|---|
| S-1 WebView capabilities | WASM, module and classic workers, OPFS, IndexedDB, WebGPU (TF.js chose it) work in Chrome. Real WebView2 still to check | Check in the app window |
| S-2 DuckDB range reads over the asset protocol | Not tried | Needed for large files |
| S-3 Scoped Tailwind inside the IDE document | **No.** The IDE's global rules (`* { margin: 0; padding: 0 }`, `!important` radius rules) are outside cascade layers and beat Tailwind's layered utilities | The Studio runs in its own **same-origin iframe** (`src/studio.html`). This replaces the scoped preflight and portal container of 02 H-7. Keys the IDE owns are forwarded out of the frame |
| S-4 Jupyter Server from the WebView | Not tried | |
| S-5 Dashboard chart frames under the CSP | Failed at first: inline chart scripts blocked. Fixed with `<meta name="csp-nonce" content="__TAURI_SCRIPT_NONCE__">` in `studio.html`; Tauri fills a random nonce and the web code stamps it. D3 comes from the local copy | Done |
| S-6 OS file drag and drop | `dragDropEnabled: false` set; not tried with a real drag | Try in the app window |
| S-7 WebKitGTK | Not tried (no Linux machine in this session) | Day 7 |
| S-8 uv-managed Python | Not tried | Day 3 |

## Other findings

- **CSP**: the old policy blocked DuckDB's WebAssembly. Added `'wasm-unsafe-eval'`, `blob:`, the local Jupyter websocket and Hugging Face hosts (`src-tauri/tauri.conf.json`). TF.js evaluates code in its worker; Tauri does not send the CSP to worker scripts, so no `unsafe-eval` is needed.
- **DuckDB extensions** (Parquet, JSON, ICU) are downloaded from `extensions.duckdb.org` on first use by default. They are now copied by `npm run studio:assets` and loaded locally.
- **Workers**: three web workers are created without `{ type: "module" }`; the Vite plugin adds it.
- **The web's code editor is the code runner.** Model Builder training needs it, so `src/studio/desktop/host/Runner.tsx` takes that role (TensorFlow.js now; Python later).
- **Build memory**: `vite build` needs about 8 GB of Node heap with the Studio; the `build` script sets it.

## Real window (2 and 3 December 2026)

Checked in the real app window (WebView2, Windows 11) by driving it through its remote debugging port, with a second instance of the app that does not touch the installed one (`DLWAY_TEST_INSTANCE=1`, its own `DLWAY_HOME`). Scripts are kept out of the repository; the results:

| Check | Result |
|---|---|
| Studio frame and Tauri | **Found a real problem headless Chrome could not show.** Tauri gives the frame a bridge of its own with read-only properties, and Rust sends channel messages and events to the top window only, so callbacks registered in the frame never fired (the Studio's first plan, aliasing the parent's bridge, silently did nothing). Fixed: the frame calls the IDE window's bridge (`window.__dlwayTauri`) through shims for `@tauri-apps/api/core`, `.../event` and `plugin-dialog` (`src/studio/desktop/shims/tauri-*.ts`, `src/infrastructure/tauri/ipc.ts`). Binary messages cross windows, so `instanceof ArrayBuffer` is not used on them |
| Project files (`fsx`) | Lists the open folder, reads and stats, refuses `C:/Windows`; `.dlway/.gitignore` written |
| Data in the project | Importing the Iris sample writes its copies to `<project>/.dlway/store/projects/<id>/blobs/` |
| Downloads | A click on `<a download href="blob:">` saves to `<project>/exports/` (a second file with the same name becomes `name (2)`) instead of the WebView's download manager |
| Managed Python | Creating a venv with Python 3.12 from the Python view; an existing `.venv` is selected on its own; status bar shows `3.12.16 (.venv)`; the real `uv` download, Python install, venv, package install and run also pass as `--ignored` Rust tests |
| Studio Python | The Pyodide-compatible worker answers `ready`, output, persistent variables, `captureVar`, syntax check with line and column, tracebacks and `done`, in the project's own Python; a `.py` run through the Studio's runner writes into the project folder from its `.venv` |
| Kaggle | Key saved to, found in and deleted from the Windows Credential Manager; search returned real datasets; the key is not in page storage |
| PostgreSQL | Against PostgreSQL 16 (in WSL, reached on localhost): test, schema with primary keys, preview, count, aggregate, read query, write refused, dataset token and batch, wrong password explained; the password is not in page storage |
| AI | Settings and policy answer; a call to a closed local port and to a blocked host fail with sentences. **No model server was available, so a real completion, Research run or page reading was not checked** |
| Train on GPU | `portable_deliver_link` opens the Portable Projects panel (that needed the link hook moved out of the panel host, which is only mounted once a panel is open). **A full GPU run was not done** (PyTorch with CUDA is about 2.5 GB) |
| Crash found and fixed | A Python-view effect returned the Promise that `scrollIntoView` now returns, and React unmounted the whole IDE; the Python tab and the Studio frame now sit in the IDE's `ErrorBoundary` |
| Build | Two causes of "Duplicate transform id" / "failed to resolve @/hooks/use-theme" after a rebuild were found: a Windows drive letter in `d:` and `D:` gave one file two ids. Every id the plugin returns is now the file's real path |
| Not checked | Real OS file drag and drop onto the window; the whole flow clicked by hand by a person |

### Linux

The Rust modules (files, secrets, network, databases, Python, kernel) compile and their tests pass on Ubuntu 24.04 (57 tests, in WSL), including the kernel with the distribution's Python and the PostgreSQL integration test against a real server. The `keyring` crate builds there with its Secret Service backend and vendored D-Bus. The desktop app itself was not run on a Linux desktop. CI for both systems is `.github/workflows/mvs.yml` (not yet run on GitHub).

## Native query engine and module loading (3 December 2026)

Windows 11, 12 cores. Debug build of the app (DuckDB itself compiled optimised).

**Why modules were slow.** Under `tauri dev` the page is served unbundled: opening Data Hub alone made 1,346 requests
(48 MB) and took 5.1 s (4.0 s on a second start). A production build took 1.3 s (200 requests). In both, each first
switch to another module added about 0.35 s, most of it React holding its "Loading…" placeholder.

| Measurement | Before | After |
|---|---|---|
| Switching module, production build, headless Chrome | 345–551 ms | 34–108 ms |
| First open of Data Hub, real window under `tauri dev` | 5.1 s (headless, same server) | 0.27 s |
| First open of other modules, real window under `tauri dev` | 0.7–3.7 s (headless, same server) | 0.23–0.55 s |

**Engine, inside the app window** (1 million rows, 36 MB CSV; identical results):

| Step | Native | WebAssembly |
|---|---|---|
| Start the engine | 21 ms | 758 ms |
| Hand it an in-memory file | 765 ms | 1 ms |
| Load into a table | 248 ms | 405 ms |
| Group by (median, distinct count) | 84 ms | 215 ms |
| Sort | 15 ms | 50 ms |
| Join | 50 ms | 128 ms |
| 100,000 rows into the page | 297 ms | 231 ms |
| Write Parquet | 152 ms | 755 ms |
| Read it back | 46 ms | 4 ms |

Outside the app (Node, 2 million rows, 109 MB) the same queries were 1.8 to 11.5 times faster natively.

**Checked in the real window with the native engine:** Data Hub import, profile, dataset page, Transform with
"Apply & save" to a new version, and a Dashboard chart on that version. No engine call failed.

**Known limit:** moving file bytes between the page and Rust is slow in this debug build (about 36 MB/s writing from
the Studio frame, 54 MB/s from the IDE window, 70 MB/s reading). A release build was not measured. It affects
importing large files and files that only exist in memory; files already in the project are copied by Rust directly.
The 512 MB limit on opening one file in the page is unchanged.

## Every module, and the packaged app (3 December 2026)

**Real window, `tauri dev` style, native engine:** Data Hub (import, profile, preview, integrity check, Transform
with a new version, bundle export to the project), Connections (2 Dec), PrepFlow (step, run, save as version),
Pipelines (export-to-folder run, file written), Model Builder (train a small model), Experiments (lists the run),
Dashboard (chart), Deployment (build, preview, a prediction), Fine-Tune (continue the model). Research opens; it
needs a model server for more. No engine call failed.

**Two faults that only some builds show, both fixed:**

1. **A packaged app could not write files.** The security policy did not list Tauri's IPC address, so Tauri fell back
   to sending data as JSON and every raw write was refused ("A write must send raw bytes"). `tauri dev` applies no
   policy, so it never showed. Fix: `ipc: http://ipc.localhost` in `connect-src` (`tauri.conf.json`).
2. **Deployment could not build its page** in any build: `deploy-runtime/` and the pinned TensorFlow.js and ONNX
   Runtime were never copied. Fix: `src/studio/manifest.json` and `scripts/studio-assets.mjs`.

**Checked in a packaged build** (assets embedded, policy enforced, debug profile): project open, CSV import and
profile, Transform "Apply & save" on the native engine, model training, deployment preview. No policy violation.
Not checked packaged: Python runs, Kaggle, databases, AI. Test the packaged app before the demo, not only
`tauri dev`.

**Where a project's things are kept:** dataset and model files and exports are in the project folder; the records
that list them (datasets, versions, models, runs, dashboards, pipelines) are in the app's browser storage. A folder
copied to another computer, or opened by a differently built app, shows none of them. A bundle export carries a
dataset across.

## Train on GPU, end to end (3 December 2026)

Packaged build, project set to an existing conda environment (PyTorch 2.5.1, CUDA 12.4, RTX 3050 6 GB): Model Builder
**Scale to GPU** → **Write and open Desktop** wrote the portable project (19 files) and opened Portable Projects; the
run trained on `cuda`, 10 of 10 epochs in 2 s, and appeared in the Model Builder's Runs tab as a CUDA run. The data
was synthetic, so its accuracy means nothing. Not tried: DLWAY's own **Install the packages** button (a 2.5 GB
download).

**Found on the way:** the Python view listed no conda environment when Anaconda is neither on PATH nor in a standard
folder. Discovery now also reads `~/.conda/environments.txt` (`domain/pyenv/discover.rs`).

## File drag and drop, and records in the folder (3 December 2026)

**Drag and drop** (packaged build, real files from disk through DevTools drag events): Data Hub imports one file,
several, a zip (unpacked) and a folder with a subfolder; the chat box attaches a file. The Explorer and the editor area
do nothing (not built). Two faults fixed: dropping a folder from a protected place (AppData and the like) showed the
browser engine's "can't open this folder because it contains system files" dialog (the Studio no longer asks the engine
for native handles), and an unclaimed drop is now refused so it can never replace the app.

**Records in the folder** (packaged build): the project's `.dlway/project.db` (414 KB: 11 datasets, 12 versions, 32
assets) is listed again with an empty browser profile and from a copied folder, with rows previewing from the folder's
files; switching folders shows each folder's own data. No secret was found in the file.

## Safety, AI keys, "This computer" (4 December 2026)

Test instance (`scripts/real/README.md`): debug build with the test identifier, Vite on 5199, its own `DLWAY_HOME`,
driven over CDP on 9333. Machine: Windows 11, RTX 3050 6 GB laptop, Python 3.11.9 (torch 2.7.1+cpu, numpy, matplotlib).

| Check | Result |
|---|---|
| Untrusted folder with a Python selection: `kernel_start`, `pyenv_run`, `jupyter_start` | Refused with the trust message; the interpreter's version was not asked (`pyenv_env_current` gives the path with an empty version) |
| Trust banner → Rust's dialog → Enter | Trusted; `workspace-trust-changed` event; banner gone; `trusted-folders.json` holds `d:/dlway-claude-proj-a` |
| Foreign folder: own folder C, away to A and back | Trust mark kept |
| Copy of C opened as D | Code step trust removed (draft and revision), schedule off when it was on; the notice shows after the Studio reloads with the copy's records |
| Key saved from Settings (`save_api_key`) | In the keychain (`dlway.ai.anthropic`); `get_api_keys` gives `••••••••7890`; no page storage value contains it |
| Studio AI connections from the IDE | `studio:ai:v2` got `ide-ollama` and `ide-anthropic`, the agent's model active |
| Studio AI test route with the stored key | The request reached Anthropic (401 for the fake key): the key was added by Rust; without a key, a clear message; Ollama path reaches 127.0.0.1 (no server running here) |
| "Set up a provider" | Opens Settings at Models & API Keys |
| Hardware acceleration page | RTX 3050 6 GB, driver 610.91; project's PyTorch 2.7.1+cpu (CPU build); training CPU, with advice to install the CUDA build |
| "This computer" | Studio's Jupyter client connected by itself ("This computer · Python 3.11.9 (Python)"); a run printed the project folder, numpy 2.4.4, a matplotlib figure as PNG and `42`; PrepFlow's runtime list shows "Jupyter · Python" |
| Kernel with numpy on Windows | **Was hanging** (a thread reading the stdin pipe blocks every subprocess start on Windows); fixed in `kernel.py`, regression test `code_that_starts_a_subprocess_does_not_hang` |
| Engine comparison runner (`node scripts/parity/engine.mjs`) | 23 of 23 identical or known (`INTERVAL`) |

Rust: `cargo test --lib -- domain::pyenv domain::studio domain::workspace::trust domain::services::ai_keys` 90 passed, 6
ignored (debug build, Windows). `npm test` 711 passed.

## Release build: IPC and the native engine (4 December 2026)

Release build with the test identifier (`cargo build --release --features tauri/custom-protocol`, `npm run build`),
own `DLWAY_HOME`, same machine. Scripts: `scripts/bench/real-ipc.mjs`, `scripts/bench/real-engine-native.mjs` (new: it
imports no source module, so it runs against a packaged build too).

| Measure | Release | Debug dev build (3–4 Dec) |
|---|---|---|
| IPC transport | custom protocol (`http://ipc.localhost`) | postMessage |
| Write 32 MB (4 × 8 MB `fsx_write`) | 642 ms (≈ 50 MB/s) | 37–39 MB/s |
| Read 32 MB (`fsx_read`) | 368 ms (≈ 87 MB/s) | — |
| 1M-row CSV (36 MB) written into the engine folder | 714 ms | — |
| Load into a table / group by / sort / join | 144 / 64 / 10 / 36 ms | 3 Dec suite: same order of size |
| 100,000 rows back to the page (4.3 MB Arrow) | 80 ms | — |
| Parquet write of the table | 98 ms | — |

Decision for plan 03 step 3: the realm copy is not the cost, and IPC tops out near 50 MB/s for writes even in release.
Removing the copy or a `dlway-data://` stream would not change the outcome for large files; reading them **by path in
Rust** (step 2: the hashed copy into the store, the engine reading the file itself) does, and is the way forward. Step 3
stays closed at "a view, no copy".

## Linux desktop, first run (spike S-7, 4 December 2026)

The app built for Linux in WSL (Ubuntu, `cargo build --features tauri/custom-protocol`, front end embedded; 16.5 min
from clean, no compile error) and ran on WSLg with WebKitGTK 2.52.6.

| Check | Result |
|---|---|
| Window paints (DMA-BUF and compositing switched off in `main.rs` on Linux) | Yes: title bar, activity bar, explorer, chat panel |
| First-run setup, restricted-mode banner for an untrusted folder | Shown as on Windows |
| Studio frame (scoped styles, module workers) | Data Hub renders; the Iris sample imports and previews |
| Native DuckDB engine | "Profile dataset" profiled Iris (histograms, statistics, correlations, a duplicate-rows finding) |
| PTY terminal | Bash prompt in the bottom panel |
| Clipboard | Wayland data-control missing in WSLg; falls back to X11 (log warning only) |
| Not checked | TF.js WebGL training, GTK file dialogs, OPFS, a GPU run |

## Start-up and import budgets (Q-4, 4 December 2026)

Release build of 4 December, RTX 3050 laptop, `scripts/bench/startup.mjs`, three runs in a row (each a new process):

| Run | Start to workbench | First module (Data Hub) | Memory, Data Hub open | 1M-row CSV import | Memory after import |
|---|---|---|---|---|---|
| 1 | 3.00 s | 0.55 s | 841 MB | 1.10 s | 1,004 MB |
| 2 | 2.69 s | 0.83 s | 1,481 MB | 3.34 s | 929 MB |
| 3 | 2.82 s | 0.54 s | 921 MB | 4.09 s | 957 MB |

Memory is the working set of `dlway.exe` and every WebView2 process under it. The import grows slower with each run
because every run adds another 1M-row dataset to the same WebView storage (the Studio's datasets live there, not under
`DLWAY_HOME`). The first attempts timed out because the script looked for the file's name, which an earlier run's
row already showed; each run now imports a copy with a name of its own.

## Training engines: TF.js in the window, PyTorch CUDA, PyTorch CPU (4 December 2026)

`scripts/bench/train-engines.mjs`, five runs of each, in the dev test instance on the RTX 3050 laptop: Model Builder's
iris MLP (4 → 16 relu → 3 softmax, 131 parameters, 10 epochs, 150 rows) trained with Train on each engine. Per epoch is
the time between the first and the last epoch report (start-up left out); wall is from Train to the end of the run;
"runner" is `durationMs` from the run's `run.json`. Medians:

| Engine | Per epoch | Wall | Runner | Val accuracy |
|---|---|---|---|---|
| TF.js in the window (it chose **WebGPU**, not WebGL) | 36 ms | 0.50 s | — | 0.33 |
| PyTorch, CUDA (RTX 3050 6 GB Laptop) | 25 ms | 7.1 s | 2.2 s | 0.50 |
| PyTorch, CPU | 9 ms | 6.3 s | 1.5 s | 0.33 |

CUDA ÷ TF.js: **0.70 per epoch** (the proposal's target is ≤ 0.70) but **14× on wall-clock**: for a model this small the
PyTorch run is all overhead (writing the project, starting Python and CUDA: about 5 s before the first epoch), and the
CPU beats the GPU. The wall time of the PyTorch runs grew from run to run (5.9 → 11.5 s for CUDA), as each Train writes
the project again and imports the run. The comparison the proposal means needs a workload where the arithmetic
dominates: the MNIST CNN template (plan 02 step 6) is not built yet. Validation accuracy after 10 epochs varies a lot
with the seed (each run takes a new one), so it says nothing about the engines here. The Builder's data check asked
before each run (one validation row also in training); the script answers "Train anyway".

## Training on MNIST: TF.js in the window, PyTorch CUDA, PyTorch CPU (5 December 2026)

The workload the comparison needs (the iris run above is all start-up): Model Builder's "Simple CNN (MNIST)" template
(two conv layers, 421,642 parameters) on 10,000 MNIST pictures (28 × 28, imported as one image dataset from a zip made
by `scripts/bench/mnist-images.py`), 5 epochs, batch 64, three runs of each engine with `scripts/bench/train-engines.mjs`
in the dev test instance. Medians:

| Engine | Per epoch | Wall (Train to the end) | Runner |
|---|---|---|---|
| TF.js in the window (WebGPU, on the laptop's **Intel Iris Xe**: the browser picks the low-power adapter) | 41.5 s | 211 s | — |
| PyTorch, CUDA (RTX 3050 6 GB Laptop) | **0.80 s** | 122 s | 11.6 s |
| PyTorch, CPU | 2.3 s | 128 s | 18.7 s |

CUDA ÷ TF.js: **0.019 per epoch** (52 times faster) and **0.58 on wall-clock**, both under the proposal's 0.70. Training
accuracy of the PyTorch runs after 5 epochs about 0.97. The PyTorch wall time is mostly writing the design and its 10,000 pictures into
the project folder through the page (about 106 s of the 122 s); the runner itself takes 12 s. Found on the way:

- TF.js could not train on an image dataset in DLWAY at all ("NotFoundError: A requested file or directory could not
  be found"): the web's TF.js worker reads pictures from the browser's private file system, and the desktop keeps a
  project's files in its folder. Fixed with a desktop worker (`src/public/studio-tfjs-worker.js`) that reads the
  project's store through the asset protocol, told where it is by the frame (`host/workerStore.ts`, a BroadcastChannel).
- Writing the run took 389 s before (planning the write twice, and Rust asked about every folder on the way to each of
  10,000 files); 120 s after (a short-lived cache of folders seen in `handles.ts`, the store folder prepared once, one
  write plan). A native export of an image dataset (Rust copying the store's files) would take the rest away.
- Importing the 10,000 pictures took 5 min 20 s (before the folder cache; see "Importing 10,000 small pictures").

## Deployment bundle of a 100 MB model in the page (plan 10 step 3, 4 December 2026)

Real window (dev test instance), the Deployment code's own functions on 25 million float32 weights (100 MB): SHA-256
(`bundle/files.ts`) **85 ms**; zipping it with an index page (`bundle/zip.ts`) **210 ms** (95 MB); turning the weights
into the artifact's base64 **2.3 s**; quantising to float16 **2.5 s**, to uint8 **1.2 s** (`quantize.ts`). Everything
stays far under the plan's 10 s threshold, so bundle building is not ported to Rust.

## A 2 GB CSV in the Data Hub (plan 03 step 2, 5 December 2026)

56 million rows (the 1M-row test file 56 times), dev test instance. Before the fix the app itself ended (Tauri's asset
protocol read the whole file into one buffer; Windows: out of memory, `0xe0000008`). After it (byte ranges):
`getFile()` 48 s; the Data Hub's import: indexing ~50 s, parsing ~70 s, then "Invalid string length" while storing:
the row index of 56 million offsets as one JSON text is longer than JavaScript allows. The in-page import has a hard
ceiling near 45 million rows; only a native import removes it. With the native conversion to Parquet
(`engine_convert_parquet`) the same file was in the Data Hub in 15 s (138 MB of Parquet; the Data Hub shows its
first 100,000 rows and keeps the whole file).

Dropped files (plan 03 step 2b, same day): with the path asked of WebView2 for each dropped or chosen file, a dropped
659 MB CSV of 45 million rows was converted natively and in the Data Hub in 4 s; a dropped 37 MB CSV went into the
project store by Rust's hashed copy, not the page's write.

## Importing 10,000 small pictures (5 December 2026)

MNIST: a zip of 10,000 PNGs of 28 × 28 pixels (3.4 MB, folders `0` to `9`) opened in the Data Hub from the IDE (dev
test instance): one image dataset of 10,000 rows in **5 min 20 s**, about 30 pictures a second, slower towards the
end (the last 350 took 70 s). Each picture is stored and its size read one by one from the page. A native import of
an archive of pictures (Rust unpacks, hashes and writes the store records in one call) would remove this; not built.

A second zip of 10,000 other pictures into the same project, after a restart, ran at **3 pictures a second** (570 in
4.5 minutes; stopped there). IPC answered in 1.6 ms, so not the cause. The cause: while anything is being written,
the desktop saves the project's records for the Web Studio (`.dlway/records.json`, `platform/records/index.ts`
`saveForWeb`, through the web's `lib/projectFolder/records.ts` `writeFolderRecords`) at least every 5 seconds, and
with 13,047 rows (12,793 of them stored files from the first zip) one save took **19–20 s** of the page's time
(read every row back from IndexedDB, encode and hash each one in turn, sort, write 9 MB). So the saves run back to
back, and every project with many stored files gets slower the more it holds. The page's heap was 1.2 GB before a
collection, 129 MB after. This is the web ⇄ desktop folder sync that is still being written (plan 16 step 1, the
web's `lib/projectFolder` is uncommitted there), so it is reported, not changed: a save of only the rows that changed,
or saving for the Web Studio when the folder is closed or the app is idle, would remove it.

**Changed, same day (afternoon).** The waits between saves now stretch with the cost of the last save
(`platform/records/index.ts`): at least twice its time without writes, at most ten times its time while writes go on,
and one save at a time, so saving takes about a tenth of the time whatever the project holds. The folder still gets
every change when writes pause, at the latest after that wait, and when the window closes. Same machine, same project
(13,092 rows, a save took 3.6 s this time): the 10,000-picture zip went from **about 1 picture a second** (520 in
5 minutes, then stopped) to **10,000 in 2 min 46 s to 3 min 56 s** (two imports, about 45–60 a second). Saving only
the rows that changed would still be better; that is the web's `writeFolderRecords` (now changeable, not done).

**A re-import that stored nothing.** That project folder had been deleted and made again while the app kept the
project's records, so the store's rows named files that were gone; importing the same pictures matched them by hash
and stored nothing, and training said "The image … is not in this project's storage any more" for ever. Fixed in the
web (`lib/dataHub/storage/opfs.ts` `putBlob`): when a matching row's file is missing, the file just written takes its
place (web test in `__tests__/dataHub/storage/opfs.test.ts`). The same happens in a browser that cleared the site's
files but not its database. After the fix the import wrote 10,003 files and the MNIST CNN trained.

## GPU memory before and during a run (5 December 2026)

The user's VRAM check (docs/native-port/02, "VRAM check"). RTX 3050 6 GB laptop GPU, "Simple CNN (MNIST)" design with
an Output layer on `label`, 10,000 pictures, dev test instance.

- **The Builder's budget** is the card's: nvidia-smi said 5.56 GB free of 6.0 GB, so a run may use 5.28 GB (the
  out-of-memory guard's 95 %), where the web assumed half of what the browser reports for the device.
- **Measure GPU memory** (Train menu, then Train): one unmeasured step, then one step at each size. Design at 64:
  batch 16 73 MB, 32 83 MB, 64 96 MB, 128 123 MB, 256 175 MB, 512 282 MB. Offered "Use 512"; pressing it set the
  design's batch size to 512. With the design at 512: 512 283 MB (23 ms a step), 1,024 494 MB (39 ms), 2,048 915 MB
  (78 ms), 4,096 1.7 GB (130–144 ms): all fit, but 1,024 and up leave fewer than ten steps an epoch on 10,000 rows, so
  it said "keep 512" and offered nothing. The probe itself took about 10 s; preparing and writing the run's files
  before it took about 2 minutes (the same as Train: 10,020 files, nearly all unchanged).
- **A normal run** at batch 64 reported 70 MB at its first step of 4.8 GB and offered "Use 512" (the largest power of
  two leaving ten steps an epoch); 5 epochs, accuracy 0.97.
- Before the probe took its unmeasured first step, the first size measured included CUDA's start-up (1,079 ms for
  batch 16), and `time.monotonic` on Windows counts in 15.6 ms steps (steps read 15, 31, 32 ms); both fixed.

## The agent and the Studio's AI on a local Ollama (5 December 2026)

Ollama from `D:\dlway-scratch\ollama` (qwen2.5:7b, 4.7 GB, and qwen3.5:9b, 6.6 GB), RTX 3050 6 GB laptop GPU, dev test
instance on the test project (23 datasets, 177 assets).

- **The agent had no tools.** `autonomous_loop` had become a single completion: the IDE sent its tool schemas and Rust
  dropped them, so qwen3.5:9b wrote a call as JSON text and qwen2.5:7b said it had run tools it never saw. Now a local
  Ollama model gets a tool loop (`engine/tool_loop.rs`, decision D-22): 14 `dlway_*` and the essential IDE tools,
  `num_ctx` set from the request's size (7.9k prompt tokens at the first turn, a 16K or 24K window).
- **qwen2.5:7b**, "List this DLWAY project's datasets by name, then tell me how many rows and columns mnist10k has":
  `dlway_inventory`, then `dlway_profile_dataset` on mnist10k; right answer (10,000 rows, 8 columns, each column
  described) in 51 s. "What is on this project's dashboard?": `dlway_open`, `dlway_read_dashboard`, a correct list of
  the widgets in 50 s.
- **qwen3.5:9b** (does not fit the card, partly on the CPU), the same question: the inventory, three profiles (one
  failed: a picture dataset has no DuckDB reader) and two `bash` calls that only printed its notes; a correct table of
  all 23 datasets in 236 s.
- **Approvals.** Ask mode (YOLO off): `file_write` brought up the tool-permission dialog ("caution"); Deny left no file
  and the model was told; Allow wrote it, 14 s in all. Planning mode refused the write without asking and the model
  said what it would do instead.
- **Found on the way and fixed:** the inventory was empty for a minute after start (the Studio frame remembers the
  last project id before the folder's records are loaded; the tools now wait for the folder); 177 assets as JSON did
  not fit a local window (now lines grouped by kind, a third of the size); models gave `dlway_profile_dataset` a
  version id or a dataset's name (both are read now); a call wrapped twice (`{"tool", "arguments"}` as the
  arguments) and `path` for `file_path` (fitted to the schema); the same call written twice as text; the "Loading the
  model" note stayed in front of short replies; the reply's last token appeared twice.
- **Research** with qwen2.5:7b on a one-page PDF (an Iris MLP paper written for the test): 6 requests, 6,323 tokens,
  about 25 s; one experiment, Iris, Dense 16 → ReLU → Dense → softmax, the three reported numbers (96.7 %, 93.3 %,
  0.966) each with its quote; three values were left out because the quoted line did not hold them. Two desktop bugs
  stopped it first: Research opened right after start said `LOCK_LOST` (it settled old runs before the tab held the
  project's write lock; web fix in `useResearch.ts`), and every PDF waited forever (the IDE bundles pdf.js 6.5.438 but
  served only the web's 6.3.289 worker; `studio-assets.mjs` now copies the IDE's own).
- The Model Builder's AI bar answered through Ollama earlier the same day ("QWEN3.5:9B PROPOSES … Dense 1: units 128 →
  64 · Dropout: rate 0.5 → 0.3").

## The add-ons after the PyTorch ML Studio went (5 December 2026)

Decision D-23. Dev build on Windows, test project with an MNIST CNN (28 × 28 × 1, 10 classes) designed in the Model
Builder, the project's `.venv` (Python 3.12) given torch 2.15.0+cpu, onnx 1.23.2, onnxruntime 1.32.0.

- **Registry migration**: a version 3 registry holding `pytorch-studio` and five add-ons loads as version 4 with the
  five; the catalog served is version 7 without `pytorch-studio`. `ml_studio_init`, `pytorch_detect`, `mlbuild_list`
  and `automl_read_native_hpo_results` answer "not found".
- **MLOps Pipelines, one "Train (Model Builder)" step on cpu**: the step started the design's runner, waited for its
  process and passed; the run took 17.8 s (5 epochs) and left `model.onnx`, which `portable_runs` now reports.
- **Model Serving, native server on that run**: the run list offers it ("acc 0.970"); Package wrote `serve.py` and
  `requirements.txt`; Start ran it with the project's Python and the panel showed it healthy (2 ms). `/predict` with
  two of the run's own sample rows sent flat (784 numbers each) gave the run's `sample_predictions.json` answers to
  within 1.2e-7 (same argmax, 5 and 0); a body without `inputs` is a 400 that says what to send; `GET /` describes the
  model's input `[null, 28, 28, 1]`. The first try failed on rank (flat rows into a 4-D input): `serve.py` now gives
  flat rows the model's fixed shape.
- **Found on the way**: the module job runner accepted only bare program names, and every panel passed the detected
  Python's full path, so no add-on's Python job (AutoML, Serving, Pipelines' python steps) could start; a full path to
  a `python`/`python3` file is now accepted.

## MySQL and SQLite connections (5 December 2026)

Decision D-24. Dev build on Windows; MySQL 8.4.13 and PostgreSQL 17.12 in throwaway Docker containers on 127.0.0.1
(removed afterwards); a SQLite file of 50 customers and 1,200 orders with a view. Every step went through the Studio's
own `/api/studio/database/*` routes in the real window; the SQLite form, table browser, live import and SQL panel were
also driven by clicks.

- **Test**: SQLite "Opened shop.sqlite with SQLite 3.51.3: 3 tables" in 4 ms; MySQL "Connected to MySQL 8.4.13" in
  54–57 ms (a new pool each test); PostgreSQL 34 ms. A wrong MySQL password says "The database refused the user name or
  password."; a missing SQLite file "There is no file at that path."; MongoDB "…not available in DLWAY Desktop yet.
  PostgreSQL, MySQL and SQLite are."
- **Schema**: MySQL lists every database but the server's own, with InnoDB's row estimates and primary keys, including a
  table named ``odd `name``, which previews; SQLite lists tables and views in `main` with primary keys, and a column
  with no declared type shows as "any".
- **Reads**: preview, `count` (SQLite 1,200 exact; MySQL 4 from `table_rows`), aggregate (sum by customer; SQLite 50
  groups, MySQL 3), a query ending in a `--` comment (it is now wrapped on a new line, for PostgreSQL too), dataset
  batches with offsets. A first preview now reports the table's row count, so a live import of the SQLite table says
  1,200 rows instead of the 200 it previewed. The SQL panel ran a join with `GROUP BY` on the file in 1 ms.
- **Values**: MySQL `DECIMAL` and dates come back as numbers and text, `JSON` as JSON, bytes as `\x00ff` (MySQL's JSON
  writes them as `base64:type15:AP8=`; they are now shown as PostgreSQL and SQLite show them).
- **Refused**: `delete from orders` and session SQL are refused with a sentence on all three; MySQL `INTO OUTFILE` is
  refused; on SQLite a `WITH … DELETE … RETURNING` that gets past the text check fails on the read-only file, and the
  file still holds every row (unit test). A recursive query that never ends is stopped at the time limit.
- **Secrets**: a MySQL connection string is kept only in the keychain (the stored profiles hold no password); a
  profile saved earlier with its PostgreSQL connection string in page storage was moved to the keychain on the next
  start and still connected.
- **Found on the way**: deleting or editing a connection that had been used **crashed the app** ("there is no reactor
  running": `db_forget` ran on the main thread and `tokio::spawn` panicked, and the release profile aborts on a
  panic). It is an async command now and `forget` only spawns when it is on the runtime (regression test). The desktop
  also ignored session SQL silently; it now says it is not supported.
- **Build**: `sqlx`'s `mysql` feature adds `sqlx-mysql` and `rsa` (+2 min on a clean dev build). It did not compile at
  first: the `[patch.crates-io]` of `rand` to its git tag 0.8.5 brings an unreleased `rand_core` whose `CryptoRngCore`
  lacks the `CryptoRng` bound, and `rsa` needs it; patching `rand_core` the same way failed the same way, so the `rand`
  patch is gone (the registry `rand` 0.8.5 is the same code; cargo test 939 passed).

## Tune, SHAP and LoRA on the desktop's Python (5 December 2026)

Dev build on Windows; the test project's DLWAY-managed `.venv` (Python 3.12, torch 2.15.0+cpu); the web code ran
unchanged in the Studio frame, its "Pyodide worker" answered by the desktop's kernel in that `.venv`. Packages the
code asked for were installed into the `.venv` by the worker.

- **Tune with Optuna**: `createOptunaSampler` installed optuna 3.6.1 and alembic 1.13.3, created the study and ran 12
  ask/tell trials on a space with a conditional setting (`y` only when `k` is "b", which held in every trial). Setup
  5.3 s the first time, the 12 trials 54 ms.
- **Python SHAP**: a RandomForest fitted in the kernel was listed with its features and classes; `explainWithPythonShap`
  installed shap and explained 20 rows with 10 background rows in 9 s. Mean |SHAP|: `a` 0.294, `b` 0.159, `noise`
  0.029, matching the label rule (2a + b > 0).
- **LoRA fine-tune** through the Fine-Tune module's kernel job (`lib/fineTune/kernel`): preflight saw transformers
  4.57.6, peft 0.22.0, datasets 5.0.1, accelerate 1.16.0 and the RTX 3050; a LoRA run of
  `hf-internal-testing/tiny-random-DistilBertForSequenceClassification` on 48 rows (2 epochs, r 4) ran as its own
  process, reported its steps and epochs, finished, and its adapter came back (`adapter_model.safetensors` 17.9 KB with
  its config and tokenizer files) in 23 s from start. (Accuracy stays at 0.5: the model is random, the point was the
  path.)

## Workbooks, SQLite, Arrow and NumPy files read natively (6 December 2026)

Dev build on Windows (Rust dev profile with the reader crates optimised), the test project; docs/native-port/17 Part F.
The page parses these formats in memory and stops at 16 MB and 200,000 rows; the native reader writes the page's own
table to Parquet (46 golden cases equal, cell for cell) and the engine reads it by path.

| File | Rows × columns | Import (convert + hand over) | Profile over the whole table | PrepFlow |
|---|---|---|---|---|
| `big-1m.xlsx`, 38 MB | 1,000,000 × 8 | 17 s (22 s on the first run) | 0.3 s, 1,000,000 rows | 1,000,000 rows |
| `big-orders.sqlite`, 19 MB | 600,000 × 5 | 3.1 s | 0.2 s | 600,000 rows |
| `big-grid.npy`, 24 MB | 1,000,000 × 3 | 3.6 s | 0.3 s | 1,000,000 rows |
| `iris.xlsx`, 39 KB | 150 × 5 | the page's reader, as before | in the page | 150 rows |

- Reading alone, in the test profile: the 1M-row workbook in ~24 s, 29 s with the Parquet written (4.9 MB). Most of
  that is the dev profile: generic code is compiled into the `dlway` crate, which is not optimised.
- **Packaged release build** (convert command only, the same files, Windows, 6 December): the 1M-row workbook 10.9 s
  and 11.3 s on the second run, SQLite 2.3 s, NumPy 3.1 s (dev profile: 17 s, 3.1 s, 3.6 s). The workbook is the
  slow one because calamine decodes 1M rows of XML; the release profile gains most there. The packaged app needs the
  folder allowed first (`fsx_allow`, which the IDE calls when a project opens); a file outside it is refused.
- The table readers (a store file past the limits with no Parquet copy): SQLite 2.9 s, NumPy 4.0 s, the workbook 18 s;
  once a session per file.
- Before: the page's import of a Parquet file past 100,000 rows kept only those rows for profiling and PrepFlow; such
  a file is now kept whole (the same build patches), which also covers plan 03's large CSV conversions.
- Found on the way: calamine skips .xlsb compact cell records without a word (such a workbook is refused natively and
  left to the page); the compound-file crate refuses .xls files SheetJS writes (their allocation table is padded with
  end-of-chain marks; mended in memory); calamine drops an .xls sheet's declared range (read from the BIFF stream).

## Pipelines run by their native plans (6 December 2026)

docs/native-port/17 J2–J3. Dev build of the test instance, Windows 11, test project `D:/dlway-claude-proj-a`. The
same published pipeline run in the Studio frame (`startRun`, until the run ends) and by its plan (`pipelines_plan_run`,
until the files are written). Output compared byte for byte.

| Pipeline | Frame | Native | Output |
|---|---|---|---|
| Export a cleaned dataset: 5,000-row CSV, recipe (keep rows, upper-case a column), save as CSV | 7,150 ms | 117 ms | identical bytes (4,995 rows) |
| Export a dataset: 5,000-row CSV saved as CSV (copied as stored) | 284 ms | 53 ms | identical bytes |
| Export a dataset: 150-row workbook saved as CSV | 308 ms | 145 ms | identical bytes |
| Export a dataset: 600,000-row Parquet saved as CSV | refused at 200,000 rows | 123 ms (15 MB) | native only |

On a schedule with no Studio frame (J5, same build): a 1-minute interval ran by the native clock 1.8 s before each due
time (the 2-second slack), and three times missed while DLWAY was closed made one run 21 s after the restart (the clock
waits 20 s for a Studio module to open). The handover to the Studio when the Data module opened: the trigger adopted
within the scheduler's first pass (5 s), and the next time ran once, in the Studio.

## The text and picture steps over large inputs, native against the page (6 December 2026)

docs/native-port/17 A3 and A5. Windows 11, the test project; **release-profile Rust** with the front end served by Vite
(the packaged build cannot import the web's modules from a script), the page's time being the web's own step in the same
window. 1,000,000 synthetic English reviews (4 to 13 words a sentence, one to three sentences; 3% in German, French,
Spanish, Italian or Russian; 5,026 empty), a fresh renderer for each page run.

| Step | Page | Native | Faster |
|---|---|---|---|
| Text Tokens, English stop words, stems | 36.2 s | 6.4 s | 5.6× |
| Text Tokens | 33.0 s | 7.3 s | 4.5× |
| Detect Language | 11.8 s | 4.4 s | 2.7× |
| Extract Keywords, word pairs | 36.1 s | 5.9 s | 6.1× |
| Extract Keywords, word–class chi-squared | renderer out of memory | 6.4 s | |
| Score Sentiment | 4.9 s | 4.4 s | 1.1× (not routed) |
| Extract Keywords, RAKE per row | 4.6 s | 5.2 s | 0.9× (not routed) |
| Extract Keywords, RAKE over the whole column | 3.9 s | 7.4 s | 0.5× (not routed) |
| Topic Model, 100,000 English rows | 9.7 s | 5.0 s | 1.9× |
| Topic Model, 20,000 English rows | 1.6 s | 2.4 s | 0.7× (below the 50,000 limit) |

Native Text Tokens over 200,000 rows: 1.8 s against 8.6 s (4.8×); the same step over 1,000,000 rows is value for value
the page's. The page's own run of a step over 1,000,000 reviews took the renderer to 10 GB; a second one in the same
session ended it (twice); the native steps, which build the same columns, did not.

Where 100 MB of texts spend their time (`analytics_text_rows`, the same call repeated): building the body 0.35 s;
the call with nothing to do 1.5 s (the body crossing Tauri's IPC and Rust splitting it: about 15 ms a megabyte); the
kernel on top of that 1.1 s (`sentences`), 1.7 s (`scoreSentiment`), 1.8 s (`detectLanguage`), 1.9 s (`cleanTokens`
with stems), 2.0 s (`rake`); reading the answer 0.05 s. So a kernel under about 4 s in the page cannot gain by going.
The first call after the app starts sometimes waited 6 s (in about half of the runs, not in the others, whatever the
delay after the start); not traced.

Pictures (`analytics_vision_step`, the same call repeated, no work but the operation):

| Operation | 1024 × 768 (3 MB) | 3000 × 2000 (24 MB) |
|---|---|---|
| Equalise (almost no work: the trip itself) | 69 ms | 516 ms |
| Median blur 5 × 5, native / page | 105 ms / 334 ms | 750 ms / 2.6 s |
| Bilateral blur, native / page | 120 ms / about 360 ms | 900 ms / about 2.8 s |
| Morphology (open, ellipse 5, 2 iterations), native / page | 82 ms / 104 ms | 620 ms / 836 ms |

So a picture costs about 22 ms a megabyte to send and fetch: median and bilateral blur on 500,000 pixels or more go to
Rust, every other operation stays in the page (it takes under 550 ms at 3000 × 2000). PrepFlow's Blur step (median 5)
over 16 pictures: 2.8 s through the step runner against 7.7 s for the page's `applyStep`. In a PrepFlow worker (the
request goes through the frame): 436 ms against 1.2 s for a 2000 × 1500 picture. All sixteen operations' pictures were
pixel-identical to the page's in the window.

## PrepFlow's ML steps over a million rows, in the page (6 December 2026)

docs/native-port/17 A4. Node 24 on the vendored web code, five numeric columns in five clusters, 1,000,000 rows.

| Step | Time |
|---|---|
| PCA, two components | 1.1 s |
| Anomalies, Mahalanobis | 1.4 s |
| Association rules, 250,000 baskets | 0.2 s |
| Cluster rows, k-means, 1 start / 20 starts (default) | 2.9 s / 10.8 s |
| Anomalies, isolation forest | 23.4 s |

Native versions were not built (a call to Rust costs about a second each way at this size, and the isolation forest's
time is 100 full shuffles of the row numbers in the web's own code). Plan 17 (deleted when finished) recorded it as
'A4 measured, not built'. **Correction, 6 December (later):** the shuffles are not most of it. Timed apart in Node 24 over
1,000,000 rows of 5 columns: the fit 4.3 s (the 100 shuffles 4.5 s as written; the same shuffles with the same draws in
one reused `Int32Array` and plain swaps 0.43 s, the same samples), the scores 9.7 s (`averagePath` recomputed at every
leaf for every row and tree). Both can be made faster without changing a single result: plan 18 X2.

## The web's text steps: memory over a million rows, in Node (6 December 2026)

Each step of `lib/ml/preprocessing/transforms/analysis/textTools.ts` (vendored) on 1,000,000 short reviews (and a label),
one step per Node 24 process, peak resident memory (`process.resourceUsage().maxRSS`); the table alone is 375 MB.
Script `C:\Users\resea\AppData\Local\Temp\dlway-claude-tests\text-mem.mjs <rows> <step>`.

| Step | Time | Peak | Over the table |
|---|---|---|---|
| Text Tokens (stop words) | 34.8 s | 799 MB | +424 MB |
| Detect Language | 12.9 s | 533 MB | +158 MB |
| Score Sentiment | 5.6 s | 543 MB | +168 MB |
| Extract Keywords, RAKE per row | 5.0 s | 515 MB | +140 MB |
| Extract Keywords, RAKE over the column | 4.3 s | 1,736 MB | +1,361 MB |
| Extract Keywords, word pairs | 31.1 s | 1,450 MB | +1,075 MB |
| Extract Keywords, chi-squared | 24.3 s | 1,333 MB | +958 MB |
| Topic Model (20 passes) | 34.7 s | 1,464 MB | +1,089 MB |
| Tag Text, entities (short reviews / 6 entities a row) | 6.0 s / 15.4 s | 473 / 1,128 MB | +98 / +450 MB |
| Tag Text, parts of speech | 14.1 s | 620 MB | +245 MB |
| Tag Text, dictionary | 2.2 s | 501 MB | +126 MB |

So no step alone comes near the ~10 GB the WebView2 renderer reached in plan 17's page runs (that harness also held a
generated table and two sets of results). A Chromium renderer's JavaScript heap is capped (at most 4 GB, possibly less in
WebView2), and the Studio keeps its own copies of a large table in the same heap: plan 18 Part M measures the real flow.
Also: `lib/text/tokenize.ts` makes a new `Intl.Segmenter` for every text; 300,000 texts take 8.8 s that way and 3.0 s
with one segmenter kept per locale (same words; peak memory 137 MB against 102 MB in Node), script `seg-mem.mjs`.

### After the exact rewrites (same day, plan 18 part M2)

The web's functions were rewritten so they hold far less (a count for each word, not a set of documents; RAKE over a column
as it goes through the texts, not over one joined string; the topic model over typed arrays; one segmenter kept per
locale). Each rewrite is checked against the old function kept word for word in the web's `__tests__/text/referenceText.ts`
(`memoryRewrites.test.ts`, 31 cases, with texts made to break the shortcuts: empty, dashes at the ends, a final sigma,
other scripts, many classes) and against the golden file (988 cases); the Rust side of Extract Keywords chi-squared got the
same change (counts, texts cleaned 50,000 at a time) with a test that compares its two ways of counting. Same script, same
1,000,000 reviews (table 353 MB):

| Step | Time before → after | Peak before → after | Over the table |
|---|---|---|---|
| Extract Keywords, RAKE over the column | 4.3 → 3.5 s | 1,736 → 401 MB | +1,361 → +48 MB |
| Extract Keywords, word pairs | 31.1 → 11.1 s | 1,450 → 462 MB | +1,075 → +109 MB |
| Extract Keywords, chi-squared | 24.3 → 10.1 s | 1,333 → 556 MB | +958 → +203 MB |
| Topic Model (20 passes) | 34.7 → 19.6 s | 1,464 → 696 MB | +1,089 → +343 MB |
| Text Tokens (stop words) | 34.8 → 14.1 s | 799 → 724 MB | +424 → +371 MB (the 12 million words kept are the answer) |
| Detect Language / Score Sentiment | 12.9 / 5.6 → 12.8 / 5.5 s | 533 / 543 → 505 / 561 MB | unchanged |
| RAKE per row / Tag Text (entities, parts of speech, dictionary) | unchanged | 446–648 MB | unchanged |

Every step is now within about 400 MB of the table, with equal or better time. With many classes (more than 64 in the
label column, an id column chosen by mistake) chi-squared keeps each term's list of documents, as before, because a table of
counts for each class would be bigger than the lists.


### Native, with the page splitting only the texts it must (same day, plan 18 part M3)

A step used to fall back to the page for the whole column when one text had a mark, a lone surrogate or a Chinese, Japanese,
Thai, Lao, Khmer or Burmese word. Now the page splits only those texts (the same ranges as Rust's `tokenize::page_only`),
sends them blank with their words beside them (`pageWords`), and Rust does the rest of the column. At 200,000 reviews with
1% of the rows of that kind the answers are identical to the page's own (checked in the real window, all three steps); at
1,000,000 reviews, in the release build's window, native:

| Step (1,000,000 reviews, 1% page-only, marks and lone surrogates) | Time |
|---|---|
| Extract Keywords, word pairs | 5.9 s |
| Extract Keywords, chi-squared | 5.4 s |
| Topic Model (20 passes) | 52 s |

A column with no such text takes the same path with an empty `pageWords`.

### Isolation forest (same day, plan 18 X2)

`lib/ml/anomaly.ts`: the fit draws its samples with the web's own draws (same numbers) into one reused `Int32Array`; the scores
walk flat trees (`Int32Array` children, `Float64Array` splits, each leaf's path length worked out once, not at every row), four
rows at a time, 32,768 rows to a block with the trees in the outer loop, the step to the left or the right as arithmetic, and
the sum over the trees in their old order, so every score is bit-for-bit the old one (`__tests__/ml/isolationForest.test.ts`
keeps the old function and compares 16 cases, including rows with missing numbers and NaN). Node 24, five columns, 1,000,000 rows:

| | Before | After |
|---|---|---|
| Fit | 4.3 s | 0.87 s |
| Scores | 9.7 s | 1.4–2 s |
| The whole step, in PrepFlow's runner | 23.4 s | 3.0 s |

A Rust port (plan 17 A4) is therefore not built: the page's 3 s is below what a crossing to Rust and back costs at this size.
The first version of the scores, with a branch at each step of the walk, was only twice as fast; taking the branch out (the step as
arithmetic) and walking four rows at once made it three times as fast (scripts `iforest-score-variants.mjs` and `2.mjs` in
the tests folder keep the variants).

### Hampel filter (same day, plan 19 part H)

`lib/signal/smooth.ts` `hampel`: the window is kept sorted and updated a sample at a time (as `medianFilter`'s is), and the
median absolute deviation is read from the two sorted runs of deviations (the values below the median read downwards, those
above it upwards) by a binary search, with no sorting. The same doubles and flags as sorting every window
(`__tests__/signal/hampelWindow.test.ts` holds it to the old function, kept as `hampelBySorting`: ties, zeros of both signs,
infinities, windows wider than the signal and of even length; a signal with a NaN, and a window whose median is infinite, take
the old path). Node 24, 1,000,000 samples, window 51 (measured while a Rust build was running): 8.8 s → 0.18 s.

### Debug build speed (plan 18 X11)

Three settings of the dev profile, measured from a copy of `src-tauri` (Windows, `cargo test --lib` builds; the same 1,000,000-row workbook
and 1,000,000 short reviews as the other spikes; one run each, on a machine doing other work, so differences of a second or two mean nothing):

| | A: today (a few crates at opt-level 3) | B: every dependency at 2 | C: B, and this crate at 1 |
|---|---|---|---|
| Clean build | 578 s | 880 s of dependencies, then 96 s | 880 s of dependencies, then about 160 s (derived: the run's 214 s less what was timed in it) |
| Build after changing one file | 17 s | 15 s | 16 s (twice) |
| Reading the workbook (alone) | 19.6 s | 12.2 s | 4.0 s |
| Text Tokens over 1,000,000 reviews | 4.5 s | 3.1 s | 0.85 s |
| The `studio` tests | 19.5 s | 19.6 s | 19.5 s |

The rule was: the fastest runtime whose build after a change is no more than 30% slower than today's 17 s. C is the fastest and no slower
to build after a change, so `src-tauri/Cargo.toml` has `[profile.dev] opt-level = 1` and `[profile.dev.package."*"] opt-level = 2` (the crates with
their own `opt-level = 3` keep it). The price is the first build of a clean target folder, about 1.8 times as long, once. In the runs of B and C one test failed, `domain::studio::sync`'s copy test, which
passed in the real tree: threads copying into one new folder could try before another had made it. Fixed (the folder is made while the lock is held). The log of the third run was locked
by a reader of the file; C's incremental build and workbook read above were measured again on the finished build.

## Files that arrive with no Studio open (plan 19 T, 6 December 2026)

Release-profile test instance (front end from Vite), Windows 11, test project `D:/dlway-claude-proj-a`. A published pipeline "Read file (the file that arrived) → save to pipeline-output", with a file-arrival trigger on `incoming-t/*.csv`, lowered to a plan (`read fromTrigger`, `save {file}.csv`). The Data module was opened once to publish it, then DLWAY was restarted so no Studio frame ran.

| What | Result |
|---|---|
| A 5-row CSV dropped into the folder, no Studio module open | the plan ran and saved `pipeline-output/a.csv` (75 bytes, as dropped) **1.4 s** after the drop (the file is given 1 s to be written, the watcher then looks) |
| The Data module opened 22 s later | its first scheduler pass started nothing; the trigger took over what Rust had seen (`seen: [incoming-t/a.csv]`, `lastTriggeredAt`, the message "Ran without the Studio for incoming-t/a.csv: saved pipeline-output/a.csv."); `native-state.json` was cleared; `a.csv` was not made again |
| A second file dropped with the module open | started by the Studio's scheduler as before; Rust did nothing (it saved `b-v2.csv`: the Studio names a saved file for the dataset's version, a native run for the file) |

Tests: Rust 24 (`domain::pipelines`: the folder's listing and the first look, a file still being written, a file that was removed and put back, the state kept beside the plan, a run for a file and the name it saves under), TypeScript 25 (the plan lowered with the trigger, what the Studio takes over, the gate), and one web test (`parametersRun`: a run refused with a sentence while a native one runs). Not done in the real window: a run refused for a native one (the sentence is tested; the real run is too short to catch).

## The agent's tools on every wire (plan 19 C, 6 December 2026)

Release-profile test instance, a local Ollama with `qwen2.5:7b`. The window's part (reading the queue with `ai_tool_requests_drain` and answering with `ai_tool_result`) was played by the test script with a fixed answer (7 datasets) for one tool, `dlway_project_stats`, and the question "How many datasets are in my project?". The same `ai_chat` command the chat uses.

| Provider and wire | Result |
|---|---|
| Ollama, its own `/api/chat` | the model called the tool, was given the answer, and replied "There are 7 datasets in your project." in 6 s |
| Ollama's `/v1` endpoint (OpenAI chat completions wire: `delta.tool_calls`, a `role: "tool"` answer) | the same, in 5 s, finish reasons `tool_calls` then `stop`. Before, `/v1` was left out of the loop: the same request gave one completion and the tool was never called (the previous binary's reply named the tool and a number, no call reached the queue) |
| OpenAI, Anthropic, Google with no key saved | no request is made; the reply says "There is no OpenAI API key. Add one in Settings, under AI." (and Anthropic, Google) |

Not tried against the real services (no keys were given: D3): OpenAI's, Anthropic's and Gemini's endpoints. The Anthropic wire (`tool_use` blocks, `input_json_delta`, a user turn of `tool_result` blocks, the system prompt apart) and the OpenAI wire's split calls, two calls in one turn, a call with no arguments and Gemini's numbering of every call 0 are tested on recorded streams (`engine/wire.rs`, 9 tests), and the error sentences for each provider's reply (`tool_loop.rs`). A loop test against a replaying server was not written: the loop needs a whole engine (`Sentient::new` takes twelve other services), so the real Ollama run above is the loop test.

## Where the page's memory goes (plan 18 M1 and M4, 6 December 2026)

Release-profile test instance with the front end from Vite, Windows 11, test project `D:/dlway-claude-proj-a`. 1,000,000 synthetic reviews (a text and a label, 100 MB of CSV) imported through the Data Hub, opened in PrepFlow and attached as a Source (the same `attachDataset` and loader the canvas uses), then each step run through the step runner (`runPrepared`, as the graph runner does) twice in a row, a fresh window for each step. The renderer's working set is sampled from outside every 250 ms (`WorkingSet64` of the largest `msedgewebview2.exe --type=renderer`; private bytes read within 2% of it); script `s71.mjs measure <native|page> <steps> <runs> [rows]`.

**The renderer's JavaScript heap limit is 4,192 MB** (`performance.memory.jsHeapSizeLimit`, in the window and in the Studio frame), already above the 3.5 GB plan 18 M4.1 asked for, so no argument was added to `tauri.conf.json`.

| Stage | JavaScript heap after a collection | Renderer, working set |
|---|---|---|
| Data Hub open, project loaded | 165–170 MB | 460–580 MB |
| PrepFlow open | 550–850 MB (varies by run) | 1.0–1.3 GB |
| The 1,000,000-row dataset attached (loaded in 3–4.5 s) | 695–712 MB | 1.1–1.2 GB |

The heap holds about one copy of the table (the same two columns are 353–375 MB in Node) on top of what PrepFlow keeps. No heap snapshot was taken; the numbers say the heap is not the problem: it is under 0.8 GB with the limit at 4.2 GB.

**The page's own step runs used 3.6 to 9.2 GB of the renderer, though the heap stayed under 1 GB.** Before: Text Tokens 8.5 and 9.2 GB (two runs), chi-squared 5.6, word pairs 3.6 and 5.6, Topic Model 4.8 and 5.3, RAKE over the column 1.3. That is memory outside the heap: `Intl.Segmenter.segment()` makes native objects for every call (a copy of the break iterator and of the text) that the page's collector does not feel, so a million calls leave gigabytes until the collector catches up. The isolated cause, over the same 1,000,000 texts (no result kept):

| How the texts are cut | Time | Renderer working set, peak | Words |
|---|---|---|---|
| One `segment()` call a text | 6.3–6.4 s | 5.2–6.6 GB (heap 331–1,132 MB) | 16,701,341 (hash −1025786962) |
| 500 texts joined with U+2029 in one call | 3.4 s | 1.15 GB (heap 340 MB) | the same words, the same hash |
| 2,000 texts a call | 3.5 s | 1.21 GB | the same |

The paragraph separator is a break in every rule of Unicode's word and sentence cutting, so each text is cut as it is alone. `lib/text/tokenize.ts` now has `wordsEach`, `sentencesEach` and `cleanTokensEach` (500 texts or 200,000 characters a chunk), the text steps and `topNgrams`, `chiSquareTerms` and `tfidfVectors` use them, and `__tests__/text/cutEach.test.ts` holds each to cutting the text alone over 6,000 random texts of every script with marks, joiners, lone surrogates and line breaks (a wrong separator fails it: checked). The same step runs, page path, two in a row:

| Step (1,000,000 reviews) | Time before → after | Renderer working set, peak, before → after |
|---|---|---|
| Text Tokens | 15.3 → 7.9–8.3 s | 8.5 / 9.2 GB → 2.1 / 2.0 GB |
| Extract Keywords, chi-squared | 10.6–10.9 → 6.3–8.0 s | 5.6 GB → 1.8 GB |
| Extract Keywords, word pairs | 12.1–12.4 → 9.5–9.7 s | 3.6 / 5.6 GB → 1.7 / 1.5 GB |
| Topic Model (20 passes) | 19.8 / 23.7 → 18.0 / 18.7 s | 4.8 / 5.3 GB → 1.9 / 1.7 GB |
| Extract Keywords, RAKE over the column | 5.1–5.5 → 5.3–6.4 s | 1.3 → 1.3 GB |

Every step completes twice in a row, and the memory guard (M4.2, `lib/ml/preprocessing/memoryGuard.ts`) did not have to stop any: its estimate looks at the heap, which was never short. It stays as the backstop for a table the heap cannot hold. Over the native path (the switch on), the same steps: Text Tokens 6.2–6.7 s, chi-squared 5.3–6.0 s, word pairs 5.6–6.3 s, peaks 1.5–2.4 GB.

**The Topic Model no longer goes to Rust.** After plan 18 M2 the page fits it over typed arrays, and at every size measured the page is faster than Rust with the words sent across:

| Rows | Page | Native |
|---|---|---|
| 100,000 | 1.4–1.9 s | 2.3–3.0 s |
| 300,000 | 4.4–5.3 s | 6.7–7.6 s |
| 600,000 | 8.7–11.0 s | 13.7–14.3 s |
| 1,000,000 | 18.0–18.7 s | 24.1–26.0 s |

(The 5.0 s native against 9.7 s for the page at 100,000 rows, in the section above, was before the rewrite.) `textKernels.ts` stopped asking Rust for it; Rust's own topic model stays in the golden tests.

## The first native text call (plan 18 X1, 6 December 2026)

Release-profile test instance with the front end from Vite; a fresh window each time, a 30,000-review column (3 MB), Text Tokens through the step runner (`s71.mjs`), then the same call split into building the body, the command and reading the reply (`s74.mjs`).

- The first call took **0.9 to 1.4 s** in 20 of 25 fresh starts (some of them with the warm-ups described below) and 0.16 to 0.37 s in the other five; every later call took 0.13 to 0.3 s, one in about eight 0.7 to 0.9 s. The 3 to 7 s waits plan 17 saw did not happen once (the longest was 1.4 s).
- All of it is the command (the body going to Rust and the answer coming back): building the body took 10–13 ms and reading the reply 2–4 ms on every call. A first call to a kernel that does not exist (so Rust does no work), with the same 3 MB body, took 0.26 and 0.68 s against 0.06 to 0.08 s after; the real call after it took the usual 0.12 to 0.19 s. So the cost is the window's first large request, not the text kernels, the module's import (the kernels' module was loaded and the kernels called once, with 4,000 texts in four languages, before the measurement and nothing changed) or Rust's pool.
- A request of 4 MB refused at once, sent 4 s after the Studio starts, did not remove it (1.0 s in four of five starts), so no warm-up was added. Left as a cost of the first large request in a window (about a second) in the Vite window; the packaged build did not show it (first call 145–213 ms in seven fresh starts: see "A dataset's new version run without the Studio…", last table).


## A Train of 10,000 pictures (plan 18 X5, 6 December 2026)

The MNIST design (10,000 pictures, 10,020 files in the folder), Train pressed in the real window (release-profile test instance, front end from Vite, the project's CPU environment), time taken from the run console's lines (`s76.mjs`); the unchanged design trained again each time.

| | Prepared | Wrote | Train pressed to "Started on" |
|---|---|---|---|
| Plan 18's report (the page read, hashed and rewrote every file) | 67 s | 59 s | about 2 min 10 s |
| Native hashing and copying, a stat for each picture's handle (first build of X5) | 13.4–14.7 s | 0.4–0.5 s | 16–17.5 s |
| Rows of the store read at once, one handle for the folder (kept) | 0.5–1.7 s | 1.7–2.3 s | 5.0–6.1 s |

- The first build moved the hashing and copying to Rust (`fsx_probe_images`, `fsx_sync_files`; Rust hashes 10,000 files once a session, keyed by path, size and time, so a second Train hashes nothing) but the page still asked for a handle for each picture to find its path, and a handle is a stat (`statOrNull`, 2.9 s of the page's own time and 13 s of waiting): that was the 13 s. The paths are now `<folder>/<opfsKey>` from one read of the project's `blobs` rows (the store's own index) and one handle (for the folder), and Rust answers null for a file that is not there, as the handle did. `__tests__/pictureStore.test.ts` pins this (one handle for 5,000 pictures; a legacy row, a missing row and a missing file are left to the web's own way).
- What is left of the 3.2–3.6 s before the runner starts is the page: Rust's own part is small (`fsx_probe_images` 5 calls 110 ms in all, `fsx_sync_files` 233 ms for 10,020 entries), the rest is the page building the project (the dataset's records, zod checks, the index, the IndexedDB writes) and a first `fsx_stat` that waited up to 1 s (the first-large-IPC cost of plan 18 X1). The runner then takes about 2.2 s to import PyTorch and say "Started" (CPU environment; not timed on a CUDA environment, where it starts later still), so **"Started" is 5.0–6.1 s after Train** here, not under 5: the preparing is under 4 s of it, and the runner's own start is what remains.
- A picture deleted from the folder was written back (identical bytes, `cmp`; "Wrote 7 files (10,012 unchanged)": the six the design makes, and the picture); `runner/train.py` with a line added by hand was kept and reported ("Kept your edits to dlway/designs/my-model/pytorch/runner/train.py."), and the next Train, with the file put back, wrote the usual six. A picture whose bytes change in the store (a new dataset version) is replaced by Rust's `ours` rule, tested in `domain/studio/sync.rs` (3 tests) and not seen in the real window.


## More layers in the portable IR, trained and deployed from the real window (plan 19 E and L, 7 December 2026)

Release-profile test instance with the front end from Vite, the test project's data (`topics.csv`: 600 rows, twelve token-id columns `t00`…`t11` in a vocabulary of 20, three topics, each drawn from its own third of the ids), designs made in the Model Builder from the registry's layers: **Topic CNN** (Input 12 → Embedding 20→6 → Conv1D 8 → MaxPool1D 2 → Flatten → Dense 3 softmax, 419 weights) and **Topic Transformer** (Input 12 → Embedding 20→8 → PositionalEncoding → TransformerEncoder d 8, 2 heads, 1 layer → Flatten → Dense 3 softmax, 1,051 weights). 30 epochs, batch 32, Train pressed in the window (`l3`/`l11`/`l18` scripts in the session's scratch folder).

| | Device | Train pressed to run finished | The runner's own time (`run.json`) | Validation accuracy |
|---|---|---|---|---|
| Topic CNN | CPU (the project's `.venv`) | not timed (the script stopped reading) | 3.5 s | 1.00 |
| Topic CNN | CUDA, RTX 3050 6 GB (an existing conda environment, PyTorch 2.5.1, CUDA 12.4) | 15.0 s | 7.8 s | 1.00 |
| Topic Transformer | CPU | 8.2 s | 3.1 s | 1.00 |
| Topic Transformer | CUDA | 14.2 s | 8.2 s | 1.00 |

The data separates by construction, so the accuracy says only that the layers learn from token ids end to end; the times are start-up (writing the project, starting Python and, on the card, CUDA) plus 30 epochs of 480 rows, so the CPU beating the GPU is the same effect plan 02's benchmark found for a small model.

- **Topic CNN comes back as a TF.js model and deploys with TF.js.** The run was imported with a model (`importState: model`, 419 parameters read from `weights.safetensors` into the TF.js layers), and the Deployment page's four checks passed: loads in the runtime, answers in the right form, reproduces the Studio's answers, **all 32 rows the native run answered come out the same here**, runs in the preview on WebGL. (The page treats an Embedding model as text and says its tokenizer was not recorded: the ids here are not words.)
- **Topic Transformer has no TF.js form.** The run was imported as a record (`importState: record`, `onnxOnly: true`, note "Trains on PyTorch; deploys as ONNX. The browser has no layer for 2 of its layer kinds (positionalencoding, transformerencoder), so there is no TF.js model of it"), Deployment's "Exported by PyTorch" lists its 29 KB file with an **ONNX only** tag, and "Deploy the exported file" gave five passing checks: 1,051 parameters loaded, **all 32 recorded rows agree**, the file's own sample answers hold, and the preview answers on onnx-wasm (download 119 KB, load 16 ms, 0.3 ms a prediction).
- **Serve on This Computer** (the button next to each exported file, desktop only, through `lib/deploy/localServe.ts` and its desktop override) started ONNX Runtime's server on `127.0.0.1` for the Topic CNN file: the first press downloaded ONNX Runtime (25 MB, once; it took longer than 60 s with the button busy), then `GET /` described the model (provider `directml`) and `POST /predict` with a row from each third of the vocabulary answered the right class at 0.996 to 0.998 (503 ms for three rows, the first call). "Stop serving" closed the port. **`dlway_app.py` against the project's environment was not run.**
- **Found on the way:** the CUDA conda environment has no `onnx` package, so its runs wrote no ONNX file, silently (the runner only skips the export when `import onnx` fails). For a design the browser can also build that is harmless (the TF.js copy deploys); for the transformer it left a run that could not be deployed in any form. The runner now says so in its events when the design has layers only ONNX can carry, and the imported record repeats it (`__tests__/portable/runnerEndToEnd.test.ts`, with `sys.modules['onnx'] = None`). Also found: the parameter-name schema refused the names of layers made of modules (`n2.layers.0.self_attn.in_proj_weight`, `n1.depthwise.weight`), which no test caught because they compiled through `lowerGraph` and not the whole compile; now allowed, and a test compiles two designs whole.
- **ONNX exporter limits met** (torch 2.5.1, the legacy exporter the runner pins): `GroupNorm` over a vector and `AdaptiveAvgPool2d` with sizes that do not divide produce graphs ONNX Runtime refuses or answers differently; both are rewritten in the lowering (unsqueeze, normalise, squeeze; bin by bin), and `pytorchOnly.test.ts` holds ONNX Runtime to PyTorch on six designs covering every such layer.
- **Not done:** a run of the Transformer on the packaged build; Conv3D and Split (left out by decision D-36); the browser's own training of a design with these layers (it builds the design without them, and the Builder says so).


## The Python app for a PyTorch run's ONNX file, and five more steps in SQL (plan 19 E4 and P, 7 December 2026)

**`dlway_app.py` against a Python environment.** Two ONNX files that PyTorch runs wrote (the 12-feature tabular model of a runner test, and an MNIST CNN) were brought in through `buildImportedBundle` and written as the Python targets (`api`, `streamlit`, `gradio`, `notebook`: a throwaway test, deleted).

| Python | `selftest.py` (the bundle's cases through `dlway_runtime.py`) | `import dlway_app` | `uvicorn api:app`, `GET /healthz`, `POST /predict` |
|---|---|---|---|
| The test project's own `.venv` (Windows, Python 3.12, onnxruntime 1.32) | 4 of 4 and 2 of 2 give DLWAY's answers | imports; `App` is there | not run: the `.venv` has no `fastapi` or `uvicorn` (the folder's `requirements.txt` asks for them) |
| A clean venv with the pins (WSL, Python 3.13, onnxruntime 1.31.0, fastapi 0.143.2, uvicorn 0.54.0) | 4 of 4 and 2 of 2 | imports | health `{"status":"ok","selftest":{"total":4,"passed":4}}`; `/predict` for a fixed row gave `[0.017727423459291458, 0.034899547696113586, 0.9473729729652405]`, the numbers ONNX Runtime gave directly on the same file and row (identical to the last digit) |

Not covered: the Streamlit and Gradio apps (no such packages in either environment), and a design with integer inputs (the text model's file) through the apps.

**Five more steps fold to SQL (Part P step 4a).** `lag-lead`, `rolling-window` (the last N numbers), `difference-series`, `impute-constant`, `explode-to-rows`. Each was written to give the table the step in memory gives and to refuse (stay in memory) wherever it would not: a window of time, a fraction of a row, a column of text where numbers are read, NaN or an infinity among the numbers, a new column named like an existing one, text with letters past ASCII that has to be trimmed.

| | |
|---|---|
| Proof on a real DuckDB (`__tests__/live/seriesFold.live.test.ts`) | 12 tests over every setting: 12 offsets × 4 fills × 4 column sets for Lag / Lead, 7 functions × 5 windows × 3 least counts × 3 column sets for Rolling window, 3 orders × 4 seasons × 4 column sets for Difference, 13 fill values × 4 or 5 column sets for the constant fill, 8 delimiters × 3 × 3 for Explode, one-row and empty tables, and the refusals; all pass |
| Parity harness (`scripts/parity/prep-sql.mjs`) | 62 cases (11 new), all agree in DuckDB-WASM |
| Native engine (`prep_steps_fold_to_the_same_rows_natively`) | the same 62 cases give the same rows in DuckDB 1.5.4 in Rust |
| pandas (`scripts/parity/prep-pandas.py`, pandas 3.0.2) | found two differences in PrepFlow's Python runtime for the new cases, both fixed in the web (`pythonCodeGenerator.ts`): Rolling window named its columns without the window and counted rows instead of numbers (a window holds the last N numbers in the page); Explode turned an empty cell into the text `nan` and ignored the trim and drop-empty settings. One difference remains from before: PrepFlow's Bin |
| Plan 04 inventory | tier 1 (folds to SQL) 40 → 45 of 192; tier 2 70 → 66; tier 3 82 → 81 (Difference had no pandas either) |

What the rolling window does that SQL's usual frame does not: an empty cell takes no place in the window (the window is the last N numbers), and a row whose own cell is empty gets what the window held at that point. In SQL that is a count of the numbers so far (`_k`) and a `RANGE` frame over it, which an empty cell shares with the number before it.

Why the scaling, encoding and imbalance steps are not among them: they fit on the train rows when a split comes before them (`fitsOnTrainRows`), which a fold of the whole table would not do. They need an answer of their own before PrepFlow (step 4b) can use folds at all.

## The packaged release build, checked in a window; and a bug in deleting the open model (7 December 2026)

Release build with the test identifier (`npm run build` 1 m 35 s, `cargo build --release --features tauri/custom-protocol` 6 m), the RTX 3050 laptop, the scratch project `D:\dlway-claude-proj-a`, driven over DevTools through the controls alone (a packaged build imports no source module).

| Checked in the packaged window | Result |
|---|---|
| `npm run studio:smoke` against `dist` | every module opens (Data Hub, PrepFlow, Model Builder, Experiments, Pipelines, Dashboard, Deployment, Fine-Tune, Research) |
| Plan 19 L, the Transformer design (Embedding, PositionalEncoding, TransformerEncoder, Flatten, Dense), Train on PyTorch | the data check asked first (the demo table's columns carry the answer; "Train anyway"); 30 of 30 epochs, 7 s, validation accuracy 1; the run is kept with the note "no TF.js model of it, deploy the ONNX file" |
| Deployment, "Exported by PyTorch", the new run's file | built; **5 checks pass**: loads (1,051 parameters), three class scores summing to 1, the 4 sample inputs, all 32 rows the run answered come out the same, preview on onnx-wasm; the phone preview page renders; measured 119 KB download, 15 ms load, 0.3 ms a prediction |
| "Serve on This Computer" (E4) | `POST /predict` with two rows gave two lists of three scores (provider `directml`, 728 ms for the first call); "Stop serving" closed the port |
| D-34, a 20,000-row SQLite file imported with `__dlwayStudio.importFiles` | done in 1.0 s, 20k × 5 in the Data Hub list (a 150,000-row file: 1.0 s, 150k × 5, goes to Rust as a Parquet file) |

**Not done in the packaged build:** the M4 text step and X5 timings, the X1 first-call time, the topic-model page, the Part D, P and B items (not built, or covered by the live and parity tests); those timings stay as measured with the front end from Vite and the release Rust. The packaged window logged three ONNX Runtime errors ("Gather node … indices element out of data bounds") at the time of the deployment's checks: the model's table inputs are token numbers 0 to 19 and something fed it larger ones; the checks still pass; not traced.

**Found while cleaning up: deleting the model that is open in the Model Builder overwrote the model opened in its place.** In the scratch project the project's other model (10 layers, 56 runs) came out as a copy of the deleted one (7 layers, the deleted one's name), runs kept. Cause: `deleteModelDesign` removed the design first, which for a moment leaves the project with no open model while the Builder still holds the deleted model's layers; the Builder takes that as a graph with no asset (`assetIdRef` null), and when the next model was opened an instant later `flushLeaving` saved those layers with `saveModelGraph(…, null, …)`, which writes to the project's open model, the one just opened. Web `lib/ml/modelDesigns.ts` now opens the other model first and removes the deleted one after (`__tests__/lib/ml/modelDesigns.test.ts`: no change notification may show the project with no open model; it fails with the old order, passes now), vendored by `studio:sync -- --accept`. Re-checked in a rebuilt packaged window: two models (7 layers and 1 layer), the open one deleted, the other stays at 7 layers with its 56 runs, and the canvas shows it. The web has the same bug until this edit is committed there.

## Steps that learn from the data in SQL, formula proofs and the smaller notes (plan 19 P, 7 December 2026)

**Nine steps that learn from the data fold to SQL** (D-40): Z-score, Min-max, Outlier clipping (winsorize), Percentile flag, Missing value imputation (statistic), Ordinal, Frequency and One-hot encoding, Rare label grouping. The folder asks DuckDB what the step learns, from the rows of the `split` column marked train, and writes it into the query.

| Check | Result |
|---|---|
| `fitFold.live.test.ts` on a real DuckDB (DuckDB-WASM in Node), every setting with seven kinds of split (none, mixed, all train, no train, spaced and upper-case words, empty cells, a number column) | 12 tests pass: the SQL and the step in memory give the same columns and cells (1e-9 relative) for every setting; the refusals (a text column for a number step, NaN and infinity, a category called `constructor`, 1,200 categories, a column called `_rn`, an indicator named like a column that is there, a rare true/false value) stay in memory |
| `prepflowFitOnTrain.live.test.ts` (PrepFlow's run over a table with a split, the step's learned state) | 4 pass |
| Mutation check: `learnFrom` made to return "every row" | the live proof fails (it does look at the split) |
| Parity harness `scripts/parity/prep-sql.mjs` | 86 cases (24 new) agree in DuckDB-WASM; native DuckDB runs the same file (`prep_steps_fold_to_the_same_rows_natively`, release profile, 0.5 s): ok |
| pandas (`scripts/parity/prep-pandas.py`, pandas 3.0.2) | 50 cases through the Data Hub's code and 68 through PrepFlow's runtime, **0 differ** after six fixes in PrepFlow's Python (Z-score's ddof and its centre/scale switches, Min-max's range, Winsorize's fractions, Percentile flag was merged with Outlier flag, Ordinal's given order and unknown number, One-hot's column places, Rare labels' share) |
| Tier of the 192 steps (`scripts/prep-inventory.mjs`) | tier 1 (SQL) 54 (was 45), tier 2 (pandas only) 57, tier 3 (JavaScript only) 81 |

**The formula suites that run on both paths** (the proof half of plan 04 step 7). With a real DuckDB the SQL and the engine disagreed at the web's committed state: `CALCULATE(SUM([i]), ALLEXCEPT([b]))` gave 75,161,930,914 in SQL and 17,179,870,849 in the engine (the engine keeps the rows that share the row's own value in `b`; SQL summed the whole table), and the pandas view gave the SQL's number; and `WEEKDAY([d], 3)` gave 5 in Python, 3 in the engine. SQL now partitions by the named columns, the pandas view declines ALLEXCEPT, Python's WEEKDAY follows the engine (D-41). After: `formulaSqlParity.live` 2 tests and `formulaPandasParity.live` 1 test pass, and the 13 formula unit files (`formula`, `formulaSql`, `formulaPandas`, `formulaCoverage`, `calculateAll`, `datasetMeasures`, `datasetFields`, `binningAndOrder`, `formulaAcrossRows`, `formulaErrors`, `formulaMeasures`, `quickMeasures`, `textDateFunctions`) give 261 passing tests; the web's broader run of `lib/dataHub`, `lib/ml`, `lib/deploy` and some of the formula tests (231 files, 2,386 tests) passed before the formula edits.

**Smaller notes.** A `.npy` of 100,050 numbers makes 100,000 rows and says it was cut (`truncated`), like Parquet, Arrow, Avro and SQLite; before, any size was turned into JavaScript rows. The web's SQLite import works today: sql.js 1.14.2's script loads the CDN's 1.14.1 wasm in Node (browser build too); a test now fails if the installed minor version and the pin differ, which is what broke the desktop (D-34, sql.js 1.17.0).

**Not built or not measured:** step 4b, formulas and measures through SQL in the app, the rest of step 4a (tier 1 is 54, not 90), the 10,000,000-row heap measurement; Part D steps 2 and 3 and the heap measurement at 1,000,000 rows; Part B.

## A dataset's new version run without the Studio, the Python apps, and the cloud keys (plan 19 T2, E4, D3, 7 December 2026)

**T2 in a window.** The release Rust (`cargo build --release`) with the front end from Vite, the scratch project `D:\dlway-scratch\t2proj` (one dataset `sales.csv` with a version trigger, a one-step pipeline that saves `pipeline-output/sales-v{version}.csv`). A second version of the dataset was written into the project's records (`.dlway/project.db`, `meta.generation` bumped) while no Studio was open, then the app was started and **no module was opened**.

| | |
|---|---|
| Rust started the plan for the new version | `pipeline-output/sales-v2.csv` was there **25 s after the app started** (the file name carries the version's number); twice (two starts) with the same result |
| What it left | `native-state.json`: `dataset`, `version: "dsv_t2second"`, and the note "Ran without the Studio for the new version of its dataset: saved pipeline-output/sales-v2.csv." |
| The Studio taking over | **not shown in a window.** With the records file changed from outside, the Studio treats the folder as one that came from another copy and turns triggers off ("Turned off because this project folder came from another copy or another computer."); in the first start the Studio overwrote the records file (the generation had not moved) and the second version was lost. So the hand-over (`adoptedVersionTrigger`) is covered by the 20 desktop tests, not by this window; a version that arrives through the Studio's own import never goes through that guard |

**E4, the Python apps run.** A clean venv for the run (Windows, **Python 3.11.9**, not the pinned 3.12: the 3.12 in the test project's `.venv` has no interpreter left) with the check's pins (installed: onnxruntime 1.31.0, fastapi 0.143.2, uvicorn 0.54.0, streamlit 1.66.0, gradio 6.30.0, ipykernel 7.4.0, nbformat 5.11.1). `node scripts/deploy-python-smoke.mjs` (which writes the bundles for every family of layers and the apps of every kind of model, and runs `scripts/deploy-python-apps-check.py` on each): **15 apps** (five designs: churn, colours, customer, multi-output, review; FastAPI 5, Streamlit 4, Gradio 4, notebooks 2) all answer as the model does, and the bundle's self-test passes in each (a changed weight file is refused by name). Two PyTorch runs' ONNX files (a 12-feature tabular model and an MNIST CNN) were brought in through `buildImportedBundle` and run as the four targets each: `api`, `gradio`, `notebook` pass; **Streamlit failed** for the tabular one.

**Found: a cleared number box in the Streamlit app was read as 0.0**, so a Run with an empty field gave an answer for a value nobody typed. `st.number_input(..., value="min")` puts 0.0 back when the field is emptied. The generated app now says `value=None`. Proven in headless Chrome against the run's Streamlit app (12 number boxes): before, the first box cleared → it shows 0.00 and a Run answers (`class_2`); after, the box stays empty and a Run says "Enter a value for Feature 0." and gives no answer. (The Chrome run of the fixed app is of the PyTorch run's folder with the one line changed by hand; the generated source is asserted by `pythonApps.test.ts`, and the 15 apps of the smoke run below are written with the fix.) Then the smoke run again: 15 of 15 pass.

**D3, the cloud keys.** No key of the three cloud endpoints was available, so no successful reply was tried. What was tried: a wrong key sent to each endpoint's real server. The three servers' real replies (their bodies, taken from the replies) are in a Rust test, `the_real_servers_replies_to_a_wrong_key_are_told_in_their_words`, and the agent's error text names the server's own words. **Not tried:** a request that works.

**The "Gather indices out of bounds" console errors** of the packaged deployment checks (the earlier section above): traced and fixed, but not re-checked in a window. The model's embedding had 20 rows and a text model was read with the default hashing tokenizer (10,000 ids): any word past 19 reads past the table. The signature (`lib/deploy/signature/resolve.ts`) now gives a hashing scheme the table's size and warns (`tokenizer-larger-than-model`) for any other scheme whose ids exceed the table; web `signature.test.ts` 28 tests pass (D-39). To see the errors gone a Transformer run has to be trained in a project and its deployment checks run, which was not done here.

**The packaged window, the checks left over from the 7 December release build** (the release build of 12:12 that day, a fresh profile, the RTX 3050 laptop, driven over DevTools by the controls and the IDE window's bridge; the renderer's working set is the largest `msedgewebview2.exe` of the test app, sampled every 200 ms).

| Check | Result |
|---|---|
| X1, the first large native request (`analytics_text_rows`, 30,000 reviews, a 3.1 MB body, `cleanTokens`, sent as soon as the window is up; six calls in a row) | seven fresh starts: first call **145–213 ms** (164, 177, 161, 209, 213, 189, 190), later calls 145–210 ms. No call of about 1 s, so the first call is no slower than the rest; the target was 300 ms. (The 0.9–1.4 s of 20 of 25 starts in the section above was measured with the front end from Vite; this was not found again in the packaged build. Not tried: the same through the step runner in the packaged window.) |
| M4, Clean and split text (`Text Tokens`) over 1,000,000 reviews (a text and a label, 90 MB of CSV) imported with `__dlwayStudio.importFiles`, the step added and set with PrepFlow's controls, "Run flow" twice in a row, runtime "Browser · JavaScript" | both runs complete ("Result available 1,000,000 rows", 5 columns): **6.8 s and 6.6 s**, renderer peak **1.16 GB and 1.46 GB** (page path in the Vite window: 7.9–8.3 s, 2.0–2.1 GB) |
| Topic model (the step "Discover text topics", 5 topics, 20 passes, no stop words, the page path) over the same table | "Result available 1,000,000 rows" after **6.3 s**, renderer peak 1.09 GB. **Not trusted as a confirmation:** the output table was not opened (no table appeared in the page's DOM for the check) and the time is a third of the 18 s measured through the step runner above; I could not tell why it is faster. The number is recorded because the run was made, not because it confirms the page path's 18 s |
| X5, a Train of 10,000 pictures, Train pressed to "Started on" | **not done** in the packaged window (it needs the MNIST design built through the controls) |
| The Gather errors gone from the deployment checks | **not re-checked in a window** (see above) |

## The Dashboard and PrepFlow over 10,000,000 rows (plan 19 B and P, 8 December 2026)

The release Rust with the front end from Vite (the test home), driven over DevTools. The dataset `dash10m.parquet`: 10,000,000 generated rows (`id`, `region`
with 8 values, `segment` with 4, `qty`, `price`, `day` over 2,000 days), imported as a Parquet file kept whole (D-25). The machine: 12 logical cores, 32 GB of
memory of which about 3.6 GB were free during the runs (the WSL machine held 6–12 GB), other sessions at work. The app's engine is DuckDB 1.5.4.

**The dashboard:** a tile slicer on region, a card (sum of qty, average price), a bar by segment with three formula measures (`SUM([qty]) / COUNT([price])`,
`DIVIDE(SUM([price]), SUM([qty]))`, `SUM([qty]) / CALCULATE(SUM([qty]), ALL())`), a matrix (sum of qty and median price by region) and a line of qty by day. Each slicer
click adds a region; the time is from the click until every chart has its new numbers (no "Aggregating", no query waiting).

| | First draw | 2 regions (2.5M rows) | 3 (3.75M) | 4 (5M) | 5 (6.25M) | 6 (7.5M) |
|---|---|---|---|---|---|---|
| Before (the morning's fixes below in, 7–8 December) | 7.1 s | 660 ms | 2.7–4.2 s | 2.7–4.2 s | 2.7–4.2 s | 2.7–4.2 s |
| After the file check by handle | 2.6 s | 782 ms | 693 ms | 820 ms | 1,155 ms | 1,254 ms |
| After the lanes and the matrix totals asked with the rows | 3.1 s | **609 ms** | **609 ms** | **709 ms** | **908 ms** | **1,191 ms** |

A seventh region (8.75M rows) took 1,312 ms. Page heap: 142 MB before the first draw, 160 MB after it, 205 MB after the slicer changes. **The target (under 1 s) is met
up to 5 of the 8 regions and not at 6 or 7.**

What made the clicks slow, found in order:

1. **The dataset's file was read whole three times per click.** A slicer click saves the dashboard; the save resolves the dataset again, and the resolution checked that
   the dataset's file is there by reading it (`getBlobByHash`, whose desktop `getFile` fetches a file over 8 MB through the asset protocol). The asset protocol runs on
   the app's main thread, and the engine's replies reach the page through that thread too: a sync command sent back to back from the page took up to **1,715 ms** during a
   click (the same five queries without the page: at most 121 ms). Now the existence is checked by the file's handle (`getBlobHandle`: web
   `toLegacyDataSource.ts`, `lib/dataHub/dependencies.ts`, and the desktop's patch). Not changed: the asset protocol itself still holds the main thread while it reads a
   large file (any `getFile` of one does).
2. **The five queries ran one after another on one connection.** Measured with the six-region SQL: one connection 856–948 ms, one connection each at once
   724–764 ms. The desktop now spreads a dashboard's queries over four connections (`engineLanes()`, the table shared by the connections and dropped by name when the
   dashboard closes); the browser keeps one.
3. **The matrix's totals waited for its rows** (asked only once the rows had come back); now asked with them.

What is left: the matrix's **exact median over every selected row** (`quantile_disc` twice, for the two middle numbers, over one group of 7.5M values) is the long pole:
921 ms at six regions with the other queries running, about 370 ms alone. One `quantile_disc` and a second pass for the upper middle took 260 ms alone (`median()`
240 ms, but it interpolates as `lo + (hi − lo) × 0.5`, not the JavaScript's `(lo + hi) / 2`); not built, because the median is one SQL expression that also runs per group.

Earlier the same day, before the table above: the dashboard had been drawing the 100,000 rows the page parsed, not the 10,000,000 (a whole Parquet file over the limit is
now an engine-read source on the desktop too); and the charts never finished, because DuckDB 1.5.4 works `count(*) FILTER (WHERE …) OVER ()` out row by row (200,000
rows: 3,970 ms; 10,000,000: no end) and computes window columns no query reads. `lib/formula/sql.ts` now writes a window's condition into the aggregate's argument
(`count(CASE WHEN … THEN 1 END) OVER ()`), and a dashboard query carries only the calculated columns it reads (`resolveBase` in `engineChart.ts`). Measured in the app's
engine on a fresh connection, six regions: card 64 ms, bar 111, matrix 206, matrix totals 381, line 99.

**PrepFlow, ten steps over the same dataset** (step 4b: the Source is the engine's table, each step folds onto the query, the first 5,000 rows come back): keep rows
with qty > 5 (9,000,000 left), lower-case segment, `revenue = [qty] * [price]`, round revenue to 1 place, a band from price, z-score of qty, missing price filled with 0,
one-hot region, rename day, revenue as a percent of the total. Then the result saved as a new dataset from the engine (Parquet written by DuckDB).

| | Before the fix | After |
|---|---|---|
| Steps 1–9, each (count and first 5,000 rows) | 74–183 ms | 68–167 ms |
| Step 10, percent of the total | **55.6 s** | **3.9 s** |
| Whole flow | 56.7 s | **4.8 s** |
| Save as a new dataset (9,000,000 rows, 16 columns, 90.9 MB Parquet) | 62.0 s | **8.4 s** |
| Page heap: before / after the flow / peak / after the save | 167 / 163 / 424 / 345 MB | 158 / 206 / 549 / 252 MB |

The cause: **a window over the whole table (`sum(x) OVER ()`) runs the steps under it on one thread in DuckDB 1.5.4.** The same nine steps' revenue took 3.6 s as a
plain `sum` and 25.5 s under the window (the rounding step's exact rounding, a number written as text then read as a decimal, is the costly part; a window over a cheap
column of the same steps took 347 ms). Over a table made first (`CREATE TABLE`), the window took 49 ms. Percent of the total over the whole table now asks the engine
for the total once and writes it into a plain projection, which keeps the rows' order (web `foldWrangle.ts`). A `MATERIALIZED` CTE was tried instead and does **not**
keep the order (11 of 9,000,000 rows out of place), while `CREATE TABLE … AS` does (0). Rank, running total and the per-group percent still use windows and would be
slow behind an expensive step in the same way; not changed.

No rows come into the page during the flow (the heap rises by the ten previews of 5,000 rows). The save brings the result **file's** bytes into the page to store
them, as a pipeline's published query does (`publishQueryAsVersion.ts`): 91 MB, copied several times, hence the 549 MB peak. A copy by Rust from the engine's
folder into the project's store would avoid that; not built.

The same flow at 100,000 rows gives the JavaScript's result for every step's count and first rows and for the whole result (`__tests__/live/prepflowEngine.live.test.ts`
on DuckDB-WASM, with the new percent of the total; `wrangleFold.live.test.ts` checks it against JavaScript over every setting).

## The row limit, the page's heap and the open items, in the real window (plan 19 D, P and B, 10 December 2026)

Run in the release Rust (the test home, the front end from Vite, driven over DevTools as in the section of 8 December above), over generated datasets: `dash1m.parquet` (1,000,000
rows: `id`, `region` 8 values, `segment` 4, `qty`, `price`, `day`), `dash10m.parquet` (10,000,000), `dash10k` to `dash200k` and date-free `txt10k` to `txt200k` for the threshold. The limit
of rows a page holds is now **200,000** (`LEGACY_INLINE_MAX_ROWS`, D-48): a dataset above it is an engine-read source, and the page holds none of its rows. The Vite front end is a
React development build: its heap and its drawing cost are an upper bound for the packaged app's, which was not measured.

**The page's heap (target of plan 03 step 7: under 200 MB above an empty project).** A V8 proxy made earlier in the day (Node 24: no pointer compression, so an upper bound) had a
1,000,000-row inline dataset at 402 MB (`rows` 280 + `records` 122; 80 MB at 200,000 rows), which is why the limit was lowered. In the window, after a collection: **126 MB** in the
empty project; after PrepFlow's ten steps over `dash1m.parquet` (engine table, 5,000-row previews) 180 MB; after the Dashboard on it 212 MB (230 MB after the first draw, 237 MB after six
slicer clicks, before collecting); with Model Builder open on it 224 MB. The three opened in turn in one window: **98 MB above the empty project, target met.** The DAX preview and the
Data Hub's own table views were not part of this run.

**What the new limit costs the consumers of rows** (no one used the old behaviour, so none of it was kept): Model Builder materializes a **50,000-row seeded reservoir sample** of an
engine-read dataset (`getRandomSample`, `USING SAMPLE reservoir(50000 ROWS) REPEATABLE(seed)`, saved as `<name> (sample)`), and trains, exports and writes code from the sample: in the window
`dash1m.parquet (sample)` was "ready to train on: 50,000 rows", with the model's suggestions read from it; `engineSample.live.test.ts` checks the sample's size, seed and spread. The Code
editor's `hubData` stops with the reason (`assertWholeReadable`); Fine-Tune reads through the engine with its own cap (`ML_MAX_ROWS` = 200,000). **Training or exporting on the whole of a
table above 200,000 rows is not built.**

**A step that does not fold, run in slices (8 of them), and the saved file copied by Rust.** Over the 1,000,000-row dataset, after a filter that kept 200,000 rows, each of three
row-wise steps (score sentiment, stem, regex extract) took **1.7 s** (4 slices of 50,000 rows each; 4.4–5.0 s in the first version, before the slices' input was kept once in the engine),
5.4 s for the five-step flow. The page's heap peaked at **588 MB** during the slices and was 179 MB after a collection. The result saved as a new dataset took 154 ms (the copy by Rust
9 ms, a 363,464-byte file) with **0 bytes and 0 write calls through the page**, and the SHA-256 Rust returned is the one the stored version holds (`engine_store_file`; Rust test
`a_file_the_sql_wrote_is_copied_out_by_its_path_with_the_hash_of_its_bytes`; desktop `storageRoot.test.ts`, 3 tests). Joins with a 10,000-row table the page holds ran in the engine:
inner 149 ms, left 139 ms (1,000,000 rows kept); the step after each failed in my script because it named `qty`, which the join had renamed `qty_left` (the script's mistake, not the
product's). A **union** with the page's table was refused with the reason, because a column that is a date in the engine is a number in the page; the run stops, nothing is lost. An
earlier reading showed 200 MB retained after the steps; it was my own test hook holding the bytes of every file write.

**The 20,000-row threshold of the inline Dashboard (D-46).** Quiet clicks of a slicer, `txt*` datasets with no date column: on the engine 180 ms at 10,000 and 20,000 rows, 207 at 50,000,
250 at 100,000, 1.7 s at 200,000; in the page 180 ms at 10,000, 270 at 20,000, 570 at 50,000, 1.07 s at 100,000, 2.1–2.4 s at 200,000. Both paths have outlier clicks of 1.4–7 s in every
run (heap 0.4–1.8 GB, several datasets open in one window), so the medians of six clicks are higher and noisier than these. **Tables with a date column are declined by the engine path
(`NotInPageForm`)** and draw in the page at every size, so the same clicks took 1.0–1.2 s at 100,000 rows and 2.0–2.9 s at 200,000. The threshold stays at 20,000; making the engine
hold dates as the page does is not built.

**The slicer over 10,000,000 rows with the one-sort median** (`quantile_disc(x, [0.5, 0.50000000001])`; the clicks add one region each; six runs, three of them clean): 1 region 567–682
ms, 2 regions 555–713, 3 regions 628–854, 4 regions 666–995, 5 regions 882–1,077, **6 regions 980–1,014 ms** (1,191 ms before). First draw 4.6–5.1 s over the file read. The seventh region
was not driven in this series (1,312 ms before). **Under 1 s up to four regions, about 1 s at five and six: not reliably under.**

**Every chart type over the 1,000,000-row dataset.** One dashboard per chart type (74), each with region in the columns and the sum of qty and the average of price in the rows: **0 engine
errors, 0 page errors**, 0.23–0.5 s after the first (2.1 s, 4 engine queries; the others reuse the cached results). A check of the 74 screenshots (the area of each widget measured, 12 of them
looked at) found each type drawn or giving its own reason: candlestick and OHLC ask for a date and four measures, calendar heatmap for a date, shape map for a GeoJSON file, the symbol, flow and layered maps
draw 7–8 points, the choropleth a world outline, the density map a heat field, the web map one dot, and the container, text, image, shape, web page, spacer, download, navigator and button have nothing to draw from data. The script's own counts of drawn shapes
and text were taken from the whole page, whose chart gallery has 517 icons, and say nothing: the screenshots are the evidence.

**The DAX consumer (D-44).** The ERD canvas's measure preview over a 200,000-row table, on the native engine: the first call took **10.5 s** because the model's tables were written by
`INSERT ... VALUES` (35 µs a row in DuckDB), against 3–129 ms for the evaluator over the same rows. The tables are now written as JSON text (`from_json`, from 2,000 rows;
`lib/model/dax/sql.ts`): **1.45 s** for the same first call; after it a formula takes 3–16 ms in SQL against 2–129 ms in the evaluator, so at the preview's own limit the engine is no
faster than the evaluator and pays only for the heavy formulas and the tables above it. `daxBulkLoad.test.ts` holds the JSON path to the `INSERT`'s values for quotes, new lines, unicode,
emoji, 1e21, 5e-324, null, boolean and date cells (a table with a non-finite or negative-zero number or an unpaired surrogate keeps the `INSERT`), and the 17 DAX tests run unchanged with
every table forced onto the JSON path (`DLWAY_DAX_BULK_FROM`). The model pivot (`modelPivot.ts`) had **no component calling it** when this was measured; a Pivot table button on the ERD's measures panel now opens `ModelPivotPanel.tsx` (third part, 10 December),
which is proven by a jsdom test of the panel and the engine tests of the pivot, not driven in a window. The ERD preview was driven at module level, not through its panel.

**Not measured or not built, in this stretch:** the packaged build's heap and drawing time; the Data Hub's table views with the 1,000,000-row dataset; training or exporting on the whole of a
table above 200,000 rows; the seventh region over 10,000,000 rows; the engine path for tables with a date column.

**Third part (10 December), what was measured and what was not.** The whole-table export (D-49) over 1,000,000 rows of 8 feature columns and 3 classes, in DuckDB-WASM driven from Node (not a window, not
the native engine): the classes in 57 ms, the whole export (the split's two columns, the one-byte-a-row file, the `COPY`, the read of the file and its SHA-256) in 1.3 s; the file is 0.9 MB because the synthetic
columns repeat, which a table of real numbers does not (up to 8 bytes a value before compression); the test process's heap 161 MB, RSS 599 MB. Not measured: the same through the native engine in a
window, the export of a table near the 25,000,000-value ceiling, and the dialog's time to read the classes. The dates path of the Dashboard's engine table and the unions with dates are proven by the live tests
(`dashboardEngine.live.test.ts`: 431 cases with date columns, 368 drawn by the engine; `prepflowEngine.live.test.ts`), **not timed**: whether a table with a date column now redraws like the tables without one was not
measured. The real-window harness of the second part was deleted at its end and not rebuilt, so the seventh slicer region over 10,000,000 rows, the Data Hub's table views over 1,000,000 rows and the packaged
build's numbers are still not measured.

**Fourth part (11 December), whole-table training and export in a real window.** Release Rust, front end from Vite, native engine (the executable built 10 December 15:40), a script calling the Studio's modules
through the DevTools port. A 1,000,000-row table (four columns of numbers, a two-class text target, written sorted by the class) made in the engine in 0.1-0.3 s. **Browser training** (`prepareWholeTableRun` and
`runInTfjsWorker`, the real TF.js worker on WebGPU, a dense 4-16-2 network, 3 epochs, batches of 1,000): the engine's hold-out, shuffled write and counts in 0.8 s (800,000 train, 200,000 validation), the
training 39.7 s, in which the worker pulled 150 pages of 20,000 rows and the native engine answered them in 15.2 s together (about 100 ms a page, 38 % of the run); loss 0.295 → 0.082 → 0.052 and
validation loss 0.114 → 0.063 → 0.044; the temporary tables dropped (18 ms) and none left; the page's JavaScript heap 68 MB at the start, 155 MB after the run (the page holds a page of rows at a time, not the
table), 135 MB after. **Export** (`buildPortableProject` with a `keep` over IPC): the engine wrote the Parquet file and Rust kept it in 0.8 s in all; the file is 159,446 bytes (the synthetic columns repeat),
its SHA-256 on disk equals the reference the project records, and read back it holds the 1,000,000 rows, 800,000 train and 200,000 validation, every row's class equal to what its two numbers say. **The
desktop's own path** (`keepEngineFile`, `pictureStore`, `writeProjectNatively` against the test profile's workspace, a second table): build 0.7-0.9 s, Rust's copy of the file into the folder 0.4 s, the file
in the folder byte-identical to the one the engine wrote (SHA-256 `9693ffb7…`). It also showed that the store kept its staged copy of the data file for good; `releaseStaged` now lets it go, and in the window the
store's row went from one reference to none and the file was gone after the write. The engine and the app were stopped and the test profile's workspace and the scratch folder were put back as they were.
The training ran next to a web test run on the same computer, so its seconds are an upper bound. **Not measured:** the seventh slicer region over 10,000,000 rows and the sixth, the Data Hub's table views over
1,000,000 rows, a table with a date column redrawing in the Dashboard, the pivot panel, and anything in the packaged build; the harness that held those was deleted earlier and was not rebuilt this time. **Not driven:**
the Train button and the Export dialog by clicks, and PyTorch started from a whole table's project folder.

**Fifth part (11 December), the code files on a whole table, the clicks, and the window measurements that were missing.** Release Rust and the native engine, the test profile, a script driving the window through the DevTools port and clicking the real buttons; the Studio's front end came from Vite ("the Vite front end", which costs more than a packaged one) except where it says *packaged*. The computer was building Rust or running the web tests during most of it, so every time is an upper bound. **Train and Export by clicks** (`wt1m.parquet`, 1,000,000 rows × 5 columns, 11.1 MB): the Train button on a Model Builder design trained on every row, 3 epochs in 35 s to the end marker, loss 0.2042 → 0.129, accuracy 0.9175 → 0.9493, the console saying the table is read from the data engine a page at a time and 20% held out from every class; the page's heap 178 → 319 MB (not collected). The Export dialog, one format at a time: PyTorch script 1.7 s (a 13,018,426-byte zip: `whole_table_click_train.py`, `data.parquet` of 13.0 MB, requirements, readme), notebook 1.5 s (210,807 bytes), Keras / scikit-learn 0.8 s (a 12,898,320-byte zip with a 12.9 MB `data.parquet`), TensorFlow.js Node 2.8 s (a 12,379,383-byte zip with a 33.3 MB `data.csv`); 6 to 12 engine calls each, none failed, the slowest 1.1 s. The two Parquet files read back with 1,000,000 rows and the five columns (the PyTorch one with a `__split` column of 800,000 train and 200,000 validation, the classes 500,000 each). **Run from the files:** the PyTorch script from the zip on its own (`--epochs 3`) trained on the RTX 3050 (6 GB) in 53 s in the PyTorch environment: loss 0.3010 → 0.1288, validation accuracy 0.9499 over 200,000 rows, macro-F1 0.9499, confusion [[94983, 5017], [5011, 94989]], model, safetensors and ONNX saved, ONNX Runtime agreeing with PyTorch to 6e-08. The Node script from its zip trained over the whole CSV (3 epochs, validation accuracy 0.9497) and saved its model. **Not run:** the Keras script (that environment has no TensorFlow; only its data file was read). **PyTorch from a whole-table project:** *Write to the project folder* wrote 20 files (12.5 MB) in 5 s (6 engine queries, the slowest 1.1 s, the page's heap 251 MB, no error on the page); in the project, `self_check.py` said `ok` (47 s, most of it Python's start) and `train.py` ran the recorded run: `native-pytorch` on the GPU, 3 epochs in 42 s, the same losses as the script (0.3010 → 0.1288), validation accuracy 0.94986, weights, ONNX and a sample of predictions written. **Slicer over 10,000,000 rows** (Vite front end, five widgets, one slicer of seven regions; click to the last reply, the median of six after one clear): 1 region 330 ms, 2 → 505, 3 → 538, 4 → 670, 5 → 728, **6 → 894 (803–967), 7 → 962 (931–1,065)**; the first draw 6.8 s after the dashboard opened; the page's heap 493 MB. The sixth region was 980–1,014 ms before and is now under 1 s at its median; the seventh is under 1 s at its median with its worst draw above it. **Data Hub over the 1,000,000-row dataset** (Vite front end, a library of six datasets, 73 MB): selecting it shows a 500-row grid 0.7 s after the click (engine 274 ms, three queries of 5–8 ms); *Profile dataset* 1.7 s in the engine (16 queries, the slowest 466 ms; 2.5 s on the clock); *Open in Transform* reads 10,000 rows in 106 ms (0.9 s on the clock) and Transform then works on that sample (a sort on price sorted the 10,000-row sample and made no engine call: by design); *full* is refused with "1,000,000 rows is too many to preview in the browser." after 30 ms; a column menu's value list 300 ms (two queries of 117 and 146 ms); the 500-row grid scrolls from the first to the last row; the ERD opens in 41 ms (2.2 s on the clock), the 1,000,000-row table added to the model in 126 ms, its Data tab (`LIMIT 1000`) 18 ms with its last row 999, switching tables there 0.6–0.7 s; the page's heap stayed between 350 and 400 MB through all of it. **The model pivot panel** (in a window for the first time): two measures typed in the New measure dialog (dotted names need backticks: `SUM(dash1m.parquet.qty)` is refused with a message that says so) were run by the pivot and **failed in the DAX engine**, fixed by D-51 (`simpleFormulaToDax`); after the fix the first run reads the tables once, 2.7 s in the engine (17 calls; the 1,000,000-row table's first 200,001 rows in 160 ms, `DAX_PREVIEW_ROW_LIMIT`), 3.5 s on the clock, and a second run with two measures 72 ms in one call (0.9 s on the clock); the result is by region (the sum of `qty`: central 261,410, coast 264,515, delta 264,083) and the panel says it is "over the first rows of each table". **Date tables against text ones** (the same tables of 50,000, 100,000 and 200,000 rows with `day` as a date and as text; Vite front end): once the first draw is made, the medians for 1 to 7 regions are alike: 200,000 rows 636 / 423 / 413 / 419 / 423 / 439 / 437 ms with a date against 678 / 447 / 407 / 403 / 412 / 411 / 425 as text, 50,000 rows 485 / 300 / 310 / 310 / 302 / 295 / 299 against 467 / 315 / 303 / 302 / 307 / 310 / 314: **no penalty in the steady state**. The **first draw is not settled**: two series gave 4.8–15.9 s and 0.5–9.8 s for the six tables, in no order that follows the date column (the 200,000-row dated table took 15.9 s once and 6.8 s the next time, the text one 0.2 s and 9.8 s), so what was measured is that the first draw of a dashboard in this front end costs seconds and varies several-fold, not that a date adds to it. **Packaged build** (`npm run build` embedded in the release executable, the test profile with 13 datasets, heap measured after a collection): the library's heap 421 MB; selecting the 1,000,000-row dataset showed its grid in 0.57 s (engine 135 ms), Profile 1.4 s (16 queries), Open in Transform 115 ms, *full* refused, the ERD in 22 ms, both tables added in 113 and 307 ms, the pivot's first run 2.5 s in the engine (18 calls) and 3.3 s on the clock, its second 72 ms (0.9 s), the ERD's Data tab 13 ms, the heap 421 → 462 MB through all of it. The packaged build has no module imports, so no dashboard could be built in it: **the slicer and the date tables were not timed there.** **The page's heap per import** (packaged build, 13 to 20 datasets, after a collection): importing a three-row file raised it by **81, 69 and 110 MB** for three files in a row (and 85, 85 and 102 MB in an earlier series); a sampling profile put 57 MB of the live bytes in the JSON parse of the page's parsed tables and 18 MB in the records built from them, and counting arrays by length before and after one more import showed 12 more of 50,000 rows and 6 more of 100,000: the registry was read again at every change to the project and the old generations stayed reachable (D-51). With the parsed-table cache, in the rebuilt packaged app, the same three imports cost **108 MB, 0 and 9 MB**: the first is the cache filling, the next two are the growth gone. The Data Hub, ERD and pivot drive was run again in that app (same results: the grid 0.6 s, Profile 2.4 s in the engine, the pivot's first run 3.2 s in the engine and 4.0 s on the clock, its second 77 ms, no error on the page), and the heap after a collection was **174 MB with the library open and 215 MB with the pivot open, against 421 and 462 MB in the first packaged app**; the libraries were not the same (this one held the heap test's three extra imports on top of the first one's), so that is not a controlled comparison, only a sign that the old registries no longer pile up. (The first attempt to rebuild the packaged front end had failed without a word: the desktop's patch of `toLegacyDataSource.ts` no longer matched the changed lines, the build stopped, and the executable was made with the front end of the build before; the figures did not move, which is how it was found. `scripts/vite-studio.mjs` now follows the new lines, and the numbers above are from the app built after it.) **Not measured or not found:** the dashboard's slicer and the date tables in the packaged build; the registry's growth over many imports (it was measured over three); what keeps the old registries reachable (the holders in the heap were React effect records and the Studio shell's props); the first draw of a dashboard (above); the Keras script run; the DAX engine's one-filter-per-column replacement in `CALCULATE` (found, kept, D-51); a website export above 25,000,000 values, the 102 steps that do not fold and flows over inline datasets (by design).

**Sixth part (11 December), the row limit at 50,000, the Keras run, the registry, and the slicer in the packaged build (D-52).** Release Rust and the native engine, the test profile, a script driving the window through the DevTools port. **Limit 50,000** (the Vite front end; `lim100k.parquet`, 100,000 rows): the registry hands it over as `access: cursor, engineRead: true`; a PrepFlow filter ran in the engine (89,262 rows, 37–43 ms) and a PCA after it ran in the page on those rows (208–226 ms, the log saying the rows were read into the page for the step); a whole read through `openCursorForSource` and `readCursorFully` took the 100,000 rows in 332 ms; the Model Builder showed \"Train on every row, or on a sample\" and Train trained on every row, read 20,000 at a time (3 epochs, 2 s, accuracy 0.7284 → 0.9317, loss 0.4748 → 0.2162, no error; the console said the table is read from the data engine a page at a time and the model was not scored on rows). Not checked: the Data Hub grid for this table (the script's click did not open it; not looked into). A step that has to run in the page stops above 200,000 rows with the rows and the step's name (`prepflowEngine.live.test.ts` fakes `totalRows` to prove it; no 200,001-row file was made). **Keras on a table the engine wrote** (TensorFlow 2.21 in a Python 3.13 environment made for the purpose, 1.5 GB, deleted afterwards): a 6,000-row table made by the engine from the iris-mlp design, `data.parquet` by `writeTableFile`, the script from `buildKerasExport`: 6 epochs of 150 steps on 4,800 rows, accuracy 0.9652, loss 0.2673, validation accuracy 0.9675, validation loss 0.2493, the model saved; the test takes about 8 s and is skipped unless `DLWAY_TF_PYTHON` is set. It is 6,000 rows, not a million. **The registry:** after two forced collections the page's heap was 74.1, 75.3, 74.3, 74.4 and 74.4 MB after 0, 8, 16, 24 and 32 syncs of a 43-dataset project: the old registries are not kept (the growth seen before was uncollected garbage and the per-import parse that D-51 removed). **The slicer over 10,000,000 rows in the packaged build** (`npm run build` in the executable, started fresh, five widgets, one slicer of seven regions; click to the last reply, five orders of the regions so that no state repeats, every click five engine calls): `day` as text, medians of five, 1 to 7 regions **251 / 365 / 419 / 550 / 624 / 713 / 781 ms** (ranges 222–323, 312–390, 401–471, 541–576, 603–653, 693–869, 759–816); `day` as a date **276 / 419 / 575 / 676 / 785 / 886 / 1,064 ms** (256–313, 364–494, 513–613, 621–836, 756–992, 861–1,177, 916–1,114; four runs for the seventh region: one state made no engine call and is left out). So the date page is **about 10 % slower at one region, 15 % at two and 23–37 % at three to seven** (the text page 419–781 ms, the date page 575–1,064 ms), and the seventh region is under 1 s at the median for text and above it for the date. The two pages draw two files (`bench10m_text.parquet` and `bench10m_date.parquet`) in two separate runs of the app, so this is a difference between two series, not a controlled one; it is at 10,000,000 rows, 50 times the largest table of the fifth part's \"no penalty\" series (50,000 to 200,000 rows), which therefore does not carry over. The first draw of the date page: 6.5 s after the click (one engine call of 92 ms: about 6.4 s went before it); the page's heap 199 MB. The Vite series of the fifth part (330 / 505 / 538 / 670 / 728 / 894 / 962 ms, one order repeated) is not comparable one for one: a state that repeats is answered from the page's cache without asking the engine (0 calls, seen again here), and which series that touched was not checked. Two earlier attempts at this series stalled on my script (it waited for an engine call that a cached state never made, and once the studio frame was hidden, so no chart was asked for; the cause of the hiding was not found) and are not used. **Not measured:** a cold first draw free of noise (one measurement of the date page here; the text page's first draw was not timed), and the same series in the Vite front end with five orders. **Checks:** the model and parity suites for DAX, 38 files, 1,683 tests; the full web suite 11,483 passed with 4 failing tests and 2 failing files that are not from these changes (P03.S077, P01.S005, and the OCR and evidence tests that need `@napi-rs/canvas`'s binding), P20.N077 and P01.S028 pass alone and time out at their own 60 s while the machine is busy. **Not built:** a website export above 25,000,000 values (the file sits in the WASM heap and three steps copy it; a fix would be OPFS-backed writes or a streamed zip), the 102 non-folding PrepFlow steps in SQL, flows over inline datasets (JavaScript; at most 50,000 rows now).

**Seventh part (11 December), the website's export above 25,000,000 values through the browser's disk, and the cold first draw (D-53).** Headless Chrome 'google-chrome' under WSL with a profile of its own, the web repo's DuckDB-WASM (1.33.1-dev57, eh bundle, worker), a script that bundles the real code with esbuild; the packaged release build for the cold draws. **Prototype before the build:** `registerOPFSFileName('opfs://x')` then `COPY (...) TO 'opfs://x'` wrote 100,000,000 rows of two columns (792 MB) in 16.5 s with the whole browser at 1.1 GB resident, where `COPY ... TO 'x.parquet'` in the engine's memory ran out at 4.2 GB; a `File` got from the origin-private file system after the write is disk-backed and is read as a stream. **The first browser run of the real code failed:** the build asked `FileSystemFileHandle.prototype` for `createSyncAccessHandle`, which a worker has and the page does not, so the page answered no (in Chrome; the handle is a worker's in the others too) and the export stopped with the old 25,000,000-value message; the stand-in disk of the unit tests could not show it. The check is now a one-row Parquet file written once (`opfsWorks`). **With the real code** (`scripts/opfs-export-check.mjs`: `createEngine`, `buildPortableProject({ wholeTable })`, `writeProjectZip` into `createBlobSink`, the zip read back): 8,000,000 rows of 5 columns (4 and the split) = 40,000,000 values: table made in 1.7 s, project built in 6.9 s, 61.6 MB Parquet file, zip 61.7 MB in 0.2 s, SHA-256 of the entry read back in 0.3 s equal to the project's, `count(*)` 8,000,000 and the sums of two columns equal to the table's, the page's heap at most 278 MB, the file removed from the browser's disk after `release`; the script data file of the same table 2.1 s, 60.7 MB. 19,000,000 rows of 5 columns = 95,000,000 values: built in 16.2 s, 146 MB file, zip in 0.6 s, hash 0.8 s, heap at most 556 MB, all checks equal; the browser at most 2.9 GB resident (the 19,000,000-row table is in the engine's memory too). 50,000,000 rows stop at the 20,000,000-row ceiling (one byte per row for the split) with the message. **Cold first draw** (packaged build, 10,000,000-row dashboard, Text page, five fresh starts, 20 s after the window opened, every engine command timed in the parent page): click to tabs 1,381 / 1,523 / 1,072 / 1,180 / 1,264 ms; to the first engine call 2,049 / 2,341 / 1,812 / 1,822 / 2,011 ms; to the last reply **4,845 / 5,691 / 4,017 / 3,878 / 4,513 ms** (median 4,513); 14 calls each, the slowest 0.7-1.0 s (one `engine_open` of 542 ms in the first run); the page's heap 99-138 MB. **Not built:** the 102 non-folding PrepFlow steps in SQL (see D-53 for why none was folded), flows over inline datasets (JavaScript, at most 50,000 rows), a project folder written from a table above the ceiling (a zip only), the PyTorch script and notebook files above 25,000,000 values, Firefox and Safari runs of the disk path. **Checks:** `sha256Stream.test.ts` 8, `exportDiskData.test.ts` 6, the live tests of the whole project, the whole-table file and PrepFlow with a stand-in disk (`DLWAY_LIVE_DUCKDB=wasm`, 44 passed with 3 Python-gated skips in `__tests__/export` and the three live files), 12 portable files 137 tests, web `tsc` and eslint clean; desktop vitest 781, typecheck, `studio:check`, `studio:typecheck` (3 known), architecture.

**Eighth part (11 December), the export above 25,000,000 values into a folder, a script and a notebook, in four browsers, and three more steps in SQL (D-54).** **Folder, script, notebook:** a project folder is written from the browser's disk file (`readFileFrom`, planned files with a `blob`, the same new / same / ours / edited / foreign handling, the file hashed only when the size is equal), the PyTorch script's zip streams the data file, the notebook names it; `exportDiskData.test.ts` 10 tests with a fake folder. **Browsers** (`scripts/opfs-export-check.mjs`; 8,000,000 rows x 4 columns = 40,000,000 values; the page runs the real engine and export on load and reports; the browser is started with a URL and a profile of its own): Chrome 140 (Linux), Chrome 158, Edge 158 and Firefox 146 (Windows) pass every check: the zip entry's hash equals the project's, the Parquet file's rows and sums equal the table's, the folder written into an origin-private directory equals the engine's file byte for byte and a second export finds it unchanged, the script zip carries the data file byte for byte, the notebook names it, no file is left in the disk after `release`. Time to make the table / to build the project: Chrome 158 1.5 s / 7.2 s, Edge 1.4 s / 8.0 s, Firefox 5.6 s / 19.0 s. Firefox has no `showDirectoryPicker`, so its folder write was skipped (the page says so). Playwright's WebKit (Windows, build 2248) has no origin-private file system: the export stops with the ceiling's message, as designed. **Not run: Safari.** Playwright-core 1.63 hung on the installed Firefox and WebKit builds (a version mismatch), so they were started directly. One first run of the rewritten script on Linux Chrome hung for 600 s with its output piped to `tail`; the cause was not found, and four later runs passed. **Three folds**, each with a live test on a real DuckDB-WASM (`interpolateFold` 7, `ipConvertFold` 4, `advancedFilterFold` 4 tests) and checked by changing the SQL and seeing the tests fail (interpolation: the left branch of the nearest-cells pick, 4 tests failed; ip-convert: the 32-bit wrap, the whitespace class and the 15-digit limit, one test each; advanced filter: the `(?is)` flags, the `NOT COALESCE`, the `trim`, each caught; one boundary, 16 digits, was not in the tests until the check showed the mutation passed, and was added). Interpolation on DuckDB-WASM: 200,000 rows of three columns 343 ms linear and 462 ms quadratic, 1,000,000 rows 1,500 and 2,074 ms. Desktop: 10 cases added to `scripts/parity/prep-sql-cases.mjs` (157 cases over 89 steps agree between the JavaScript steps and DuckDB-WASM; the Rust test `prep_steps_fold_to_the_same_rows_natively` passes on the native engine over all 157; `prep-pandas.py` 0 of 151 differ). **Found:** PrepFlow's generated Python for Interpolation (pandas `interpolate`) gave 3 results unlike the step's (edge cells carried back, a spline for the quadratic); it was rewritten to follow the step and a real-Python test added. **Judged not foldable after reading the sources:** `date-difference` (`DATEDIFF` is not in `formula/sql.ts`; a text date is read in layouts of its own), `as-of-join`, `fill-series`, `describe-statistics`. **Correction:** the earlier statement that none of the 102 steps could be held equal to the page's result was written without trying; three were folded, the list is 99. **Not built:** the other 99 steps, flows over inline datasets (JavaScript, by design), Safari.

**Ninth part (12 December), five more steps in SQL, and the Python of two of them made to follow the step (D-55).** The user asked a sixth time for the items not built and said Safari is not needed. **Folds**, each with a live test on a real DuckDB-WASM and checked by changing the SQL one rule at a time: Add the source file and line of each row (`foldWrangle.ts`; 3 tests), URL parsing (`foldSpecial.ts`; 4 tests, one over 3,000 random addresses against `new URL`), As-of join (`foldSpecial.ts`, the right table as values and `ASOF LEFT JOIN`; 4 tests, with the state), Time between dates (`foldDates.ts`; 3 tests) and Pivot (`foldReshape.ts`; 5 tests; 8 changes to the SQL, each caught). Found by the checks: a NULL port made `AND port <= 65535` count a cell as plain (fixed with `COALESCE`); a text fill on a true/false value column raised a type error (a text fill now needs a text value column); an empty right column arrives from the step's `fit` as `[]`, not as missing; the seconds check in Time between dates was redundant (a change to it passed) and was removed. All 26 `*Fold.live.test.ts` files pass (144 tests); the web unit tests pass (2,042; one OCR job test timed out at 5 s while the machine was loaded and passes alone, 9 of 9). `tsc` and `eslint` are clean on the changed files. **Desktop:** 18 cases added (175 cases over 95 steps, all agree between the JavaScript steps and DuckDB-WASM; the Rust test `prep_steps_fold_to_the_same_rows_natively` passes on the native engine over all 175). `prep-pandas.py` found that PrepFlow's generated Python of Pivot (pandas `pivot_table`) and of URL parsing (`urlparse`) did not give the step's table (7 of the new cases differed: the column names, a header with no value dropped, the `extract` setting ignored); both were rewritten to follow the step for the plain forms, and to refuse with "run this step in the Browser runtime" what they do not write; two real-Python tests added; the whole Python parity file passes (23 tests, 875 s) and `prep-pandas.py` reports 0 of 162 differ. Tier 1 is **98 of 192**, tier 2 24, tier 3 70. **Not folded:** `autocorrelation` (needs the partial-autocorrelation recursion), `resample-series` (group keys, fills and aggregations in the step's own order), `compare-tables` and `consolidate` (the fold plumbing handles join and union only, and their text equality rules are the step's own), `signal-*` (sessions and gap bridging), `drift-detection`, `schema-discovery`, `promote-header`, `fill-series`, `describe-statistics`. **Not built:** the other 94 steps, flows over inline datasets (JavaScript, by design).

**Tenth part (12 December), ten text steps in SQL by value, and the Python of three of them made to follow the step (D-56).** The user asked a seventh time for the items not built. **The method:** the steps whose answer for a cell depends on that cell alone (Stemming, Regex extraction, Text Tokenization, Text Tokens, Detect Language, Score Sentiment, Phonetic fingerprinting in add-column mode, Spell-check against a list, Extract Keywords with RAKE as a column, Tag Text with columns) are not written again in SQL. `foldByValue.ts` reads the column's distinct texts with their row counts (at most 20,000), runs the step's own `fit` and `transform` on them, joins the answers back as a table of values, and works out again only the note the step writes. The first run of the tests found the design's own edges: a null stays null (the join finds no key), a note that counts matches has to be recomputed from the pattern (a group that took no part is empty in the answer), the whitespace vocabulary has to be counted from the distinct texts weighted by their row counts, and the spell-check's list from a column has to be trimmed with JavaScript's white space class. **Proof:** `byValueFold.live.test.ts`, 10 tests on a real DuckDB-WASM; 34 changes made to the folds on purpose, 30 fail a test (3 only after the tests were strengthened: a list value seen once, a padded copy that only a JavaScript trim merges, a UUID among the columns to check), 4 are unreachable because the step refuses first. Of the 78 files of `__tests__/live` run with DuckDB-WASM, 44 passed and 32 were skipped (they need Python or the native engine); two failed on the first run, `wholeTableFile` (a 10 s hook timeout while many files started at once; it passes alone, 6 of 6) and `prepflowEngine` (it needed a change, below; 5 of 5 now). `tsc` and `eslint` are clean. Web unit tests (preprocessing, dataHub, parity): 3,668 pass; three fail, none by this work: an OCR job test that timed out at 5 s under load (passes alone), and two that fail in this WSL Node with and without the new folds (the sort of `Eve` and `Élodie`, and the Windows-1252 byte 0x80, a Node/ICU build matter). **A test that had to change:** `prepflowEngine.live.test.ts` used three of these steps as the ones that run in slices and a fourth as the one that runs in the page; they fold now, so it uses Build structured and Fuzzy clustering. **Desktop:** 21 cases (a new table of sentences), 195 cases over 105 steps, all agree between the JavaScript steps and DuckDB-WASM; the Rust test passes on the native engine over all 195. `prep-pandas.py` found that PrepFlow's Python of Stemming, Text Tokenization and Phonetic fingerprinting did not give the step's table (5 of the first 17 cases); the three were rewritten rule for rule (JavaScript's white space, the djb2 hash on UTF-16 units in 32-bit arithmetic, the vocabulary by count and first place, the step's Soundex with the H and W rule, the cluster mode), the runner was made to count an error in those four steps as a difference (it skipped them without a word), and 15 of 16 changes made to the Python on purpose are caught (the sixteenth is the same number by arithmetic); it now reports 0 of 183 differ. The strict runner also listed three PrepFlow Python failures that are not these steps': IP address conversion on a padded address and on `167772161.0`, and the cast to whole number on a column with an empty cell (not fixed). Tier 1 is **108 of 192**, tier 2 20, tier 3 64. **Not folded, read and left:** `fill-series` (its main use is dates, which the page reads as milliseconds from an engine column), `parse-values`, `schema-discovery` and `promote-header` (their type guess is `Date.parse`, which SQL cannot be held to), `fuzzy-cluster`, `text-similarity`, `topic-model` and `tfidf-vectorize` (they read the whole column), `build-structured` (a document made from several columns). **Not built:** the other 84 steps, flows over inline datasets (JavaScript, by design).

**Eleventh part (12 December), a saved recipe folds in SQL, and the Python of IP address conversion and Data type casting made to follow the step (D-57).** The user asked an eighth time for the items not built. I re-read the groups for what could still be built exactly and found three. **Run a saved recipe** folds when every step of the recipe does: `foldRecipe.ts` folds the recipe's steps (with the values given to its parameters) one after the other onto the query of the one before, asks before each what the step in memory asks (no second table, no background step, no empty setting, no missing column, no unreadable formula), checks that the engine can bind each query, and writes the step's one line as the step does; 8 tests on a real DuckDB-WASM (`recipeFold.live.test.ts`), each guard removed in turn (all fail a test except the ones no step reaches). **The two Python twins** that the tenth part had listed as not fixed: IP address conversion and Data type casting now follow the step for plain forms and say "run this step in the Browser runtime" for the rest; two tests in a real Python (exact equality), and both steps are in the desktop runner's strict set (`prep-pandas.py` 191 cases, 0 differ); of 31 changes made to that Python on purpose 23 are caught and 8 give the same table. Desktop: 3 cases for the recipe and 5 for the two Python twins (201 cases over 106 steps, JavaScript = DuckDB-WASM = native DuckDB, the Rust test passes). **Read again and left:** the 13 image steps (they decode with `createImageBitmap` and `OffscreenCanvas` in the browser and store each result on the browser's disk under a random key: there is no column of values for a query to hold), `build-structured`, `apply-per-group` and `custom-code`. Tier 1 is **109 of 192**; the other 83 stay as plan 04 names them.
**Twelfth part (12 December), nineteen report steps fold by running the step's own code on the columns they read (D-58); the merge of the desktop's master pushed.** The user asked a ninth time for the items not built, and to fix the desktop's merge conflicts and push (only `src/studio/VENDOR.json` was mine to resolve: the four conflict hunks took the web commit and the hash of each vendored file as it stands, 30 more stale hashes were refreshed, the file is LF as the index's stages are, `studio:check` passed, the full checks passed, `cargo test --lib` gave 1,017 passed, 0 failed, 19 ignored, the merge commit 5e8715c was pushed with no force). The report steps had been left because their numbers could not be held to the step's to the last digit in SQL; this part does not write them in SQL. **`foldReport.ts`** reads only the columns a step names, runs the step's own `fit` and `transform` on them in the page and writes the report into the query as values, so the step is one query with its neighbours and the steps after it fold on the report; the cost is that the columns are read into the page (up to the page's 200,000 rows and 2,000,000 values; above that the step stays in memory and stops with the reason, as before). Nineteen steps: Descriptive Statistics, Statistical Test, Regression, Fit Distribution, Bootstrap interval, Autocorrelation, Forecast, Linear Solver, Resample, Graph Analysis, Shortest Paths, Association Rules, Cluster Quality, Event Paths, Time Windows, Topic Model (the words), Spectrum, Spectrogram, Window features. **Measured** (DuckDB-WASM on Node, 200,000 rows, read + step + write; not in a window): 189 ms to 786 ms for the cheap ones (Autocorrelation 189, a Welch test 248, Descriptive Statistics of a column 350, Fit Distribution 718, Regression 786), 2.6 s Cluster Quality, 10.5 s a one-way analysis of variance and 24.6 s a bootstrap of 2,000 resamples (the step's own code, run in the page as it is when the step stays in memory; the page is blocked for that time either way). `reportFold.live.test.ts`: 17 tests, the table and the note equal to the step's, with columns the step must not read in the table; 17 guards broken on purpose, 13 fail a test, 4 do not (the two limits alone, each checked by the other; the guard for a fitted state, which no one of the 19 has; reading the dates too, which gives the same report). The folds suite of the web (every fold's live test and the data-hub tests, 223 files) passes except `P03.S077` (the sort order of text, which fails the same with the new folder not registered) and one test that timed out under load and passes alone (`P01.S028`). Desktop: 31 cases, 230 over 125 steps (201 over 106), JavaScript = DuckDB-WASM = native DuckDB (the Rust test passes), `prep-pandas.py` 220 cases, 0 differ; found on the way that Descriptive Statistics with no column named counts a column of true and false as a number column, which the Data Hub's pandas leaves out (the case with such a table is held to the step and the SQL; the step was not changed). **Read again and left:** Goal Seek and What-If Table (a formula reads columns by name inside itself, also through functions that take names), Decompose, Detect changepoints, Fill series, the signal steps that add a channel and the steps that add a column for each row (they carry the table on), and the steps with a fitted state. Tier 1 is **128 of 192** (109 in SQL, 19 report folds); the other 64 stay as plan 04 names them.

**Thirteenth part (12 December), sixteen more steps fold by writing columns into the table (D-59); the commit of the merge was amended (no attribution line) and pushed.** The user asked a tenth time for the items not built. Before that they asked that the merge commit carry no attribution line: it was amended to 97625fa (same tree and parents as 5e8715c) and pushed with `--force-with-lease`. The twelfth part had left the steps that add or replace columns, Goal Seek and What-If Table, Fill series and Drift detection, on the ground that a run on the columns they read cannot say where in the table a replaced column goes; that was wrong, because the step's own result says where each column goes. **`foldReport.ts`** gets steps that keep every row (`keepsRows`): the columns the step reads are read, the step's own code runs on them in the page, and the query is the table, numbered by its own row order, joined to a table of values that holds only the columns the step added or changed. Eight signal steps (Detrend, Calibrate, Filter, Notch, Smooth, Despike, Envelope, Peaks), Decompose, Change points, Fill series, Text similarity, Fill from the other columns, Goal Seek, What-If Table and Drift detection (which keeps its reference as the step's state and applies a given one): tier 1 is **144 of 192**; Regression's fitted columns and the topic of each text fold too. **Measured** (DuckDB-WASM on Node, 50,000 rows): 95 to 500 ms to fold the cheap ones, 1.1 s STL, 1.7 s PELT, 1.05 s the similarity of 5,000 texts, 0.9 s the nearest-rows fill of 5,000 rows; running the query with the values of one to three new columns 0.4 to 2.1 s (0.8 to 6.2 MB of SQL). `writeColumnsFold.live.test.ts`: 14 tests; 21 guards broken on purpose, 17 caught (the four not caught are named in D-59). The web's `__tests__/live` folder: 267 passed, 1 failed (`sortKeyFold`, which fails the same without the new folds). Desktop: 18 cases, 248 over 140 steps, JavaScript = DuckDB-WASM = native DuckDB (the Rust test passes after an 18-minute release build), `prep-pandas.py` 236 cases, 0 differ. **Not built:** the other 48 (plan 04); the steps that fit on the train rows were not extended (the fold would have to read the `split` column, learn from the train rows and hand a fitted model back as the state).

**Fourteenth part (12 December), the steps that fit on the train rows, Relational features and Parse values fold (D-60).** The user asked an eleventh time for the items not built. The thirteenth part had left the six steps that fit on the train rows on the ground that the fold would have to read the `split` column, learn from those rows only and hand a fitted model back as the state; **all three were done**, in `foldReport.ts`, with the machinery Drift detection already had (the state handed back, and applied when given). `cluster-rows`, `detect-anomalies`, `pca`, `project-rows`, `select-features` and `learn-rules` fold, with the columns a projection replaces or a selection drops left out of the query (`mayDrop`); `relational-features` folds with its lookups as the state, and `parse-values` folds for numbers. Tier 1 is **152 of 192** (109 in SQL, 43 not); tier 2: 16, tier 3: 24; the other 40 are named in plan 04 (one of the seven "models fitted on the train rows" is left: `cluster-features`, which needs a worker). **Proof:** `writeColumnsFold.live.test.ts` 19 tests (the train-row steps with and without a `split` column, a state applied to another table and to one that lacks a column, Relational features, Parse values); 16 guards broken on purpose, 13 caught (the three that were not are named in D-60); the web's `__tests__/live` folder 272 passed, 1 failed (`sortKeyFold`, the same without the folds), and the 2,039 non-live `dataHub` and `preprocessing` tests pass. Three older live tests (`fittedStates`, two in `prepflowEngine`) used PCA as "a step that stays in memory" and now use Cluster features and Build JSON / XML by group. Desktop: 15 cases, 262 over 148 steps agree in JavaScript, DuckDB-WASM and native DuckDB (the Rust test passes), `prep-pandas.py` 249 cases, 0 differ. **Found on the way:** PrepFlow's generated Python of PCA does not give the step's table (component names `pca_1`, `pca_2` against `pca_0`, `pca_1`, the median against the mean for an empty cell, no scaling), so its case is not held to the runtime; the Python was not changed. **Not built:** the other 40 (plan 04); times were not measured for the new folds.

**Fifteenth part (12 December), the steps that take the whole table and the steps that read two tables or more fold (D-61).** The user asked a twelfth time for the items not built. The fourteenth part had left 40 steps; of them **15 were done**, with the report-fold machinery of D-58 to D-60 (`foldReport.ts`): `promote-header`, `merge-duplicates`, `signal-resample`, `parse-structured`, `apply-per-group`, `build-structured`, `flatten-hierarchy`, `resample-waveform` and `label-noise-diagnostics` on the table they are given, and `compare-tables`, `consolidate`, `blend-data`, `scd-merge`, `record-linkage` and `geocode-places` through a new `foldMultiReport`, which reads each input table whole and is used by PrepFlow's graph and by Transform's second table. Tier 1 is **167 of 192** (109 in SQL, 58 not); tier 2: 12, tier 3: 13. **Built on the way:** a limit on characters (`MAX_REPORT_CHARS`), text and JSON columns written as `VARCHAR`, and a guard for a column a step writes at the end that it also reads (the first run of `build-structured` with an output named like a column it reads folded in place while the step in memory moves it last). **Proof:** `wholeTableFold.live.test.ts` 9 tests and `multiTableFold.live.test.ts` 8 tests; 18 guards broken on purpose, 18 caught (one test had to be added: the read limit was only tried with one big table); the web's `__tests__/live` folder 290 passed, 1 failed (`sortKeyFold`, the same without the folds), 234 skipped; 2,181 non-live tests pass; `tsc` clean; `eslint` no error. Several premises of my own tests were wrong and were corrected against the step in memory rather than the fold (a `merge-duplicates` table of 100,001 rows folds, since only its output is a report and the read limit is 200,000; `apply-per-group` by row with an empty amount has a column with no type and stays in memory; the label of `label-noise-diagnostics` must be text). Desktop: 22 cases, 284 over 157 steps agree in JavaScript, DuckDB-WASM and native DuckDB (the Rust test passes), `prep-pandas.py` 269 cases, 0 differ. **Found on the way:** PrepFlow's generated Python of Label noise diagnostics does not give the step's columns, and its runtime stops on a column of waveforms; neither was changed. **Not built:** the other 25 (plan 04: pictures 13, `mel-spectrogram`, `cluster-features`, `fuzzy-cluster` and `tfidf-vectorize` / `sentence-embed` (all in a worker), SMOTE and its hybrids, NearMiss and data valuation, `schema-discovery`, `custom-code`); times were not measured. Nothing is committed or pushed.

**Sixteenth part (12 December), the steps the graph hands to a worker, and the resamplers, fold (D-62).** The user asked a thirteenth time for the items not built. The fifteenth part had left 25 steps and named nine of them as needing a worker or as resamplers; **reading them showed the reason was wrong**: `workerRequired` is a hint (the graph hands the step to a worker when one is ready and otherwise runs it on the main thread, Transform's window never uses one, and none of the nine uses the worker's `tf`), and what the fold needed was a bound on the table. **Built:** `cluster-features`, `tfidf-vectorize`, `fuzzy-cluster`, `mel-spectrogram` (column folds with the model as state), `smote`, `smote-enn`, `smote-tomek`, `near-miss` (report folds of the whole table, on the train rows alone, the others following; training-only, so never applied from a state) and `data-valuation` (a last column), each run in the page up to a bound I measured with the step's own code (SMOTE 5,000 rows 0.6 s, but 20,000 rows 10.8 s and 100,000 rows 353 s: the steps are quadratic). Tier 1 is **176 of 192** (109 in SQL, 67 not); tier 2: 3, tier 3: 13. **Also built:** multi-table cases in the desktop's parity harness (`with`), which the fifteenth part had said it could not do: the six two-table steps now have 11 cases, and since their result is a report of values, the Rust test replays the query as it is. **Proof:** `workerStepFold.live.test.ts` 6 tests; 21 guards broken on purpose, 19 caught (the two that were not are redundant or change a count by one: named in D-62); the web's `__tests__/live` folder 297 passed, 1 failed (`sortKeyFold`, the same without the folds), 234 skipped; 2,181 non-live tests pass; `tsc` clean; `eslint` no error. Desktop: 310 cases over 172 steps agree in JavaScript, DuckDB-WASM and native DuckDB (the Rust test passes), `prep-pandas.py` 284 cases, 0 differ. **Found on the way:** the generated Python of NearMiss, Data valuation, Label noise diagnostics and Fuzzy string clustering did not give the step's table and was **fixed**; the Python of SMOTE and its hybrids (imbalanced-learn), Cluster distance features (scikit-learn), TF-IDF (scikit-learn) and the waveform steps (scipy) does not either and was **not changed** (those cases are `prepflowPython: false`). **Measured** (Node, not a window): the folds take 0.2 to 0.8 s to build and 0.03 to 1.2 s to run at their bounds; the D-61 folds 0.07 to 0.36 s and 7 ms to 0.8 s (figures in plan 04). A stray fact the measurement gave: the report limit, not the time, is what stops a k-means (20,000 rows at 8 clusters) and a TF-IDF (about 330 documents at 600 terms). **Not built:** the other 16 (pictures 13, `sentence-embed`, `schema-discovery`, `custom-code`: each with its reason in plan 04). Nothing is committed or pushed.

**Seventeenth part (13 December), the last 16 steps fold: the person's code, the language model, the pictures and the types (D-63).** The user asked a fourteenth time for the items not built. The sixteenth part had left 16 steps and gave a reason for each; **reading the reasons again showed the common one was wrong too**: they all wait on something the page has (a sandbox worker, a model, the canvas) and the pipeline awaits exactly that when it runs them, so the fold can. A new `Spec.async` runs `fitAsync`/`transformAsync` in the page. **Built:** `custom-code` (JavaScript and Python), `sentence-embed`, the 13 picture steps and `schema-discovery` (a narrow fold, `foldSchema.ts`: only a whole-number column called a decimal one, as a cast; everything else stays in memory). **Repaired:** `sentence-embed` threw a TypeError in the runner before this (its synchronous `transform` had been left a stub); and PrepFlow's engine path dropped `df.metadata`, so `image-resize` lost the shape the model builder reads. Tier 1 is **192 of 192** (110 in SQL, 82 that run the step's own code). **Also built:** the generated Python of SMOTE and its two hybrids, Cluster distance features, TF-IDF, Resample waveform and Mel spectrogram follows the step now (11 cases no longer skipped; real pandas runs 154 of 284 cases through PrepFlow's runtime, 0 differ). **Proof:** `asyncStepFold.live.test.ts` 19 tests, 17 guards broken on purpose, all caught; the live folder 316 passed, 1 failed (`sortKeyFold`, as before), the non-live run 11,178 passed and 5 failed (four timeouts under load that pass alone, and the stale P03.S077); desktop 312 cases over 173 steps agree in JavaScript, DuckDB-WASM and native DuckDB (the Rust test passes). **In browsers and in the window:** `scripts/async-fold-check.mjs` runs the steps in headless Chrome 158, Edge 158 and Firefox 146 with the real engine, canvas, OPFS, sandbox worker and Pyodide: 26 checks each, all equal to the step (Firefox is 6 to 10 times slower with pictures, the step as much as the fold); with `--model` also the real MiniLM (dimension 384). The fourteenth ask's follow-up ran the same page inside the desktop window (`scripts/real/async-fold-window.mjs`: release Rust with the front end from Vite, native DuckDB, WebView2, Python through the project's kernel): 27 checks, all equal; times in D-63. **Found:** a Python check that passed because both runs failed the same way (no project open): the page now asserts the code's own columns. `imbalanced-learn` is no longer a requirement of PrepFlow's Python. **Not done:** the packaged exe's security policy, Safari (dropped); flows over inline datasets above 50,000 rows stay JavaScript by design. Nothing is committed or pushed.

**Eighteenth part (13 December), the four limits D-63 left (D-64).** The user asked a sixteenth time for the items not built: inline datasets, the 200,000-value result limit, the narrow Schema Discovery fold and Custom Code running twice when its result cannot become a query. **Built:** (1) a fold's result above 200,000 values is written into the engine as a table (`foldStore.ts`: `fold_p_<hash>` for a report, `fold_n_<hash>` with `_rn` for columns; exact values, content-addressed, up to 20,000,000 values a result and 60,000,000 kept per engine handle, oldest dropped first; **about 3 s per million values written in DuckDB-WASM**), so Custom Code and Sentence Embedding over the old limit fold; (2) `heldRuns.ts` hands the run of a step whose fold refused after it ran (result or error) to the in-memory path once, so the person's code is not run a second time; it matches only a table equal to the fold's (always for Custom Code, for Sentence Embedding and the picture steps only when the table has no other columns); (3) Automated Schema Discovery converts values now (numbers, whole numbers, true/false, only when no value changes; a date label or a number turned into text stays in memory) and folds as a cast with a check against the step's own values; (4) an inline dataset's flow can run in the engine with `localStorage["dlway.prepflow.inlineEngineMinRows"]`. **Measured, and why (4) is off by default:** the engine path takes 2.5 to 3 times as long as the JavaScript steps at up to 50,000 rows, in DuckDB-WASM and in Node's DuckDB, so the page's own path stays the default; "above 50,000 rows" cannot occur, since the page holds at most 50,000. **Found:** the first desktop parity run after the change had two pandas cases differ (Soundex and spelling clusters of the `texts` table): reading every table whose name starts with `text` as text made its `id` text; it is `textNumbers` alone now (284 cases, 0 differ). One live test that expected PCA over 200,500 rows to be refused passed for the right reason (PCA's output is a table of the engine now) and was moved to a step that still stays in memory. **Proof:** 22 new tests (7 + 3 + 6 + 6 in `asyncStepFold`), the live folder 328 passed and 1 failed (`sortKeyFold`, as before), the non-live run 11,189 passed and 1 failed (P03.S077, stale); desktop 315 cases over 173 steps agree in JavaScript, DuckDB-WASM and native DuckDB, `prep-pandas.py` 0 of 284 differ. **In browsers and in the window:** `scripts/async-fold-check.mjs` got three checks (a Custom Code result of 250,000 values, Custom Code that cannot be a query run once, Schema Discovery over texts) and passes all 29 in headless Chrome 158, Edge 158, Firefox 146 and in the desktop window (native DuckDB, Python through the project's kernel); the 250,000-value result (2,500 rows of 100 columns) is a table of the engine in 0.8 s in Chrome and Edge, 4.2 s in Firefox, 1.4 s in the window (the step alone 0.05 s); the run-once check fails ("the code ran 2 times") when the held run is switched off. **Not done:** the packaged exe, a result at the 20,000,000-value ceiling in a browser; dates as a fold's result and Python for Schema Discovery in PrepFlow's runtime (both built in the nineteenth part); a held run for a step that reads fewer columns than the table has. Nothing is committed or pushed.

**Nineteenth part (13 December), dates as a fold's result and Schema Discovery's Python (D-65).** The user asked a seventeenth time for the items not built: dates as a fold's result and Schema Discovery's Python in PrepFlow's runtime. **Built:** (1) a column of dates is written into a fold's result as the dates it holds (`foldStore.ts`: each cell read as the moment the steps read it as; a DATE when every moment is a whole day, else a TIMESTAMP; years 1 to 9999, whole milliseconds; a text no date reader reads, a fraction or a truth value refuses the fold and the step runs in memory, once), in reports, in joined columns and in the big-result tables, so `parse-values` as dates, `fill-series` and `forecast-series` over dates, `promote-header`, `merge-duplicates`, `compare-tables`, Custom Code returning dates and Schema Discovery's date labels fold; (2) PrepFlow's Python of Automated Schema Discovery does what the step does (the type the values say, the type the settings give, the cast of Data type casting, `007` and `1e3` kept as text, a pandas date column kept) instead of returning the dtypes, and says "run this step in the Browser runtime" for what it cannot decide (a text with a digit in it that a browser's `Date.parse` may read by its own rules, unless another value of the column is no date; a cell that is not text, a number or true/false). **Found:** the in-memory step turned a column of engine dates (milliseconds) into decimal numbers, because the inference calls a count of milliseconds a number: fixed in the step (`fit` keeps a `datetime` column) and held by a test that fails without it; the first run in Chrome found that an empty text in a date column differed from the engine's empty cell, which is the stated rule now (equal by moment, an empty text is an empty cell); reading the cases through pandas showed the Python refused a column as a whole when one value was undecidable even though another value settled it (a word with no digit), so it now decides each value and lets any value that is no date settle the column; the test that I first wrote with `dfFromRecords` was wrong for a text of numbers (it turns it into numbers: the table is built by hand now); and `prep-pandas.py` compares numbers as numbers (`007` equals `7.0`), so it cannot hold the type of a column: the real-Python test in the web repo does, cell for cell. **Proof:** `dateFold.live.test.ts` 11 new tests, `asyncStepFold` 26, eight other fold test files converted from "a date result stays in memory" to "the fold is the step's, by moment", two real-Python tests (pandas 2.3.3) for the Python twin; nine guards for the dates and five for the Python broken on purpose and caught (two more attempts hit the wrong place in the file and were redone); `tsc` clean, `eslint` no error; the `__tests__/live` folder 340 passed, 1 failed (`sortKeyFold`, as before), 236 skipped; the whole non-live run: 11,191 passed and 5 failed in the first full run, of which P03.S077 (stale, as before) fails alone and the other four (`p01-ingestion`, three in `kernel.test.ts`) passed when run alone, so they were load, not the change. **In browsers and in the window:** `scripts/async-fold-check.mjs` 33 of 33 in headless Chrome 158, Edge 158 and Firefox 146 and 34 of 34 in the desktop window. **Desktop:** 326 cases over 173 steps agree in JavaScript, DuckDB-WASM and native DuckDB; `prep-pandas.py` 290 cases, 161 through PrepFlow's runtime, 0 differ; vitest 786, `studio:check`, `typecheck` and the architecture check pass. **Not done (all but the year range and the packaged exe built in the twentieth part):** a column called a date whose cells are numbers written as text, a column called `unknown`, a date outside the years 1 to 9999, a Python decision for text a browser may read as a date by rules of its own, a held run for a step whose fold reads fewer columns than the table has, a result above 20,000,000 values, the packaged exe's run. Nothing is committed or pushed.

**Twentieth part (13 December), what D-65 left unbuilt (D-66).** The user asked an eighteenth time for the items not built: a Schema column labelled a date whose cells are numbers written as text, a Schema column labelled `unknown`, a Python decision for date text only a browser reads, a held run for steps whose fold reads fewer columns than the table has, and results above 20,000,000 values. **Built:** all five (`docs/mvs/decisions.md` D-66). **What the first two were:** my D-65 wording was loose; the refusals were the label `datetime` on cells no date reader reads, a column of numbers given the text type (the step's `5` against the engine's `5.0`) and the label `unknown`. The first is written as empty cells and a count (a note in the step's own words), the second from the step's own values, the third by design: the engine cannot hold the label and the step never gives it (a label that is not one of the five offered is ignored, an inference of `unknown` keeps the type). **Found:** `Room 5` is a date to `Date.parse` (V8 pads the missing day and month with 1: 1 May 2001) and the inference called such a column `datetime`; no date reader reads it, so it is kept, with a note. **The Python:** a port of V8's `Date.parse` in the runtime, checked against Node on 1.6 million generated strings (the first 300,000 gave 676 differences, every one with U+2028, which V8 does not count as a space) and in seven time zones for the texts whose answer depends on the machine; it is V8's reading (Chrome, Edge, Node), not Firefox's. **Measured (the CSV writer, DuckDB-WASM in Node, one column of decimals):** 0.14 s per million values for the read, 0.6 to 0.8 s per million with the hash that names the table (the old INSERT writer: 3 to 7 s per million); 25,000,000 values in 19 s, 100,000,000 in 62 s, 300,000,000 in 186 s; 500,000,000 refused after 72 s with the engine alive; a 30,000,000-value result in a browser 15 s in Chrome, 23 s in Edge, 21 s in Firefox. **Found by the full live run:** the CSV writer was refused by the engine's limit of 2 MB for a line of a file (`max_line_size`), so a result with long texts (Build JSON / XML over a whole table, waveforms as text) stayed in memory; the limit is set from the longest line of each file now (a test, a browser and a window check). **Held run:** `heldRuns.ts` keeps the columns the run read and where the fold puts the result (`placement.ts`, one rule for the fold and the held run); a mutation that makes the matcher compare the whole table, or place at the end, is caught. **In browsers and in the window:** 40 of 40 in headless Chrome 158, Edge 158 and Firefox 146 (with `--big`), 39 of 39 in the desktop window twice; an earlier window run had one failure of a picture check (a stored picture named `…002` for `…001`), not reproduced. **Desktop:** 330 cases agree in JavaScript, DuckDB-WASM and native DuckDB; `prep-pandas.py` 294 cases, 165 through PrepFlow's runtime, 0 differ. **Not done:** a date outside years 1 to 9999 (by design), Firefox's own reading of legacy date text in the Python, the packaged exe's run. Nothing is committed or pushed.
