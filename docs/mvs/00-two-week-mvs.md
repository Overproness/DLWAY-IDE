# The two-week MVS: 2–15 December 2026

> **Audit, 4 December 2026.** The 15 December date no longer limits the work (the FYP submission is complete). Of the IDE features listed in §3, managed Python, Run Python File (command palette only) and Git handling exist; the notebook tab and the New Project wizard do not. Installers were never built. All items: [STATUS.md](STATUS.md).

**This is the plan to follow until Tuesday 15 December 2026.** The rest of this folder is the full roadmap; this file says which parts of it happen in the next two weeks, in what order, by whom, and what gets cut if time runs out. Written 2026-12-01.

The full roadmap ([00-master-plan.md](00-master-plan.md) §6) is about 168 developer-days. Two people have about 20 working days before the date. So this plan keeps the architecture (vendor the web Studio, replace its seams) and cuts every module and IDE feature down to its **basic** form. That architecture is the reason the date is reachable at all: one host brings all ten modules at once, instead of ten ports.

---

## 1. What "done" means on 15 December

1. **Installers** for **Windows** (NSIS `.exe`) and **Linux** (AppImage, plus `.deb` if time allows) install and start on clean machines. Unsigned for now (see [07-proposal-alignment.md](07-proposal-alignment.md) on signing).
2. **The proposal's four scripted stages** (ingest → clean/EDA → train/evaluate → dashboard) run in one project on both systems, with training on the GPU on the NVIDIA laptop.
3. **Every module** opens as an IDE tab and does its basic action (§3).
4. **Managed Python**: on a machine with no Python, DLWAY downloads Python itself, creates the project environment (venv by default, conda if chosen), and installs packages, with the user never touching `PATH` ([05-managed-python.md](05-managed-python.md)).
5. `npm run typecheck`, `npm test` and `npm run build` are green; the demo script (§6) has been rehearsed on both systems.

## 2. Already done (1 December)

- **Drag and drop fixed**: `src-tauri/tauri.conf.json` sets `"dragDropEnabled": false` on the main window. Tauri was swallowing every file dragged in from the OS, so the chat composer's and the classic panel's existing drop handlers never fired on Windows; the Studio's drop zones would have had the same problem.
- **Experimental code deleted**: the Airi avatar and companion, the "consciousness / biology / digital life / cognitive core / autonomous agent / sentient core" code, the Kortex frontend panels, the AIM viewer, the Airi vision panel, the Airi Ollama Modelfile and scripts, the VRM/three.js packages. Details and what is left in [01-groundwork.md](01-groundwork.md) G-5.
- **Decisions recorded** in [decisions.md](decisions.md).

### Progress: the Studio is inside the IDE (1 December, ahead of schedule)

Days 1–3 of Wasif's column and part of days 4–6 are done and checked with `npm run build` and `npm run studio:smoke` (details in [spikes.md](spikes.md)):

- [x] `npm run studio:sync` vendors 2,149 web files; `studio:check` guards them; large assets come from `npm run studio:assets` (also run by `npm install`).
- [x] The Studio builds as a second page (`src/studio.html`) shown in an iframe; **all ten module tabs render**. DLWAY side bar, commands, theme follow, keyboard forwarding.
- [x] CSP extended; the Studio works under the packaged app's policy and offline.
- [x] Data Hub: Iris import, profile, preview, Transform, saved version (Parquet).
- [x] Model Builder: in-app training (TensorFlow.js), evaluation, Runs; the run shows in Experiments.
- [x] Dashboard: a bar chart renders from a dataset.
- [ ] Release CI must check out the web repository so `studio:assets` can run.

### Progress: the native layer (2 December)

Built and unit-tested (Rust: 56 tests pass on Windows (4 more need the internet, a PostgreSQL server or the keychain and are run by hand); the real `uv` download, Python 3.12 install, venv, package install and `python` run was run once against the internet and passed):

- [x] **Project files** (`fsx`): the File System Access API over Rust (`fsx_*`), with a path guard (inside the open folder only, symlink escapes refused, atomic writes). The Studio's `diskHandles` is overridden to the open folder; dataset blobs are stored in `<project>/.dlway/store/` (patched in at build time, `scripts/vite-studio.mjs`); the web's "export to project folder", "Runs" and portable-project code now read and write the real folder. `.dlway/.gitignore` is written so the blobs stay out of Git.
- [x] **Secrets** (`secret_*`) in the OS keychain, never readable from the page; **egress** (`egress_*`): CORS-free HTTP with an allowlist, secret injection, SSRF checks after DNS, redirects re-checked, resumable downloads.
- [x] **Managed Python** ([05](05-managed-python.md)): uv is downloaded on first use (pinned version and SHA-256), Python builds and environments (venv, conda via micromamba or your conda), packages (install, update, remove, requirements), PyTorch (CUDA wheel index chosen from the driver), GPU card, discovery of existing interpreters, `.dlway/studio-desktop.json`. The IDE's **Python** view, status bar item and `DLWAY: Manage Python` command; terminals in the project get the environment on `PATH`; **Python: Run Python File**.
- [x] **Python from the Studio**: the code runner runs `.py` files in the project's Python (kernel, figures saved to `outputs/figures/`), and PrepFlow steps, dataset parsing, tuning sessions and pipeline code steps use the same kernel through the Pyodide-compatible worker (D-8).
- [x] **Train on GPU**: the Model Builder's hand-off now opens the Portable Projects panel on the project; the panel checks the project's Python, installs what is missing (PyTorch with CUDA from the managed environment) and starts the run.
- [x] **Kaggle** (credential in the keychain, search, detail, whole-archive and ranged download), **AI** (settings, models, test, completion, agent turn, Research task, page reading, arXiv) through the person's own provider, **PostgreSQL** connections (D-9, D-10).
- [ ] Checked in the real app window (WebView2): see [spikes.md](spikes.md) "Real window".
- [ ] Linux: the Rust modules compile and their tests run on Ubuntu 24.04 (WSL); the app itself is not yet run on a Linux desktop.
- [ ] Not done: MySQL and the other database engines, database writes, the notebook tab, Hugging Face credential routes (the Fine-Tune search falls back to the Hub directly), the Studio's Copilot (it belongs to the web's code editor, which the desktop does not have).

## 3. Module scope for the date

"Basic" is the smallest version of each module's "must work" list (the full lists stay in [modules/](modules/)). Anything else the vendored module does is a bonus, not a promise.

| Module | Basic action that must work on 15 Dec | Plan |
|---|---|---|
| Projects | Open a folder as a DLWAY project; "Make this folder a DLWAY project"; New Project with the Tabular (Iris) template | [10](modules/10-projects.md) |
| Data Hub | Import CSV / Parquet / Excel from disk (picker and drag-drop), preview, profile; Kaggle search + download; Hugging Face dataset search + import of one split | [11](modules/11-datahub.md) |
| Connections | PostgreSQL and SQLite: connect, browse, preview, query into a dataset | [11](modules/11-datahub.md) §6 |
| PrepFlow | Fill missing, one-hot, scale, split; run; save as a new version | [12](modules/12-prepflow.md) |
| Model Builder | Template → train in the app (TF.js) → **Train on GPU** (PyTorch runner) → evaluate, Runs tab | [13](modules/13-model-builder.md) |
| Experiments | List the in-app and GPU runs, compare metrics, overlay curves | [14](modules/14-experiments.md) |
| Pipelines | Run a template pipeline (read → recipe → train → evaluate) manually; one schedule while the app is open | [15](modules/15-pipelines.md) |
| Dashboard | Bar, line, scatter, table and KPI charts on a dataset, offline; save and reopen | [16](modules/16-dashboard.md) |
| Deployment | Single-HTML app saved to the project; ONNX export; FastAPI app sources | [17](modules/17-deployment.md) |
| Fine-Tune | Search a Hugging Face model; generate the script into the project; run it on the local kernel | [18](modules/18-finetune.md) |
| Research | Add a PDF or arXiv id; analyze with the configured AI; generate a PyTorch project (best effort) | [19](modules/19-research.md) |
| AI | Studio AI actions use the IDE's provider (Ollama and one cloud provider) | [20](modules/20-ai.md) |
| Settings | DLWAY Studio group: Python, Kaggle, Hugging Face | [21](modules/21-settings.md) |

IDE features for the date: managed Python with the environment picker and packages view ([05](05-managed-python.md)), Run Python File, a notebook tab (JupyterLab from the project's environment, embedded; the native editor C-2 comes later), New Project wizard, Git detection with an install prompt (as VS Code does, [decisions.md](decisions.md) D-4).

## 4. Shortcuts taken (on purpose) to fit two weeks

| Full plan | Two-week version | Pay back after 15 Dec |
|---|---|---|
| `studio-sync` with a TypeScript import closure (02 H-1) | Copy `lib/`, `components/studio/`, `components/ui/`, `hooks/`, `app/globals.css` and the needed `public/` assets wholesale; record the web commit and hashes in `VENDOR.json` | Closure-precise sync, stale-override check |
| `studio:typecheck` blocking in CI (02 H-5) | Vite build + runtime smoke only; `tsc` over the vendored tree runs but does not block (server-only files in `lib/` will not typecheck) | Exclude server files, make it blocking |
| Override contract tests (02 H-6) | None | Add |
| Theme bridge with every token (02 H-7) | Dark/light class + the ten main shadcn colours | Full bridge |
| DLWAY side bar with project tree (02 H-13) | Module list only | Project tree |
| Native notebook editor (04 C-2) | JupyterLab from the project's environment in an IDE tab | Native editor |
| Databases: PostgreSQL, MySQL, SQLite (03 N-6) | PostgreSQL, SQLite | MySQL |
| Python debugging, data viewers, updater, offline help, logs (04) | Not in the MVS | As planned |
| Linux: Ubuntu 22.04 and 24.04, AppImage + deb (06) | AppImage on Ubuntu 24.04 first | deb, 22.04 |
| Code signing | Unsigned installers | Before the final evaluation (07) |

## 5. Day by day

Roles follow the proposal's work division (Table 7.1): **Wasif** owns the model builder and training, canvas/editor integration, the Python environment manager UI (E9), the BI shelf and PrepFlow; **Muntazar** owns the code-execution runtime (the venv/conda bridge), the Tauri shell, packaging and installers, ETL/DuckDB, the Kaggle/Hugging Face hubs and the research pipeline. Both work with AI coding assistance; the estimates assume it.

| Day | Date | Wasif (host, modules, env UI) | Muntazar (Rust, runtime, Linux, installers) |
|---|---|---|---|
| D1 | Wed 2 Dec | Spikes S-1 (WebView2 capabilities) and S-3 (scoped Tailwind); vendoring script v0 and first copy into `src/studio/vendor/` | Licence: kortex crates out of `Cargo.toml` (todo_urgent §1, `verify_implementation` replaced by a `cargo check` run), claurst unbundled; spike S-8 (uv on Windows and Linux) |
| D2 | Thu 3 Dec | Build config: override-aware resolver, Next.js shims, `NEXT_PUBLIC_*` defines, Tailwind via `@tailwindcss/vite`; PrepFlow renders in a test tab | `fsx` commands + File System Access polyfill + download interception (02 H-8, 03 N-1); `egress` + keychain (03 N-2, N-3) |
| D3 | Fri 4 Dec | StudioHost, `studio` tab type kept mounted, DLWAY activity bar with the module list, identity/analytics stubs, `fetch` interceptor, project binding (02 H-9, H-10, H-13, H-14) | Managed Python bridge: uv sidecar, Python install, venv create, package list/install/uninstall, environment selection persisted, `PATH`-prepended command builder ([05](05-managed-python.md) §5) |
| — | Sat 5 – Sun 6 | Catch-up | Catch-up |
| D4 | Mon 7 Dec | Minimal theme bridge; all ten module tabs open without an error boundary; Data Hub file import into `.dlway/blobs/` | Jupyter Server launcher; kernel-backed `pyodide-worker.js`; attach the Studio's remote runtime (03 N-10) |
| D5 | Tue 8 Dec | PrepFlow, Dashboard (local D3, spike S-5), Experiments to "basic" | "Train on GPU" hand-off (03 N-11); Kaggle and Hugging Face handlers (03 N-4, N-5) |
| D6 | Wed 9 Dec | Model Builder: in-app training + Train on GPU + evaluate; Deployment: single HTML, ONNX, FastAPI sources | AI relay on the IDE's provider (03 N-7); PostgreSQL + SQLite (03 N-6) |
| D7 | Thu 10 Dec | Environment UI: status-bar picker, "New environment" dialog (venv default / conda / existing), packages view, GPU card ([05](05-managed-python.md) §6) | Conda path (micromamba or existing conda); Linux CI job and first AppImage; Linux fixes ([06](06-linux.md)) |
| D8 | Fri 11 Dec | Pipelines (manual run + one schedule); New Project wizard; Run Python File; notebook tab | Research (arXiv + AI analysis), Fine-Tune (script + kernel run); Windows NSIS installer; Git detection prompt |
| — | Sat 12 – Sun 13 | Bug bash on Windows | Bug bash on Linux |
| D9 | Mon 14 Dec | Demo script on Windows from the installer; fix blockers; **freeze at 18:00** | Demo script on Linux from the AppImage; fix blockers; tag `mvs-2026-12-15` |
| D10 | Tue 15 Dec | Rehearse; present | Rehearse; present |

**Daily check (10 minutes):** each person names what is red. Anything red for two days moves down the cut list (§7).

## 6. Demo script for 15 December

About 12 minutes, from the installed app, on the NVIDIA laptop (and the Linux machine for steps 1–5).

1. First run: theme, Ollama detected, **no Python installed** → New Project → Tabular (Iris) → "Manage Python with: venv (recommended)" → DLWAY downloads Python and creates `.venv` with the base packages and CUDA PyTorch (pre-warm the download cache before presenting).
2. Data Hub: drag `titanic.csv` in from the file manager; profile it; search Kaggle and download a dataset.
3. PrepFlow: fill missing ages, one-hot, scale, split; save version 2.
4. Model Builder: template → train in the app → **Train on GPU** → evaluate.
5. Experiments: compare the two runs. Dashboard: survival by class, a KPI, a slicer.
6. Deployment: save the single-HTML page and open it in the browser; export ONNX.
7. Pipelines: run "read → recipe → train → evaluate" once.
8. IDE: open the generated `model.py`, run it with Run Python File; open a notebook tab and plot the dataset; commit with Source Control.
9. AI: ask the agent to profile the data; Research: drop in a paper PDF and analyze it (if time).

## 7. If it is slipping: cut in this order

1. Research → shown only if it works that day.
2. Fine-Tune kernel run → script generation only.
3. Pipelines schedule → manual run only.
4. Conda option → dialog shows it as "coming soon"; venv and "existing interpreter" stay.
5. Hugging Face import → search only.
6. Connections → SQLite only.
7. Notebook tab → "Open in JupyterLab" in the system browser.
8. Linux `.deb` → AppImage only.

**Never cut**: the four scripted stages, Train on GPU, managed Python with venv, the Windows installer, the Linux AppImage.

## 8. Risks for these two weeks

| Risk | Mitigation |
|---|---|
| A spike fails on D1 (WebView2 or WebKitGTK cannot run something the Studio needs) | Spikes are first; a failed spike changes the plan the same day, and the feature drops to "best effort" |
| Vendored code pulls in server-only modules that break the Vite build | Override them with stubs as the build names them; the wholesale copy makes this the main D2–D3 cost |
| WebKitGTK on Linux renders a blank window on NVIDIA drivers | Set `WEBKIT_DISABLE_DMABUF_RENDERER=1` at start-up on Linux ([06](06-linux.md)) |
| Python and CUDA PyTorch downloads are slow on the demo network | Pre-warm the uv cache on the demo machines; keep a recorded run as a fallback |
| Another `cargo` build running on the same `target/` corrupts the check (seen on 1 Dec) | One cargo process per checkout; CI is the source of truth |
| Two people editing the same files | Wasif works in `src/studio/` and `src/components/`; Muntazar in `src-tauri/`, `src/studio/desktop/platform/` and `src/studio/desktop/api/`; the host's interfaces are agreed on D2 |

## 9. After 15 December

Pay back the shortcuts in §4, then continue the full roadmap ([00-master-plan.md](00-master-plan.md) §6) from the point the MVS reached, with the items the proposal still requires ([07-proposal-alignment.md](07-proposal-alignment.md)): signed installers, the benchmark study, five round-trip test projects, native DuckDB, and the stretch epics.

### Progress: modules in the activity bar, native data engine (3 December)

- Each module has its own activity bar icon; the frame is warmed after start-up (D-12).
- DuckDB runs natively in Rust behind the web's engine interface (D-11). Measurements in [spikes.md](spikes.md).
- Not moved to native code: model training in the Model Builder (TensorFlow.js in the page; "Train on GPU" is the
  native route), file parsing for formats DuckDB does not read, OCR, embeddings and ONNX inference.
- Every module was run in the real window; Deployment and packaged file writes were broken and are fixed
  ([spikes.md](spikes.md)). Open: a project's records live in the app's browser storage, not in the folder.
- "Train on GPU" verified end to end on a CUDA conda environment; conda environments are found wherever Anaconda is
  installed.
