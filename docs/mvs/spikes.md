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
