# 04 — IDE core: making it a proper Python/ML IDE (P4)

> **Audit, 4 December 2026.** Only C-1 (environments and packages) is built; C-4 partly (one command-palette run). C-2, C-3, C-5, C-6, C-7, C-8, C-10, C-11 and C-13 are not built. The work is planned in plan 15 (deleted 13 December 2026: see ../native-port/README.md). All items: [STATUS.md](STATUS.md).

What the IDE itself needs, apart from the Studio modules, to be a credible daily tool for a data or ML practitioner. Estimate: **28–31 developer-days**, mostly developer B, sprints S3–S7.

The IDE already has the general-purpose core (editor, terminal, LSP, search, git, extensions, palette, themes, debugging for Node/C++, AI agent; see [00-master-plan.md](00-master-plan.md) §2.1). The gaps are what a *Python and data* IDE cannot ship without.

| ID | Task | Estimate | Needs |
|---|---|---|---|
| C-1 | Python environment picker and package manager UI | 4 d | N-9 |
| C-2 | Jupyter notebook editor | 7 d | N-10 |
| C-3 | Python debugging (debugpy) | 3 d | N-9 |
| C-4 | Run Python file, run selection, Python run configurations | 1.5 d | N-9 |
| C-5 | Data and binary file viewers | 3 d | 02 H-13 |
| C-6 | Welcome screen and New Project wizard | 3 d | 02 H-14, N-9 |
| C-7 | First-run setup | 2 d | C-1, modules/20 |
| C-8 | Updater | 1.5 d | release pipeline |
| C-9 | Git without bundled PortableGit | 0.5 d | G-4 decision |
| C-10 | Logs, "Report Issue", crash recovery | 1 d | |
| C-11 | Offline help: the DLWAY docs inside the IDE | 1.5 d | 02 H-2 |
| C-12 | Shortcuts, focus and command palette pass | 1 d | 02 H-13 |
| C-13 | Problems, outline and LSP checks for Python | 0.5 d | N-9 |

---

## C-1 Python environment picker and package manager (4 d)

> **Now specified in [05-managed-python.md](05-managed-python.md) §1 and §6** (managed Python, venv/conda/existing choice, GPU card). The notes below still apply where they do not conflict.

The UI over [03 N-9](03-native-seams.md#n-9-python-environments-5-d).

- **Status bar item**: `🐍 3.11.9 (.venv)`; warning colour when none is selected or the selected one is gone. Click → quick pick.
- **Quick pick** (`DLWAY: Select Python Environment`): the discovered environments grouped (Project, Conda, pyenv, System), each with version and path; "+ Create a project environment (.venv)…"; "Enter interpreter path…".
- **Create .venv dialog**: base interpreter (newest 3.10–3.12 preselected), "Install DLWAY base packages" (on), "PyTorch": none / CPU / CUDA (CUDA preselected when an NVIDIA GPU is found, with the detected GPU name). Runs as a job with live output.
- **Packages view** (a section in the DLWAY side bar, also `DLWAY: Manage Python Packages` as a tab): installed packages with versions, filter, install (name or `requirements.txt`), uninstall, upgrade, "Check for updates" (`pip list --outdated`). Long operations are jobs.
- **Effects of a selection** (implemented in N-9, verified here): new terminals activated; pyright restarted with the interpreter; runner, ML Studio, debugger, notebooks and the Studio's Python use it.
- **No Python at all**: the quick pick says so and offers "Install Python" (opens python.org, or shows `winget install Python.Python.3.12`), then "Refresh".

## C-2 Jupyter notebook editor (7 d)

> **For the 15 Dec MVS**: a notebook tab that embeds JupyterLab served by the project's local Jupyter Server (`jupyterlab` is in the base preset, 05 §5), opened on the `.ipynb` file. The native editor below follows after the MVS.

Notebooks are table stakes for the people DLWAY is for, and neither product has an editor today (the web only exports notebooks).

**Scope for the MVS**:

- Open `.ipynb` as a tab (`EditorTab.type = 'notebook'`), save as nbformat 4.x JSON, keeping cell ids, metadata, outputs and execution counts; dirty marker; undo per cell.
- Code and Markdown cells: add above/below, delete, move, change type, split/merge (stretch).
- Code cells use Monaco with the Python language, one instance per visible cell (virtualise beyond ~50 cells); Markdown cells render with `react-markdown` + `remark-gfm` (already dependencies) and edit on double-click.
- **Kernel**: a session on the project's local Jupyter Server (N-10) through `/api/sessions`; execute (Shift+Enter, Ctrl+Enter, Run All, Run Above/Below), interrupt, restart, restart-and-run-all; kernel status in the notebook toolbar and status bar. The protocol code is the web's vendored `lib/runtime/jupyter/protocol.ts`, so the notebook lives in `src/studio/desktop/notebook/` and opens through `src/application/studio/`.
- **Outputs**: `stream` (ANSI colours), `execute_result` and `display_data` for `text/plain`, `text/markdown`, `image/png`, `image/jpeg`, `image/svg+xml` and `text/html` (sanitised with DOMPurify, already in the tree), `application/json`; `error` with a coloured traceback; clear outputs per cell and for all; outputs collapsible; large outputs truncated with "show more".
- **Kernel choice**: the project's environment; "Select Kernel" lists the discovered environments that have `ipykernel`.
- **Data hand-off** (stretch, nice for the demo): an output that is a pandas DataFrame shows "Open in Data Hub" (the kernel writes it to Parquet in `.dlway/downloads/` and the Data Hub imports it).

**Post-MVS**: LSP completions inside cells, variable explorer, interactive window, widgets (ipywidgets), notebook diff in git.

## C-3 Python debugging (3 d)

`commands/debug.rs` `resolve_debug_adapter` only knows Node and C/C++ adapters.

- Add `type: "python"` (and `"debugpy"`): launch the adapter as `<project python> -m debugpy.adapter` (stdio DAP). `debugpy` is in the base package set (N-9); if missing, the error offers to install it.
- Default `launch.json` templates: "Python: Current File", "Python: Module", "Python: Attach (port 5678)", and "DLWAY: Debug runner training" (runs the design's `pytorch/runner/train.py --run …` under the debugger).
- Editor title button "Debug Python File"; F5 with no `launch.json` uses "Current File".
- Verify the IDE's DAP client covers what debugpy sends: breakpoints (including conditional), step in/over/out, call stack, scopes and variables (expand objects), watch, Debug Console evaluate, exception breakpoints ("raised"/"uncaught"). Fix gaps found.
- `justMyCode` on by default.

## C-4 Run Python (1.5 d)

- Editor title "▶ Run Python File": runs `"<python>" "<file>"` in a terminal named "Python" (reused), working directory the project root, environment activated.
- "Run Selection/Line in Python Terminal" (Shift+Enter in `.py` files, outside notebooks): sends to a Python REPL terminal started with the project interpreter.
- `RunConfigsPanel`: a Python template; `tasks.json` "Run Task" verified with a Python task.

## C-5 Data and binary file viewers (3 d)

Opening a 200 MB CSV or a Parquet file in Monaco hangs or shows garbage. The web solved the same problem for its folder opening (`lib/studio/folderScan.ts`).

- Files the editor never opens as text: Parquet, Feather/Arrow, `.npy`/`.npz`, `.safetensors`, `.pt`/`.pth`, `.onnx`, `.h5`/`.hdf5`, `.xlsx`, images, PDFs, archives. Text files above 5 MB open in the data preview (CSV/TSV/JSON/JSONL) or with a "large file" notice.
- **Data preview tab** for `.csv`, `.tsv`, `.parquet`, `.xlsx`, `.json`, `.jsonl`: read-only grid (the Studio's `components/studio/grid/DataGrid.tsx` over DuckDB-WASM), column types, row count, "Open in Data Hub" (imports as a dataset) and "Profile". Also reachable from the Explorer context menu.
- **Image viewer** (`png`, `jpg`, `gif`, `webp`, `svg`, `bmp`) with zoom; **PDF viewer** with pdf.js (already vendored for Research). Check first whether the IDE already has an image viewer and reuse it.
- **Model files**: `.onnx` and `.safetensors` show a summary (inputs/outputs, tensor names and shapes) using the Studio's parsers (`lib/dataHub/parse/onnx.ts`, `safetensors.ts`).

## C-6 Welcome screen and New Project wizard (3 d)

`BrandedWelcomeScreen.tsx` becomes the DLWAY start page:

- **Start**: New DLWAY Project…, Open Folder…, Open DLWAY Project from a zip… (`portable_open_zip` exists), Clone Repository….
- **Recent**: recent folders, marking DLWAY projects (from the portable registry and recent workspaces).
- **Learn**: "Take the 10-minute tour" (opens the demo walkthrough from 40 §4 as a checklist), DLWAY docs (C-11).

**New Project wizard** (dialog):

1. Name and location (default `~/DLWAY Projects/<name>`).
2. Template:
   - *Tabular classification (Iris)* and *Image classification (digits)*: built from the web's golden portable fixtures (`DLWAY/__tests__/fixtures/portable/v1/iris-mlp`, `digits-cnn`: a design, a Parquet dataset version, a pending run), vendored as templates by the sync;
   - *Python data science*: from the web's explorer templates (`components/studio/explorer/templates.ts`, "Python Data Science");
   - *Empty DLWAY project*.
3. Python: create `.venv` with the base set and PyTorch none/CPU/CUDA (default as in C-1), or use an existing environment, or skip.
4. Initialise a git repository (on if git is installed), with a `.gitignore` that ignores `.venv/`, `.dlway/blobs/`, `.dlway/downloads/`, `dlway/runs/*/checkpoint.pt`.

Creates `dlway.json`, `.dlway/project.json`, the template files and a README, opens the folder, and opens the Data Hub tab.

## C-7 First-run setup (2 d)

Today the IDE has `OllamaFirstLaunchWizard` and `AgentSetupWizard`. Replace the sequence with one short DLWAY first run (each step skippable, re-runnable from the command palette):

1. Theme (DLWAY dark/light, or a VS Code theme).
2. AI: local Ollama (detect it; offer the existing Ollama setup), a cloud provider key, or skip. The same setting serves the IDE agent and the Studio (modules/20).
3. Python: detected environments; if none, how to install (C-1).
4. Git: found or "install Git for Windows" (C-9).
5. Start: New DLWAY Project / Open Folder / tour.

## C-8 Updater (1.5 d)

`tauri-plugin-updater` is a dependency but never initialised.

- Generate the updater key pair (minisign; separate from code signing, which is post-MVS); public key in `tauri.conf.json`.
- Initialise the plugin; "Check for Updates…" in the Help menu and a quiet check on start (at most daily, can be turned off).
- The release workflow publishes `latest.json` and signed update bundles to GitHub Releases (Q-7).

## C-9 Git without bundled PortableGit (0.5 d)

> **Decided (D-4): behave like VS Code**, whose Source Control needs Git installed separately and prompts to install it when missing.

If the G-4 decision is to stop bundling PortableGit: detect `git` on `PATH` (and the standard Git for Windows locations); when missing, the SCM view and the wizard say "Git is not installed" with a link and a "Refresh" button; nothing else breaks.

## C-10 Logs, Report Issue, crash recovery (1 d)

- Rust and WebView logs to `~/.dlway/logs/` with rotation (`tracing-subscriber` is a dependency); "Open Logs Folder" command.
- "Report Issue" opens a GitHub issue with version, OS, WebView2 version, GPU and Python summary filled in (shown to the person before sending; no telemetry).
- Reopen the previous folder and tabs after a crash; Studio tabs reopen to their view.

## C-11 Offline help (1.5 d)

The web's documentation and tutorials are content modules (`lib/content/docs.ts`, `docPages.ts`, `tutorials.ts`, `tutorialPages.ts`) rendered by a small Markdown subset renderer (`components/marketing/content/Prose.tsx`). Vendor them and render them in a "DLWAY Help" tab, with a search box. Add `docs/desktop-differences.md` content as a page ("What is different in Desktop").

## C-12 Shortcuts, focus and command palette (1 d)

- Every Studio command reachable from the IDE palette (02 H-13).
- Web views register window-level key handlers; make sure they act only while their view is the active tab, and that IDE global shortcuts (Ctrl+P, Ctrl+Shift+P, Ctrl+`, Ctrl+B) keep working while a Studio tab has focus.
- Pick a shortcut for the DLWAY side bar that does not clash: Ctrl+Shift+D is Run and Debug and Ctrl+Shift+Y is the Debug Console in VS Code conventions. Check `src/domain/keybindings/` for a free chord (for example `Ctrl+Alt+D`) before choosing.

## C-13 Python language checks (0.5 d)

With an environment selected, pyright resolves imports from it (no false "import could not be resolved" for `numpy`), Problems shows its diagnostics, outline and breadcrumbs work in `.py` files, and formatting works if `black`/`ruff` is installed (format provider through the LSP or a `ruff format` command).

---

## Acceptance table for the IDE core

| Check | Result |
|---|---|
| Select, create and change a Python environment; terminals and pyright follow | Done (4 Dec, real window): environments, terminals, and pyright (an import unresolved in one environment resolved after switching to one that has it) |
| Install and remove a package from the Packages view | Not checked |
| Open, edit, run (all cell kinds and outputs above), save a notebook; reopen it unchanged | Not built |
| Breakpoint, step, inspect a variable in a Python script with F5 | Not built |
| Run a Python file with the button; run a selection in the REPL | Partly: "Python: Run Python File" works from the palette; no button, no run selection |
| A 500 MB CSV and a Parquet file open in the data preview without freezing the IDE | Not built |
| New Project → Tabular classification creates a working project with `.venv` | Not built |
| First run completes with Ollama and with "skip AI" | Not built: the old wizards remain |
| "Check for Updates" finds a test release | Not built |
| Help tab shows the DLWAY docs offline | Not built |
