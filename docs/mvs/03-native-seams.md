# 03 — Native seams (P2)

> **Audit, 4 December 2026.** N-1, N-3, N-9, N-11 done; N-10 done another way (D-8). Not built: Hugging Face (N-5), the Jobs panel (N-12), trust gates (N-13), MySQL and SQLite. The AI relay cannot be configured (N-7). All items: [STATUS.md](STATUS.md).

The desktop implementations behind the Studio's web-only seams: files, secrets, network, databases, AI, research fetching, Python environments, the Jupyter kernel and the GPU runner. Estimate: **31–34 developer-days**, mostly developer B, sprints S1–S5.

**One principle keeps this small:** the desktop's API handlers are the web's route handlers ported to TypeScript (they run in the WebView, in `src/studio/desktop/api/`), and Rust does only what the WebView cannot: reach the network without CORS, keep secrets, talk to databases, manage processes and touch the disk. So most of a handler is copied logic from `DLWAY/app/api/studio/**/route.ts`, and the Rust side is a few general commands.

| ID | Task | Layer | Estimate |
|---|---|---|---|
| N-1 | `fsx`: file access for the File System Access polyfill | Rust | 3 d |
| N-2 | Secrets in the OS keychain | Rust | 1 d |
| N-3 | `egress`: CORS-free HTTP with an allowlist and secret injection | Rust | 2 d |
| N-4 | Kaggle handlers | TS | 1.5 d |
| N-5 | Hugging Face handlers and token | TS | 1 d |
| N-6 | Databases: PostgreSQL, MySQL, SQLite | Rust + TS | 4 d |
| N-7 | AI relay on the IDE's provider settings | TS (+ existing Rust) | 3 d |
| N-8 | Research: arXiv, OCR, tasks | TS | 1.5 d |
| N-9 | Python environments (`domain/pyenv`) | Rust | 5 d |
| N-10 | Local Jupyter Server, the Studio's Python runtime, the kernel-backed `pyodide-worker.js` | Rust + TS | 4.5 d |
| N-11 | "Train on GPU" hand-off to the portable runner | TS | 2 d |
| N-12 | Long-running processes as IDE jobs | Rust + TS | 1.5 d |
| N-13 | Workspace trust gates | TS | 0.5 d |

All Rust goes in `src-tauri/src/domain/studio/` and `src-tauri/src/domain/pyenv/`, with thin commands in `application/commands/studio.rs` and `pyenv.rs`, registered in `lib.rs`. All TS that calls Tauri goes in `src/studio/desktop/platform/`.

---

## N-1 `fsx`: file access (3 d)

Backs the polyfill in [02 H-8](02-studio-host.md#h-8-file-system-access-polyfill-and-storage-overrides-4-d).

| Command | Does |
|---|---|
| `fsx_allow(root)` | Adds a folder the person picked (dialog) to the session's allowed roots; also allows it on the asset protocol scope (`app.asset_protocol_scope().allow_directory`) for range reads |
| `fsx_stat(path)` | kind, size, modified time; `NotFound` as a typed error the polyfill turns into `DOMException("NotFoundError")` |
| `fsx_list(path)` | entries with kind (one level) |
| `fsx_read(path, offset?, length?)` | raw bytes as `tauri::ipc::Response` (no JSON number arrays, no base64) |
| `fsx_mkdir(path)` | create one directory |
| `fsx_remove(path, recursive)` | delete; refuses the root itself |
| `fsx_write_open(path, keep_existing)` → id | opens a write session on `<name>.dlway-tmp-<id>` in the same folder |
| `fsx_write(id, position?, bytes)` | raw request body (`tauri::ipc::InvokeBody::Raw`), not JSON |
| `fsx_write_truncate(id, size)`, `fsx_write_close(id)`, `fsx_write_abort(id)` | close renames over the target (atomic on the same volume); abort deletes the temp file |
| `fsx_disk_free(path)` | free bytes on that volume (for the quota overrides) |

**Path guard** (one function every command calls): canonicalise; the path must be inside an allowed root: the open workspace roots (from the IDE's workspace state), `~/.dlway/studio/`, or a root added by `fsx_allow` this session. Reject `..` after canonicalisation and symlinks that point outside. Errors are sentences: "DLWAY can only open files inside the open folder."

**Tests**: allowed/denied paths (including a symlink escape and a Windows `\\?\` path), atomic replace (a reader never sees a half-written file), concurrent sessions on different files, write after abort fails, large read in ranges.

## N-2 Secrets in the OS keychain (1 d)

Add the `keyring` crate (Windows Credential Manager; macOS Keychain and Secret Service later).

- Commands: `secret_set(name, value)`, `secret_has(name) -> bool`, `secret_delete(name)`. **No `secret_get` to the WebView** except for the Hugging Face token (N-5), which the browser-side Hub client must attach itself.
- Names: `dlway.studio.kaggle` (JSON `{username, key}`), `dlway.studio.hf`, `dlway.studio.db.<connection id>`, `dlway.ai.<provider id>`.
- Rust reads secrets internally for `egress` (N-3) and databases (N-6).
- **Check the IDE's own AI keys**: find where `inferenceSlice`/settings keep provider keys today; if in `localStorage` or a plain file, move them to the keychain in the same change (the Studio will share them, N-7).

## N-3 `egress`: CORS-free HTTP (2 d)

One general command so handlers can be ported instead of rewritten:

- `egress_fetch({ method, url, headers, body?, secretHeaders?, stream })`. `secretHeaders` like `{ "Authorization": "basic:dlway.studio.kaggle" }` or `"bearer:dlway.studio.hf"` are filled in Rust from the keychain, so secrets never travel through the WebView. With `stream: true` the response body comes back through a Tauri `Channel` as chunks; the TS side wraps it in a `ReadableStream` and a real `Response`.
- `egress_download({ url, headers, secretHeaders, dest, resume })`: streams to a file under an allowed root with progress events (bytes, total), `Range` resume, cancel; returns sha256 and size.
- **Allowlist**, by feature: `www.kaggle.com`; `huggingface.co`, `*.huggingface.co`, `*.hf.co`; `export.arxiv.org`, `arxiv.org`; the AI provider base URL from settings (including `localhost`/`127.0.0.1` for Ollama and LM Studio); for the Copilot's web-fetch tool, any public `https` URL **after** an SSRF check (no private, loopback or link-local addresses after DNS resolution), mirroring the web's `lib/net/ssrf-guard.ts`.
- Limits: response size cap per call (default 50 MB unless streaming to a file), timeouts, redirects re-checked against the allowlist.
- `reqwest` 0.11 is already a dependency.

**Tests**: allowlist accept/deny, redirect to a denied host, private-IP denial after DNS, secret injection never echoed in errors, resume of a cut download.

## N-4 Kaggle (1.5 d)

Port `DLWAY/app/api/studio/kaggle/**/route.ts` and `lib/kaggle/client.ts`, `lib/kaggle/downloadDataset.ts` into `src/studio/desktop/api/kaggle.ts`, swapping the server's `fetch` for `egress_fetch` with `secretHeaders` and the server's credential store (MongoDB, encrypted) for N-2.

| Route | Desktop behaviour |
|---|---|
| `credential` GET/PUT/DELETE | `secret_has` / validate then `secret_set` / `secret_delete`; GET returns the username only |
| `credential/test` | one authenticated list call |
| `datasets/search` | Kaggle `datasets/list` with the same query mapping the web uses |
| `datasets/[owner]/[dataset]` | metadata + file list (licence shown, as the web's `kaggleLicense` tests expect) |
| `datasets/download`, `download-range` | `egress_download` to `<project>/.dlway/downloads/kaggle/<owner>/<dataset>/`, then the web's import path reads it through the polyfill |

Response shapes must equal the web routes' (the vendored client code parses them). Keep the web's tests for `lib/kaggle/*` running (`__tests__/kaggleAuth.test.ts`, `kaggleLicense.test.ts`, `__tests__/kaggle/`).

## N-5 Hugging Face (1 d)

`lib/huggingface/hubClient.ts` already calls `huggingface.co` and `datasets-server.huggingface.co` from the browser (both allow cross-origin), so most of the Hub works with the CSP change alone ([02 H-12](02-studio-host.md#h-12-runtimes-workers-and-csp-2-d)).

- `huggingface/credential`: token into the keychain; the token is handed to the Hub client in memory at start (override `lib/huggingface/token.ts`), never written to `localStorage`.
- `huggingface/models/search`, `models/detail`: port the routes onto `egress_fetch` (or call the Hub directly; either works, keep the route shapes).
- The OAuth popup (`lib/huggingface/oauth.ts`) is off; settings offer "paste a token" (the web's localhost path already supports it).
- Gated and private repos: the token goes in the `Authorization` header of DuckDB's range reads and transformers.js downloads (both accept custom headers or a fetch override; check during modules/11 M-DH-6).

## N-6 Databases (4 d)

The web's database layer runs on the server with Node drivers (`pg`, `mysql2`, `mongodb`, `mssql`, `snowflake-sdk`, BigQuery). The desktop MVS supports **PostgreSQL** (also Redshift and other wire-compatible servers), **MySQL/MariaDB** and **SQLite** (new: local files are common on a desktop).

**Rust** (`domain/studio/db/`), reusing what the DB Query Optimizer module already compiles (`sqlx` with `postgres`, `rusqlite`), adding `sqlx`'s `mysql` feature:

| Command | Does |
|---|---|
| `db_profiles_list/save/delete` | Profiles in `~/.dlway/studio/connections.json` (host, port, database, user, SSL mode, engine, read-only flag); passwords in the keychain (N-2) |
| `db_test(id)` | connect, `SELECT 1`, server version |
| `db_schema(id)` | schemas, tables, columns, types, primary keys (information_schema / `sqlite_master` + `pragma table_info`) |
| `db_preview(id, table, limit, after?)` | keyset paging on the primary key, else offset |
| `db_count(id, table, filter?)`, `db_aggregate(id, spec)` | the web's aggregate spec translated to SQL with the same builder (port `lib/database/service.ts` logic) |
| `db_query(id, sql, limit)` | **read-only**: PostgreSQL `BEGIN READ ONLY`, MySQL `START TRANSACTION READ ONLY`, SQLite `PRAGMA query_only = ON`; always rolled back; row cap; timeout |

Results come back as JSON (`headers`, `rows`, `records`, `columns`, paging), the shape `lib/database/arrow.ts` `databaseRowsToJson` produces. When the web client asks for `format: "arrow"`, the TS handler builds the Arrow stream in the WebView with the web's own `rowsToArrowIPC` (it only needs `apache-arrow`), so Rust never needs Arrow.

**TS handlers** (`src/studio/desktop/api/database.ts`): port the route files under `app/api/studio/database/connections/` onto these commands; validation with the same `zod` schemas.

**Not in the MVS** (return `501` with a sentence): MongoDB, SQL Server, Snowflake, BigQuery, writes (`write`, `writes`), `datasets/token`, `datasets/batch`. The Data Hub connector catalogue shows them as "coming to Desktop" (feature map).

**Security**: SSL modes honoured; the "private host" rule of the web (`DB_CONNECT_ALLOW_PRIVATE_HOSTS`) does not apply on the desktop (connecting to `localhost` databases is the point); passwords never returned to the WebView.

**Tests**: SQLite end to end in CI; PostgreSQL and MySQL against containers in a manual QA script (40 §2), plus unit tests of the SQL builders.

## N-7 AI relay on the IDE's provider (3 d)

The Studio's AI calls go to `/api/studio/ai/*` and `/api/studio/copilot*`. On the web these routes hold the provider settings, policy and keys on the server. On the desktop they must use **the provider the IDE is already configured with** (Ollama local, or a cloud provider), so there is one place to set AI up.

- **Settings** (`ai/settings`, `ai/models`, `ai/test`): answer from the IDE's inference settings (`src/store/inferenceSlice.ts`, `settingsSlice.ts`): provider id, base URL, model list (Ollama `/api/tags`, OpenAI-compatible `/v1/models`), test call. `PATCH` from Studio settings is refused with "Change the AI provider in DLWAY Settings → AI" (single source of truth).
- **Completion and chat** (`ai/completion`, `copilot`, `copilot/agent`, `ai/agent/turn`): port the web routes' request building (`lib/copilot/provider-adapter.ts`, `lib/copilot/providerRoute.ts`, `lib/ai/providers/`) into the handler and send through `egress_fetch` with `stream: true`; the key comes from the keychain (`secretHeaders`). Server-Sent Events pass through unchanged, so the web's SSE parser (`lib/copilot/sse.ts`) reads them as on the web.
- **Approvals** (`ai/agent/approvals`): in-memory map in the handler (single user, single window).
- **Policy** (`ai/policy`, `policy/members`): "no company policy" constant.
- **Web tools** (`copilot/web-fetch`, `copilot/web-search`): web-fetch through `egress_fetch` with the SSRF check; web-search off unless a search provider is configured (the web route's provider, if any; otherwise `501`).
- If the IDE has **no** provider set, every Studio AI action shows the web's own "set up a provider" state, with the button pointing to the IDE's AI settings ([02 H-10](02-studio-host.md#h-10-identity-plans-analytics-and-the-feature-map-15-d)).

**Tests**: request mapping for Ollama, an OpenAI-compatible server and Anthropic, with recorded responses; SSE pass-through; missing-provider path.

## N-8 Research: arXiv, OCR, tasks (1.5 d)

- `research/arxiv`: port the route: fetch metadata from `export.arxiv.org` and the PDF from `arxiv.org` through `egress_fetch`/`egress_download` into `<project>/.dlway/research/sources/`.
- `research/ocr`: the web sends a page image to a vision model through the server. Port it onto the AI relay (N-7) using the IDE provider's vision-capable model; if the model has no vision, answer with the web's "no vision model" error so the UI offers the text layer instead.
- `research/task`: port onto the AI relay.
- In-browser OCR (`public/glm-ocr-worker.js`, Tesseract) is off for the MVS (feature map); pdf.js text extraction is on.

## N-9 Python environments (5 d)

> **Superseded on 1 Dec 2026 by [05-managed-python.md](05-managed-python.md)** (decision D-5): DLWAY now downloads and manages Python itself with uv (and micromamba for conda) instead of only discovering installed interpreters. Discovery below stays as the "existing interpreter" path; environment creation, package operations and the command builder follow 05.

Backlog epic E9's first stories, the desktop's most visible gap. Rust in `domain/pyenv/`; the UI is [04 C-1](04-ide-core.md).

**Discovery** (`pyenv_list(root)`), merged and de-duplicated by resolved executable:

| Source | How |
|---|---|
| Project environments | `.venv/`, `venv/`, `env/` in the workspace (`Scripts/python.exe` on Windows, `bin/python` elsewhere) |
| Windows launcher | `py -0p` |
| `PATH` | every `python`, `python3` (via `which`, already a dependency) |
| Conda | `conda env list --json` if `conda` is found (also `%USERPROFILE%\miniconda3`, `anaconda3`) |
| pyenv-win | `%USERPROFILE%\.pyenv\pyenv-win\versions\*` |

For each: version, kind (venv/conda/system/pyenv), path, writable or not. A quick probe script (like `portable.rs`'s `ENV_PROBE`) reports installed key packages and CUDA availability, cached per executable and mtime.

**Operations** (each a job with streamed output, N-12):

- `pyenv_create_venv(root, base_python, name = ".venv")` → `python -m venv`.
- `pyenv_install(python, packages | requirements_file, index_url?)`, `pyenv_uninstall`, `pyenv_list_packages` (`pip list --format=json`), `pyenv_outdated` (`pip list --outdated --format=json`).
- `pyenv_install_base(python, with_torch: none|cpu|cuda)`: installs `src-tauri/resources/python/dlway-base.txt` (`jupyter_server`, `ipykernel`, `numpy`, `pandas`, `pyarrow`, `scikit-learn`, `matplotlib`, `safetensors`, `onnx`, `debugpy`) and optionally `torch` with the CUDA wheel index chosen by the GPU detection `pytorch.rs` and `portable.rs` already do (`nvidia_gpu_name`, `install-cuda-torch`).
- Conda environments: listed and selectable; creating conda environments is post-MVS.

**The selected interpreter** is stored per project in `.dlway/studio-desktop.json` (`{ "python": "<path>" }`) and used by **everything**:

- the portable runner: pass it as `python` to `portable_env_check/install/run_start` (they already accept it);
- ML Studio: replace `resolve_python()` calls with the project's choice when set;
- terminals: new terminals in the project get the environment activated (prepend its `Scripts`/`bin` to `PATH`, set `VIRTUAL_ENV`);
- pyright: write `python.pythonPath`/`venvPath` into the LSP's workspace configuration and restart the server;
- the debugger (C-3), notebooks (C-2) and the Jupyter launcher (N-10).

**Tests**: discovery with fake trees in a temp dir (venv layouts on Windows and POSIX), parsing of `py -0p` and `conda env list --json` samples, the settings file round trip.

## N-10 Local Jupyter Server and the Studio's Python (3 d)

> **Superseded on 2 December 2026 by decision D-8** ([decisions.md](decisions.md)): the Studio's Python runs in DLWAY's own small kernel (`src-tauri/src/domain/pyenv/kernel.py`, started by `kernel_start`) instead of Jupyter Server. The kernel speaks the same messages as the web's Pyodide worker, and `src/studio/desktop/platform/python/pyodideWorker.ts` makes `new Worker("/pyodide-worker.js")` return an object that talks to it. The text below is kept for the notebook tab, which may still want Jupyter's file format.

The web already knows how to use an attached Jupyter server (`lib/runtime/remoteRuntimeStore.ts`, `lib/runtime/jupyter/{connection,protocol,types}.ts`, `hooks/use-python-runtime.tsx` routes all Python to it once attached). The desktop starts one and attaches the Studio to it, so every Python feature (PrepFlow Python steps, the formula engine's Python, Fine-Tune kernel runs, Research execution, pipeline code steps) runs natively.

**Rust** (`domain/studio/jupyter.rs`):

- `jupyter_start(root, python)` → `{ baseUrl, token }`: pick a free port on `127.0.0.1`, generate a random token, spawn `python -m jupyter_server --no-browser --ServerApp.ip=127.0.0.1 --ServerApp.port=<p> --IdentityProvider.token=<t> --ServerApp.root_dir=<root> --ServerApp.allow_origin=<the app's origin>` hidden (the existing `hidden_command` helper), wait for `GET /api/status` (timeout 30 s, with the server's stderr in the error).
- One server per project; `jupyter_stop(root)` on folder close; all killed on app exit (a Windows Job Object so children die with the app).
- `jupyter_status(root)`; restart on crash with back-off; the log goes to the Output panel ("DLWAY Python").
- If `jupyter_server` or `ipykernel` is missing: the error says so and the UI offers `pyenv_install_base` (N-9).

**TS**:

- On project bind (02 H-14), if the workspace is trusted (N-13) and an interpreter is selected, start the server and attach: set the remote runtime store's connection (`baseUrl`, `token`, kernel `python3`) the same way the web's "attach a Jupyter server" settings do.
- The `/api/studio/runtime/jupyter` handler (connect, execute, interrupt, restart, sync, pull) is ported from the web route but talks to the local server directly over HTTP and WebSocket with `lib/runtime/jupyter/protocol.ts` (no relay needed: same machine, CSP allows `ws://127.0.0.1:*`). `sync` and `pull` are no-ops on the desktop because the kernel's working directory is the project folder.
- The Studio's "Python" status shows "Python 3.x (.venv) — local" instead of Pyodide.

**Kernel-backed `pyodide-worker.js`** (the second half of this task). Attaching the remote runtime covers code that asks `remoteRuntimeSummary().attached` (pipeline code steps, Research native runs). But several module paths spawn the Pyodide worker themselves with `new Worker(runtimeWorkerUrl("/pyodide-worker.js"))`: the Data Hub's Python parsing (`lib/dataHub/pyodideBridge.ts`), tuning sessions that keep an Optuna study alive between calls (`lib/ml/tune/pythonSession.ts`), PrepFlow's custom Python (`lib/ml/preprocessing/sandboxBridge.ts`) and pipeline code steps when no kernel is attached (`lib/pipelines/ml/codeRun.ts`). The desktop ships its own `pyodide-worker.js` (02 H-12) that:

- on start, reads the server's `baseUrl` and `token` from its URL hash (the override of `lib/ai/runtime-assets.ts` `runtimeWorkerUrl` appends them for this one worker; the WebView owns the token already);
- starts **its own kernel** (`POST /api/kernels`), so globals persist for the worker's life as Pyodide's did, and talks to it over the kernel WebSocket;
- implements the five messages of the web worker: `run` (execute, stream `stdout`/`stderr`/images back in the web worker's message format), `interrupt` (`POST /api/kernels/<id>/interrupt`), `parse-dataset` (the same Python snippet the web worker runs, now with real pandas), `check-syntax` (`ast.parse` in the kernel), `install` (`%pip install` into the project environment, which needs workspace trust, N-13);
- leaves cleanup to the server: kernels of terminated workers are culled by starting the server with `--MappingKernelManager.cull_idle_timeout=600 --MappingKernelManager.cull_interval=60`.

Port the message formats from `DLWAY/public/pyodide-worker.js` (466 lines) and keep a test that runs the web's callers against the desktop worker with a real kernel (manual QA script) and against a stub kernel (CI).

The notebook editor (04 C-2) uses the same server.

## N-11 "Train on GPU" hand-off (2 d)

On the web, *Scale to GPU* writes the portable project into the folder and opens `dlway://open?project=<id>&run=<run>` for the desktop. On the desktop there is nothing to hand off to: start the run directly.

- Override `lib/portable/desktop.ts` `launchDesktop()`: instead of opening the link, call the host, which:
  1. runs `portable_env_check(root, python)`; on `install-requirements` offers `portable_env_install`, on `install-cuda-torch` offers the CUDA torch install (N-9), on `cpu-only` says so and lets the person continue;
  2. calls `portable_run_start(root, designId, runId, device: "auto", resume: false, python)` (exists);
  3. returns `"answered"` so the web UI shows the run as handed off.
- The web's Runs tab already reads `dlway/runs/<id>/` (`lib/portable/read.ts`, `importRuns.ts`) through the folder handle, which is now the polyfill; live progress comes from `events.jsonl`. For faster updates while a run is going, the host tails with `portable_events` (exists) and nudges the Runs tab to re-read.
- Stop/kill buttons map to `portable_run_stop`/`portable_run_kill` (exist).
- The run also shows in the IDE's Jobs panel with its log.

## N-12 Long-running processes as IDE jobs (1.5 d)

pip installs, Jupyter, the runner, pipeline Python steps and Kaggle downloads must all be visible and cancellable in one place.

- Reuse the module job runner in `commands/modules_shared.rs` (events `module-job-output`, `module-job-done`) for subprocesses, or extend it with a `source: "studio"` tag.
- The Jobs bottom tab lists IDE jobs and the Studio's own jobs (`lib/jobs/jobStore.ts`) together: the host mirrors Studio jobs into the IDE's list.
- Cancel kills the process tree.

## N-13 Workspace trust gates (0.5 d)

Starting the kernel, running pipelines, starting the runner and installing packages execute code from the folder. Gate each on the IDE's workspace trust (`TrustDialog`, `WorkspaceTrustBanner`): in an untrusted folder the Studio opens, data can be viewed, and anything that runs code asks to trust the folder first.

---

## Exit criteria for P2

| Check | Result |
|---|---|
| Kaggle: save a key, search, download a dataset into the project, key not visible in WebView storage | Partly: key saved and search checked (2 Dec), key not in page storage; download not checked |
| Hugging Face: search datasets/models with and without a token; a gated dataset reads with a token | Not built: a token cannot be saved |
| PostgreSQL, MySQL, SQLite: connect, browse, preview, read-only query; password only in the keychain | Passed: PostgreSQL (2 Dec); MySQL 8.4 and a SQLite file (5 Dec, D-24; PostgreSQL 17 again) |
| Studio AI action (e.g. Research extraction) answers through the IDE's Ollama and through a cloud provider | Broken: no screen sets the Studio's provider |
| Python: environments listed; `.venv` created with the base set; Studio Python code runs in it via the local Jupyter Server | Passed 2–3 Dec (DLWAY's own kernel, not Jupyter) |
| "Train on GPU" from the Model Builder starts a CUDA run and its curves update | Passed 3 Dec |
| pip, Jupyter, runner and downloads show in Jobs and can be cancelled | Not built: no Studio jobs in the Jobs panel |
| Rust unit tests for fsx, egress, secrets, pyenv, db pass in CI | Partly: pass locally (3 Dec); CI has not run |
