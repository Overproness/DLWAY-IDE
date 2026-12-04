# 06. Local Python runtime: "This computer"

**Goal.** Every Studio feature that today says "Jupyter · connect first" (a Kaggle, Colab or own Jupyter server) works
out of the box against the project's own Python on this machine, with its GPU. Done first because PrepFlow's Python
target, Research runs, Fine-Tune's LoRA runs, Optuna tuning and SHAP explanations all go through it.

**Size M.** Removes: B3 (see the README's three bottlenecks).

## Today

- **The Studio has two ways to reach Python:**
  1. **The in-page worker protocol** (`/pyodide-worker.js`). On the desktop it is already answered by DLWAY's own
     kernel (decision D-8: `src-tauri/src/domain/pyenv/kernel.rs` + `kernel.py`,
     `src/studio/desktop/platform/python/`). Used by Tune's Python session, the Runner, PrepFlow's custom Python steps.
  2. **A remote Jupyter runtime** (`lib/runtime/remoteRuntimeStore.ts`, `lib/runtime/jupyter/*`). It speaks the Jupyter
     server protocol: REST under `/api/kernels`, a WebSocket per kernel at `/api/kernels/<id>/channels`, Jupyter
     messaging v5. 15 web files use it, including PrepFlow's "Jupyter" target, `lib/research/execution/native.ts`,
     `lib/fineTune/kernel/*` (LoRA), `lib/ml/tune/remoteKernelSession.ts` (Optuna) and `lib/ml/explain/pythonShap.ts`.
- **On the desktop the second way needs a Jupyter server the person starts themselves.** D-8 rejected bundling Jupyter
  (about 100 MB, a token, another process).

## Design

Rust serves **the subset of the Jupyter server protocol the web client uses**, on `127.0.0.1` with a random port and
token, backed by DLWAY's kernel. The web's Jupyter client needs no change, and the security policy already allows
`http://127.0.0.1:*` and `ws://127.0.0.1:*`.

```
web Jupyter client ──HTTP/WS 127.0.0.1──▶ Rust (axum + tokio-tungstenite, both already dependencies)
                                            └─▶ kernel.py in the project's environment (one per kernel id)
```

- **REST:**
  - `GET /api` (version);
  - `GET /api/kernelspecs` (one spec, named after the project's environment);
  - `GET`/`POST /api/kernels`, `GET`/`DELETE /api/kernels/<id>`;
  - `POST /api/kernels/<id>/interrupt` and `/restart`;
  - `/api/contents` only if `syncProject` needs it (read `lib/runtime/jupyter/connection.ts` and its callers first).
- **WebSocket:** `kernel_info_request`/`reply`, `execute_request`, `status` (busy/idle), `stream`, `display_data` and
  `execute_result` (text/plain, text/html, image/png), `error`, `execute_reply`. `input_request` and comms answer "not
  supported".
- **`kernel.py`** gains a "Jupyter mode": it runs arbitrary code with rich display capture, so matplotlib figures come
  back as image/png.
- **The Studio shows "This computer"** with the environment's name and its GPU (`domain/pyenv/gpu.rs`). It is
  connected automatically when the project has a Python environment.
  - Desktop override of the connection defaults: `remoteRuntimeStore`'s initial state, or a seeded saved connection.
    Read the store first and choose the smaller change.
  - With no environment, the Studio says what to do, using the same `requestPython()` bridge the worker path uses.
- **The token** is random per app run, kept in memory, and never logged.

## What the web client uses (step 1, read 4 December)

All 15 web files go through `lib/runtime/remoteRuntimeStore.ts`. It calls: `GET /api/kernels` (reuse a running kernel),
`POST /api/kernels {name}`, `POST /api/kernels/<id>/interrupt`, `POST /api/kernels/<id>/restart`; for "sync project" and
"pull file" `PUT /api/contents/<path>` (`{type: directory}` or `{type: file, format: text, content}`), `DELETE
/api/contents/<path>` and `GET /api/contents/<path>?content=1&format=text`; the token as `Authorization: token <t>` and
`?token=`. On `/api/kernels/<id>/channels?session_id=…` it sends only `execute_request` (binary frames: part count, offset
table, JSON) with `allow_stdin: false`, and reads `status` (busy then idle with its message as parent), `stream`,
`error`, `display_data` and `execute_result` (text/plain, image/png). It never sends `kernel_info_request`. The desktop
connects with `syncProject: false`: the kernel already runs in the project folder. Not logged against a real Jupyter:
the Rust test drives the server the way the client does instead.

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | Read the web client (`lib/runtime/jupyter/*`, `remoteRuntimeStore.ts`) and list every endpoint and message it uses; write the list into this file | List matches what the client sends (log it in the real window against a real Jupyter once, e.g. `jupyter server` in a scratch environment) |
| 2 | `domain/pyenv/jupyter.rs`: the server, one kernel process per kernel id, interrupt via the existing mechanism | Rust test drives it with a WebSocket client: run `1+1`, `print`, an error, an interrupt |
| 3 | `kernel.py` Jupyter mode (rich display) | `matplotlib` figure arrives as image/png |
| 4 | "This computer" connection in the Studio, auto-connected | Real window: the runtime picker shows it connected |
| — | **State 4 December:** 1 to 4 done (`domain/pyenv/jupyter.rs` with 5 tests, `kernel.py` Jupyter mode, `jupyter_start`/`jupyter_stop`, `platform/python/localJupyter.ts`, label override `overrides/lib/runtime/jupyter/connection.ts`); real window: connected as "This computer", code ran with numpy and a matplotlib PNG; PrepFlow offers "Jupyter · Python". Step 5: PrepFlow's own generated pandas code ran through "This computer" and gave exactly the JavaScript steps' result (trim + median fill); Tune (Optuna) and Explain (SHAP) need packages not in the test environment (not installed into the person's own environment); Research's native run needs an AI model. Code in the person's own environment cannot `pip install` by itself (kernel.py refuses and says what is missing; DLWAY-managed environments are not guarded). | |
| 5 | Check each consumer in the real window | PrepFlow target "Jupyter" runs a flow; Research "native" run starts; Tune runs Optuna; Explain shows SHAP (with `shap` present in the environment: do not install it into the person's own environment without asking) |

## Risks

- **The web client relies on undocumented Jupyter behaviour** (message order, `parent_header`). Step 1's real-Jupyter
  log is the reference.
- **Long outputs and big images.** Stream them, and cap one message at a few MB with a notice.
- **Processes left behind.** Stop every kernel on app exit and on project switch (as `kernel_stop` does today).
