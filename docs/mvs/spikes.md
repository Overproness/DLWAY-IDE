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
