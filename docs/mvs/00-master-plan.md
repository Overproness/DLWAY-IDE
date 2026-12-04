# DLWAY desktop app: MVS master plan

> **Audit, 4 December 2026.** §2 describes the code as it was on 1 December. Of the phases in §6, P1 and P2 are mostly built, P3 is brought up but largely unchecked, and P0 (CI), P4 and P5 are mostly not done. All items: [STATUS.md](STATUS.md).

Written 2026-12-01. Every number under "Where things stand" was checked against `DLWAY/` and `DLWAY-IDE/` on that date (file counts, import closures, command counts). Re-check before quoting them elsewhere.

This file holds the strategy, the architecture, the order of work, the timeline and the risks. The detailed plans are in the other files of this folder (see [README.md](README.md)).

> **Update, 1 December 2026:** the MVS now has a fixed date, **Tuesday 15 December 2026**, and must run on **Windows and Linux** ([decisions.md](decisions.md) D-6, D-7). The plan for those two weeks is [00-two-week-mvs.md](00-two-week-mvs.md); it uses this file's architecture and cuts every module to its basic form. The schedule in §6 below is now the full roadmap that continues after 15 December. Python is now **managed by DLWAY** ([05-managed-python.md](05-managed-python.md)), and the decisions in §10 are answered in [decisions.md](decisions.md).

---

## 1. What the MVS is

**One sentence:** a person installs DLWAY on a Windows or Linux laptop, opens a folder, and can do the whole data-to-deployment loop in one window: write, run and debug Python like in any good IDE, and use every module of the DLWAY web Studio (Data Hub, PrepFlow, Model Builder, Experiments, Pipelines, Dashboard, Deployment, Fine-Tune, Research, Projects, AI) on that same folder, with training running natively on the computer's own GPU.

**"Proper IDE" means** (detail in [04-ide-core.md](04-ide-core.md)):

- The editor, terminal, search, git, LSP, extensions, command palette, settings and AI agent the IDE already has, cleaned up and working together.
- The pieces a Python/ML IDE cannot ship without, which are missing today: managed Python (DLWAY downloads Python itself and creates environments, [05](05-managed-python.md)) with a package manager, Jupyter notebooks, Python debugging, a "Run" button, and a viewer for data files.
- A first-run and new-project experience, an installer, and nothing experimental visible by default.

**"Every module, basic functionality" means** (detail in [modules/](modules/)):

- Each web module opens inside the IDE as an editor tab, reads and writes the open folder, and passes its **"must work"** list.
- Anything else the web module does comes along for free where it works on the desktop, and is switched off (not deleted) where it cannot work yet.

**The MVS is done when all four hold:**

1. The end-to-end demo script in [40-quality-and-release.md](40-quality-and-release.md) runs from the installer on a clean Windows 11 machine with an NVIDIA GPU, again with no GPU, and on Ubuntu 24.04 ([06-linux.md](06-linux.md)).
2. Every module's "must work" list passes (the acceptance tables in each module plan).
3. The licence gate in [40-quality-and-release.md](40-quality-and-release.md) (Q-5) is closed.
4. `npm run typecheck`, `npm test`, `npm run test:rust` and the new `studio:typecheck`, `studio:test` and `studio:check` are green in CI.

**Not part of the MVS** (see §9): real-time collaboration (E10), distributed training (E11), the headless TUI (E12), macOS, code signing, multi-user/company policy, cloud drives, the extension marketplace inside the Studio.

---

## 2. Where things stand

### 2.1 DLWAY-IDE today

| Area | State on 2026-12-01 | Evidence |
|---|---|---|
| Stack | Tauri 2, React 19, Vite 7, Zustand 5, Monaco 0.55, xterm 6, reactflow 11 | `package.json`, `src-tauri/Cargo.toml` |
| Size | 924 files under `src/`; 249 Rust files, ~73,000 lines under `src-tauri/src/` | file count |
| Editor core | Monaco with tabs and split, breadcrumbs, outline, markdown preview, command palette, quick open, keybindings, themes, zen mode | `src/components/Editor.tsx`, `Workbench.tsx` |
| Terminal | Real PTY (`portable-pty`) with xterm | `src/components/terminal/`, `commands/terminal.rs` |
| LSP | Client and host; bundled servers for Python (pyright), TypeScript, Rust, Lua, Bash; catalog of installable ones | `src-tauri/binaries/lsp/`, `domain/editor/lsp_catalog.rs` |
| Search, git | ripgrep search; SCM view, git graph, checkpoints; PortableGit bundled | `SearchView.tsx`, `ScmView.tsx`, `GitGraph.tsx`, `src-tauri/bundles/portable-git` |
| Extensions | Open VSX + `.vsix`, sandboxed extension host | `domain/extensions/marketplace.rs` |
| Debugging | DAP client; adapters resolved only for `node`/`pwa-node` and `cppdbg`/`lldb`. **No Python** | `commands/debug.rs` `resolve_debug_adapter` |
| Bottom panel | Problems, Output, Debug Console, Terminal, Ports, Jobs | `BottomPanel.tsx` |
| AI | Agent and chat (Ollama local, cloud providers), MCP, tool permissions | `src/agent.ts`, `components/copilot/` |
| ML | PyTorch "ML Studio" (30+ commands: train, cancel, runs, HPO, LR finder, ONNX export) on CSVs in the workspace | `domain/ai/ml_studio.rs`, `components/pytorch/` |
| Portable projects | The desktop half of the web's "Scale to GPU": opens `dlway.json` folders and zips, `dlway://` links, env check and `pip install`, starts/stops/kills the Python runner, tails `events.jsonl` | `domain/portable/mod.rs`, `commands/portable.rs` (19 commands), `components/modules/portable/` |
| Module catalog | 32 entries, all native panels (docs, performance, compliance, ML-ops, portable projects) | `catalog/dlway-modules.json`, `src/components/modules/` |
| Python environments | None. `portable.rs::python_for` tries the chosen path, `DLWAY_PYTHON`, `.venv`, then `pytorch.rs::resolve_python()` on `PATH` | `commands/portable.rs` |
| Notebooks | None (no `.ipynb` editor) | search for `ipynb` |
| Updater | `tauri-plugin-updater` is a dependency, never initialised | `Cargo.toml`, no use in `src-tauri/src` |
| Experimental code | **Deleted on 1 Dec** (D-3): `src/airi/`, the consciousness/biology/digital-life/sentient-core/cognitive-core/autonomous-agent files, `src/kortex/`, `AiriPanel`, `AiriOverlay`, `AiriConversation`, `ThoughtProcess`, `KortexInferencePanel`, `AimViewer`, `VisionPanel`, `SentientAvatar`, the VRM/three.js packages. Still present: `src/hermes/`, `src/claurst/`, `AneAccelerationPanel`, `GhostRuntimePanel`, `AntigravityHooksPanel`, voice/ElevenLabs, and the Rust kortex code | [01-groundwork.md](01-groundwork.md) G-5 |
| Licence blockers | kortex crates compiled in, claurst bundled, PortableGit (GPL-2.0) bundled, `claude-map/` | [40-quality-and-release.md](40-quality-and-release.md) Q-5 (closed 2026-12-03 except the owner's steps) |
| Working tree | 82 uncommitted changes (licensing files, theme work, extensions, keybindings) | `git status` |

### 2.2 DLWAY web Studio today

The Studio is one Next.js page (`app/studio/[[...view]]`) whose shell, `components/studio/StudioShell.tsx`, keeps every visited view mounted. Views (`lib/studio/views.ts`):

| Sidebar module | Its tools | Entry component |
|---|---|---|
| Projects | | `components/studio/Projects.tsx` |
| Explorer | Search, Source Control, AI Copilot | `CodeEditor.tsx` (+ `explorer/`, `sourceControl/`, `copilot/`) |
| Model Builder | (Train/Evaluate/Errors/Runs live inside it) | `ModelBuilder.tsx` + `builder/` |
| Experiments | | `experiments/ExperimentsView.tsx` |
| Data Hub | Connections, PrepFlow | `DataHub.tsx` + `datahub/`, `PrepFlowPanel/` |
| Pipelines | | `Pipelines.tsx` + `pipelines/` |
| Research | | `Research.tsx` + `research/` |
| Dashboard | | `Dashboard.tsx` + `dashboard/` |
| Deployment | | `Deployment.tsx` + `deployment/` |
| Fine-Tune | | `FineTune.tsx` + `finetune/` |
| Settings | | `settings/SettingsView.tsx` |

Smaller features live inside those: the Jobs centre, Signal Lab and Image Lab, live device capture, governance, the formula engine, the data grid, explanations, error analysis and tuning.

Runtimes: Pyodide in a worker (or an attached Jupyter server), TensorFlow.js (WebGL/WebGPU), DuckDB-WASM, a JS sandbox worker, OPFS and IndexedDB, isomorphic-git. The server side is 38 route files under `app/api/studio/` (Kaggle, Hugging Face, database proxy, AI relay, research, Jupyter relay) plus auth, billing and analytics.

### 2.3 Where the two overlap

| Web module | What the IDE already has | MVS direction |
|---|---|---|
| Explorer, Search, Source Control | Its own, native and better (real git, ripgrep, LSP) | Keep the IDE's. Do not bring the web's. |
| AI Copilot | Its own agent | Keep the IDE's agent as the one chat. Web modules' built-in AI features use the same provider. |
| Settings | Its own settings page | Keep the IDE's; add a "DLWAY Studio" group. |
| Projects | Recent workspaces, portable project registry | New small desktop Projects surface over the web's project store. |
| Model Builder | `ml-training-ui` catalog module (linear chains only, PyTorch codegen) | Web Model Builder replaces it. |
| Train/Evaluate | ML Studio (code-first), Portable Projects runner | Both stay; the web Builder trains through the portable runner on GPU. |
| Experiments | `mlflow-tracker` catalog module | Web Experiments is the main view; the MLflow module stays an add-on. |
| Pipelines | `mlops-pipelines` catalog module (KFP/TFX/native) | Web Pipelines is the main view; the KFP/TFX module stays an add-on exporter. |
| Deployment | `model-serving` catalog module | Web Deployment is the main view; "serve locally" hands off to the serving module. |
| Data Hub, PrepFlow, Dashboard, Research, Fine-Tune | Nothing | Bring from the web. |

---

## 3. The central decision: how the web modules get into the IDE

### 3.1 What the code says

The import graph of every Studio module was traced from its entry component (static and dynamic imports, `@/` and relative paths, `import type` excluded so only what runs is counted). The script is in [scripts/closure.mjs](scripts/closure.mjs) so it can be re-run.

| Entry | Files it pulls in at runtime | Lines |
|---|---:|---:|
| Fine-Tune (`FineTune.tsx`) | 321 | 51,000 |
| PrepFlow (`PrepFlowPanel/index.tsx`) | 473 | 82,100 |
| Deployment (`Deployment.tsx`) | 613 | 95,700 |
| Projects (`Projects.tsx`) | 981 | 151,100 |
| Copilot (`CopilotPanel.tsx`) | 1,021 | 156,600 |
| Experiments (`ExperimentsView.tsx`) | 1,025 | 159,000 |
| Research (`Research.tsx`) | 1,088 | 168,300 |
| Dashboard (`Dashboard.tsx`) | 1,210 | 182,400 |
| Model Builder (`ModelBuilder.tsx`) | 1,278 | 196,000 |
| Pipelines (`Pipelines.tsx`) | 1,287 | 191,700 |
| Data Hub (`DataHub.tsx`) | 1,324 | 216,900 |
| **The ten module views above together, without the Copilot panel** | **2,049** | **337,100** |
| **The whole Studio shell** (adds the web code editor, settings, copilot panel) | **2,262** | **372,700** |

With `import type` included (what `tsc` needs), even `lib/portable/ir/fromBuilderGraph.ts` reaches 1,364 files.

The leaf logic, on the other hand, is small:

| Leaf | Files | Lines |
|---|---:|---:|
| `lib/kaggle/client.ts` | 1 | 246 |
| `lib/huggingface/hubClient.ts` | 1 | 285 |
| `lib/runtime/jupyter/connection.ts` | 2 | 167 |
| `components/studio/builder/layerRegistry.ts` | 1 | 723 |
| `lib/portable/lower/pytorch.ts` (PyTorch code from the IR) | 4 | 1,005 |
| `lib/experiments/compare.ts` | 7 | 1,803 |
| `lib/dataHub/transform/compileSql.ts` (PrepFlow to SQL) | 21 | 3,658 |
| `lib/portable/ir/fromBuilderGraph.ts` | 17 | 7,300 |
| `components/studio/builder/shapes/` | 29 | 9,126 |
| `components/studio/dashboard/chartGenerators/` | 144 | 19,298 |

The first seven rows count type imports as well; the last three count runtime imports only (with types they too reach the hubs). Either way they are small next to the views.

**What that means:** the modules are not separable. A handful of hubs (`lib/project-store.ts`, the pipeline adapter registry `lib/pipelines/adapters/`, `lib/dataHub/`, `lib/ml/preprocessing/`) are reached from everywhere, so "copy just the Model Builder" copies more than half of the Studio. Copying those ten views together (2,049 files) costs about one and a half times what the Data Hub alone (1,324) does, not ten times.

### 3.2 The options

| | A. Rebuild each module natively, small | B. Vendor the whole Studio, replace its web-only seams | C. Load the hosted web Studio in a window | D. Extract a shared package first |
|---|---|---|---|---|
| What it is | New React panels + Rust per module, copying only leaf logic | Copy the Studio's code into the IDE unchanged; run it inside the IDE; swap storage, network, Python, identity, theme for desktop versions | A webview pointed at dlway.org/studio | Turn `lib/` + `components/studio/` into a workspace package both apps import |
| Effort to "all modules work" | ~30 person-weeks for basic versions of the modules, on top of the same native seams B needs | ~14 person-weeks for the host and seams, then ~10 for per-module work (§6.3) | Days | ~6 weeks of refactoring the live web product first, then the same seams as B |
| Parity with the web | Low; two products drift apart | Full, by construction | Full | Full |
| Desktop value (disk, native Python, GPU, no server) | High | High at the seams | None: needs the internet and an account, data goes through the web server | High |
| Divergence over time | Permanent fork of behaviour | Controlled by a sync script and a list of overrides | None | None |
| Risk | Scope; quality of 11 rewrites | Theme mismatch; bundle size; browser runtimes inside a WebView | Breaks the local-first promise; useless offline | Blocks the MVS on a refactor of a live product |

### 3.3 Decision: B for the MVS, moving toward D afterwards

**Vendor the Studio into the IDE, keep the vendored code read-only, and give it desktop implementations of the seven seams in §4.3.** Then, after the MVS, move the seams' interfaces into the web repo (a `lib/platform/` layer) so both builds choose an implementation at build time and the overrides disappear (that is option D, done gradually instead of up front).

Why:

- **It is the only option that gives every module within an MVS timeline.** The closure numbers show partial copying is not cheaper than full copying, and rebuilding 11 modules is several times the work.
- **The desktop's value is concentrated at the seams.** Real files instead of OPFS, native Python and CUDA instead of Pyodide, direct network calls instead of a server relay, no account. Those are about a dozen well-bounded adapters, each testable on its own.
- **It keeps the promise both products make**: one UI language and one project format, so a project moves between Web and Desktop with no conversion.
- **The same team owns both repos**, so small upstream changes that make vendoring easier are cheap (listed in [02-studio-host.md](02-studio-host.md) H-11).

What it costs, honestly:

- **Two visual styles in one window.** The Studio uses Tailwind and shadcn/ui; the IDE uses its own tokens. Mitigation: a theme bridge that feeds the IDE's theme colours into the shadcn variables, so Studio tabs follow the IDE theme (02 H-7). Studio tabs will still look like a different app at the level of spacing and controls. Accept for the MVS.
- **Bundle and installer size.** The Studio adds about 340,000 lines of TypeScript and its assets (DuckDB-WASM, pdf.js, Tesseract, TF.js, transformers.js). All of it is lazy-loaded behind Studio tabs, so start-up does not change; the installer grows (measure in 02 H-15, trim what the MVS does not need).
- **Browser runtimes inside a WebView.** DuckDB-WASM and TF.js keep their browser ceilings for data that stays in the WebView. Mitigation: Python and training go native from day one (Jupyter kernel, portable runner); large files go through range reads; native DuckDB is the first post-MVS item.
- **Two engines.** WebView2 (Windows) is Chromium, so the Studio behaves as in Chrome. WebKitGTK (Linux) lacks WebGPU and may lack parts of OPFS; those features fall back or become best effort on Linux ([06-linux.md](06-linux.md)). macOS (WKWebView) is after the MVS.
- **A sync discipline.** Someone runs `npm run studio:sync` at least once a sprint and reviews stale overrides.

### 3.4 The rules that keep B maintainable

1. **`src/studio/vendor/` is never edited by hand.** It is an exact copy of a pinned web commit.
2. **Desktop behaviour lives in `src/studio/desktop/`.** To change a web file's behaviour, put a file at the same relative path under `src/studio/desktop/overrides/`; a Vite resolver plugin and the Studio tsconfig pick the override for both `@/…` and relative imports (02 H-5).
3. **Every override keeps the original's exports and types.** A generated contract test fails if an override drops or changes an export (02 H-6).
4. **`npm run studio:sync` is the only way the vendor folder changes.** It copies the runtime and type closure of the Studio entry points from `../DLWAY` at a named commit, writes `src/studio/VENDOR.json` (web commit, every file's sha256, the base hash of each overridden file), and fails if an overridden file changed upstream ("override stale, review it").
5. **Web-only features are switched off in one place**, `src/studio/desktop/features.ts`, not by deleting code.
6. **When an upstream change is cheaper than an override, make it upstream** in `DLWAY/` and re-sync (e.g. route all `/api` calls through one function, read `NEXT_PUBLIC_*` through one module).

---

## 4. Target architecture

### 4.1 Where things go

```
DLWAY-IDE/
  src/
    studio/
      vendor/                    exact copy of DLWAY web code (lib/, components/studio/, components/ui/, hooks/, app/globals.css)
      desktop/
        overrides/               same relative paths as vendor/; replaces web-only files (storage, auth, api, runtimes…)
        platform/                the only Studio code that calls Tauri (fs, api, python, secrets, runs)
        api/                     the desktop router behind fetch('/api/…'): one handler per web route
        host/                    StudioHost, StudioTab, project binding, navigation bridge, providers
        shims/next/              link, navigation, dynamic, headers, server (type-only)
        theme/                   theme bridge, studio.css (Tailwind, scoped preflight, web globals)
        features.ts              which web features are on for the desktop
        __tests__/               override contracts, router, polyfills, host smoke tests
      VENDOR.json                web commit + hashes (written by studio:sync)
    public/                      gains the web's worker files and runtime assets (duckdb/, pdfjs/, schemas/, …)
    components/studio-shell/     IDE-side UI: DLWAY activity-bar view, project tree, New Project wizard, env picker
  src-tauri/src/
    domain/studio/               NEW: fsx (file access for the polyfill), secrets, kaggle, huggingface, database, ai relay, research, jupyter launcher
    application/commands/studio.rs
    domain/pyenv/                NEW: interpreter discovery, venv/conda create, pip operations
  scripts/
    studio-sync.mjs              vendoring tool (closure, copy, hashes, stale-override check, npm dep diff)
    studio-closure.mjs           the import-graph tool (from docs/mvs/scripts/closure.mjs)
  tsconfig.studio.json           strict, paths "@/*" → [desktop/overrides/*, vendor/*]
  vitest.studio.config.ts        runs vendored web tests + desktop tests
```

### 4.2 Runtime picture

```
┌──────────────────────────── IDE window (WebView2) ─────────────────────────────┐
│ Activity bar │ Side bar               │ Editor area (tabs)                │ Chat │
│  Explorer    │  Explorer / Search /   │  main.py (Monaco)                 │ IDE  │
│  Search      │  SCM / DLWAY project   │  Data Hub        ← Studio tab     │agent │
│  SCM  Debug  │  tree (datasets,       │  Model Builder   ← Studio tab     │      │
│  DLWAY ◆     │  designs, runs, …)     │  Dashboard: sales← Studio tab     │      │
│  Extensions  │                        │  analysis.ipynb  ← Notebook tab   │      │
│              ├────────────────────────┴───────────────────────────────────┴──────┤
│              │ Problems · Output · Terminal · Jobs (Studio jobs + runner logs)    │
└──────────────┴────────────────────────────────────────────────────────────────────┘
   Studio code (vendored) ── overrides ──► desktop/platform ──invoke──► Rust (src-tauri)
     ├─ fetch('/api/studio/…') ─► desktop/api router (web routes ported to TS) ─► Rust egress, keychain, DB drivers
     ├─ showDirectoryPicker / OPFS ─► File System Access polyfill ─► Rust fsx (workspace + ~/.dlway)
     ├─ Python (attached runtime + desktop pyodide-worker.js) ─► local Jupyter Server (spawned by Rust from the project's env)
     ├─ "Train on GPU" ─► portable runner (domain/portable) ─► python train.py on CUDA
     ├─ DuckDB-WASM, TF.js, ONNX Runtime Web ─► stay in the WebView (assets served locally)
     └─ account / analytics / billing ─► local stubs (one local user, nothing sent)
```

### 4.3 The seven seams

| # | Seam | Web today | Desktop MVS | After the MVS | Plan |
|---|---|---|---|---|---|
| 1 | **Files and storage** | File System Access API for folders; OPFS for dataset blobs; IndexedDB for the project store | A File System Access polyfill over Rust (`showDirectoryPicker`, `FileSystemDirectoryHandle`, writable streams). OPFS's `openScratch` returns a polyfilled handle at `<project>/.dlway/blobs/`. IndexedDB stays as a cache; the project manifest is mirrored to `.dlway/project.json` as the web already does for folders | Native file watching feeding the Studio's folder watch | 02 H-8, 03 N-1 |
| 2 | **Network and server routes** | `fetch('/api/studio/…')` to Next routes | A `fetch` interceptor sends `/api/*` to a desktop router; each handler is the web route ported to TypeScript, with Rust supplying CORS-free network that injects secrets (`egress`) and the database drivers; account-type routes answer locally | Upstream: all calls through one `studioApi()` | 02 H-9, 03 N-3…N-8 |
| 3 | **Identity and plans** | Accounts, JWT, plans, analytics | One local user, every feature allowed, analytics and feedback off, company policy hidden | Optional sign-in for sync later | 02 H-10 |
| 4 | **Python** | Pyodide worker (spawned directly by several modules), or an attached Jupyter server through a server relay | Rust starts a Jupyter Server from the project's environment; the Studio is attached to it on open; and a desktop `pyodide-worker.js` with the web worker's message protocol runs each worker's code on its own kernel of that server, so module code that spawns "Pyodide" runs native Python unchanged | Same server shared with notebooks and the debugger | 03 N-9, N-10 |
| 5 | **Training and GPU** | TF.js in a worker; "Scale to GPU" exports and opens `dlway://` | TF.js stays for browser-only designs; "Scale to GPU" starts the portable runner in-process (no deep link) and the Runs tab reads `dlway/runs/` from disk | Distributed training (E11) | modules/13 |
| 6 | **Data engine** | DuckDB-WASM, files registered as Blobs | DuckDB-WASM served locally; large files registered by URL over the asset protocol with range reads (spike) | Native DuckDB in Rust behind the same `EngineHandle` interface | 02 H-0 (S-2), modules/11 |
| 7 | **Look and feel** | Tailwind 4, shadcn/ui, web tokens in `app/globals.css` | Tailwind via `@tailwindcss/vite` with preflight scoped to `.dlway-studio`; web tokens fed from the IDE theme; Radix portals mounted inside a `.dlway-studio` container | Shared tokens between both apps | 02 H-7 |

### 4.4 How the Studio shows up in the IDE

- **A "DLWAY" entry in the activity bar** opens a side bar with two parts: the modules (Data Hub, PrepFlow, Model Builder, Experiments, Pipelines, Dashboard, Deployment, Fine-Tune, Research, Projects) and the **project tree**: Datasets › versions, Recipes, Designs, Runs, Pipelines, Dashboards, Deployments, Research sessions, read from the web project store.
- **Each module opens as an editor tab** (`EditorTab.type = 'studio'`, path `dlway://studio/<view>`), beside code and notebooks, and can be split, moved and closed like any tab. Studio tabs stay mounted while open (the web assumes always-mounted views), hidden when not active.
- **Explorer integration**: right-click a `.csv`, `.parquet`, `.xlsx` or `.json` → "Open in Data Hub"; double-click `dlway.json` → open the project; `.dlway/model/graph.json` → Model Builder; `.dlway/visualizations/*.json` → Dashboard.
- **Commands**: `DLWAY: Open Data Hub`, `DLWAY: New Project…`, `DLWAY: Select Python Environment`, `DLWAY: Train on GPU`, … in the IDE command palette.
- **Generated code** (Model Builder "Generate code", PrepFlow "Export Python", Deployment app sources) opens as a real file in the workspace, in Monaco.
- **Jobs**: Studio jobs (imports, profiles, pipeline runs) and runner logs appear in the IDE's Jobs bottom tab.
- **Status bar**: active Python environment, GPU/CUDA state, running jobs.
- **AI**: the IDE agent stays the only chat. The Studio's built-in AI actions (canvas suggestions, research extraction, dashboard questions) go through the same provider the IDE is configured with. The agent gets a few Studio tools (modules/20).

### 4.5 The project model

- **A DLWAY project is a folder.** Opening a folder in the IDE opens (or offers to create) the matching Studio project. There are no browser-only projects on the desktop.
- On disk, the folder uses what the web already writes for disk-backed projects:
  - `dlway.json` + `dlway/` — the portable format v1 ([DLWAY/docs/project-format.md](../../../DLWAY/docs/project-format.md)): designs, datasets, runs, environment.
  - `.dlway/project.json` — the asset registry (`lib/project-store.ts`), plus `.dlway/model/graph.json`, `.dlway/visualizations/`, `.dlway/pipelines/`, `.dlway/research/`, `.dlway/agents/`, `.dlway/commands/`, `.dlway/mcp.json`.
  - New for the desktop: `.dlway/blobs/` (content-addressed dataset bytes, git-ignored) and `.dlway/studio-desktop.json` (environment choice, desktop-only settings).
  - The IDE's own module data keeps living in `.dlway/modules/<id>/`; no path collides.
- **The same folder opens in the Web Studio** through the browser's folder picker, and the web reads what the desktop wrote. That round trip is an acceptance test (40 §3).

### 4.6 Security and privacy

- **CSP** (`tauri.conf.json`) gains `'wasm-unsafe-eval'` (DuckDB, TF.js WASM, ONNX Runtime, sql.js, h5wasm), `ws://127.0.0.1:*` (the local Jupyter server), the Hugging Face hosts for range reads and model files, and `blob:`/`data:` where the Studio uses them. Nothing broader. The JS sandbox worker that needs `'unsafe-eval'` is off on the desktop in the MVS (02 H-12).
- **Secrets** (Kaggle key, Hugging Face token, database passwords, AI keys) go into the OS keychain through Rust, never into `localStorage` or project files.
- **File access** from the Studio is limited to the open workspace roots and `~/.dlway/studio/`; the Rust side checks every path.
- **Workspace trust** gates the Python kernel, pipelines and the runner, as it gates tasks today.
- **No telemetry.** The Studio's analytics, feedback and error reporting are stubbed to do nothing.

---

## 5. Module matrix

"Must work" is the MVS acceptance bar. Everything else the module does comes along and is checked as "best effort" during QA.

| Module | Must work in the MVS | Off on the desktop for now | Plan |
|---|---|---|---|
| Projects | New project from template, open folder as project, recent projects, project details, delete/close | Browser-only projects, storage quota view, tab lock UI | [modules/10-projects.md](modules/10-projects.md) |
| Data Hub | Import CSV/TSV/JSON/JSONL/Parquet/Excel from disk; preview grid; profile; versions and lineage; SQL query; Kaggle search + download; Hugging Face dataset search + import; samples | Google Drive, OneDrive, cloud buckets, device capture over WebUSB/Serial (best effort) | [modules/11-datahub.md](modules/11-datahub.md) |
| Connections | PostgreSQL, MySQL, SQLite: connect, test, browse schema, preview, query into a dataset | MongoDB, Snowflake, BigQuery, SQL Server, Redshift-specific features, writes | [modules/11-datahub.md](modules/11-datahub.md) |
| PrepFlow | Build a Source→Steps→Output flow with the core cleaning/encoding/scaling/split steps; preview; run via DuckDB; save a new dataset version; save a recipe; export Python | Steps that need the JS sandbox | [modules/12-prepflow.md](modules/12-prepflow.md) |
| Model Builder | Canvas, layers, shape checks, templates; generate TF.js and PyTorch code; train in the WebView (TF.js); **Train on GPU** (portable runner); live curves; evaluate; Runs tab | Browser checkpoints across sessions (best effort), Hugging Face blocks on GPU | [modules/13-model-builder.md](modules/13-model-builder.md) |
| Experiments | List runs (browser and native), compare metrics, overlay curves, diff configs | | [modules/14-experiments.md](modules/14-experiments.md) |
| Pipelines | Graph editor; read dataset, recipe, train, evaluate, quality gate, run code, export; manual run; schedule while the IDE is open; run history | Steps for cloud drives, buckets, devices, publishing to the web | [modules/15-pipelines.md](modules/15-pipelines.md) |
| Dashboard | Shelf-based chart builder on a dataset (bar, column, line, scatter, table, KPI, donut, histogram); filters; save; several dashboards | Maps that need online tiles, writeback | [modules/16-dashboard.md](modules/16-dashboard.md) |
| Deployment | Single-HTML app, web app zip, ONNX export with parity check, Python app (FastAPI/Gradio/Streamlit) sources; preview; "serve locally" | Publishing to HF Spaces / GitHub Pages (best effort with a pasted token) | [modules/17-deployment.md](modules/17-deployment.md) |
| Fine-Tune | Hugging Face model search; generate the fine-tuning script; run it in the project's environment; head-tuning on a saved model | | [modules/18-finetune.md](modules/18-finetune.md) |
| Research | Add a PDF or arXiv id; read pages; extract facts with the configured AI; edit config; generate a PyTorch project; run baselines | In-device OCR of scanned pages (Tesseract, GLM worker); the provider's vision model is used instead | [modules/19-research.md](modules/19-research.md) |
| AI | IDE agent unchanged; Studio AI actions use the IDE's provider; agent gets Studio tools | Company policy, server-managed keys | [modules/20-ai.md](modules/20-ai.md) |
| Settings | DLWAY Studio group in IDE settings: AI provider (shared), Kaggle, Hugging Face, Python environment, data location, compute | Account, billing, privacy-of-account sections | [modules/21-settings.md](modules/21-settings.md) |
| Code, Search, Git | IDE's own; web generated code lands in Monaco; web templates feed New Project | Web's isomorphic-git, Pyodide editor | [modules/22-code-search-git.md](modules/22-code-search-git.md) |

---

## 6. Phases, order and timeline

### 6.1 Phases

| Phase | What | Exit criterion | Plan |
|---|---|---|---|
| **P0 Groundwork** | Commit the working tree, branch, CI baseline, licence blockers, hide experimental surfaces, decide the open questions (§10) | CI green on `mvs` branch; nothing experimental visible; kortex out of the build | [01-groundwork.md](01-groundwork.md) |
| **P1 Studio host** | Sync tool, first vendor drop, build config, shims, theme, FS polyfill, API router skeleton, identity stubs, StudioHost, DLWAY side bar, project binding | Every Studio module opens as a tab in the IDE without crashing; projects open from folders | [02-studio-host.md](02-studio-host.md) |
| **P2 Native seams** | Rust commands (fsx, secrets, egress, database drivers, environments, Jupyter launcher) and the web routes ported to TS on top of them (Kaggle, HF, databases, AI relay, research); kernel-backed Python worker; portable runner hand-off | Each `/api/studio/*` route the MVS needs has a desktop handler; Python runs natively | [03-native-seams.md](03-native-seams.md) |
| **P3 Modules** | Bring each module to its "must work" list | All module acceptance tables pass | [modules/](modules/) |
| **P4 IDE core** | Environment manager UI, notebooks, Python debugging, Run button, data viewers, New Project, settings, updater, cleanup | IDE acceptance table passes | [04-ide-core.md](04-ide-core.md) |
| **P5 Consolidate, QA, release** | Retire duplicates, QA matrix, demo script, performance budgets, installer, notices | The four MVS conditions in §1 | [30-consolidation.md](30-consolidation.md), [40-quality-and-release.md](40-quality-and-release.md) |

P2, P3 and P4 overlap: once P1's host is in, one person can work the Rust seams while the other works modules that need no new seam (PrepFlow, Dashboard, Experiments run on DuckDB-WASM and the polyfill alone).

### 6.2 Dependency order

```
P0 ──► P1 (H-0 … H-16) ─────────────┬──► P3: PrepFlow, Dashboard, Experiments, Projects   (need only seams 1, 3, 6, 7)
                                   ├──► P2: fsx ─► Data Hub file import
                                   │        secrets + Kaggle/HF ─► Data Hub hubs, Fine-Tune search
                                   │        databases ─► Connections
                                   │        AI relay ─► Research, Studio AI actions, Copilot tools
                                   │        env manager + Jupyter ─► Python steps, Fine-Tune runs, notebooks (P4)
                                   │        runner hand-off ─► Model Builder "Train on GPU", Pipelines train step
                                   └──► P4: env manager UI, notebooks, debugging, Run button (C-track)
P3 + P4 ──► P5 consolidation, QA, installer
```

### 6.3 Effort (full roadmap; the two-week cut is in [00-two-week-mvs.md](00-two-week-mvs.md))

Estimates are in developer-days (d) and include tests. They assume ordinary pace; mechanical work (porting route handlers, overrides, the sync tool) goes faster with heavy AI assistance, so treat them as an upper bound.

| Phase | Developer A | Developer B | Total |
|---|---:|---:|---:|
| P0 Groundwork (01) | 4.5 | 4.5 | 9 |
| P1 Studio host (02) | 25 | 13 | 38 |
| P2 Native seams (03) | — | 30.5 | 30.5 |
| P3 Modules (10–22) | 48.5 | — | 48.5 |
| P4 IDE core (04) | — | 29.5 | 29.5 |
| P5 Consolidation, QA, release (30, 40) | 6.5 | 6.5 | 13 |
| **Total** | **84.5** | **84** | **168.5** |

At about 4.5 productive days a week each, that is **about 19 weeks**, or ten two-week sprints with the last one as buffer.

### 6.4 Timeline (if started on Monday 7 December 2026)

| Sprint | Dates | Developer A (host, modules) | Developer B (Rust, IDE core) |
|---|---|---|---|
| S1 | 7–18 Dec | G-1, G-2, G-3, G-6, G-8; H-1 sync tool | G-4 licence work, G-5 experimental gates, G-7 baseline; H-0 spikes |
| S2 | 21 Dec–1 Jan | H-2 first vendor drop, H-3 dependencies, H-4 shims | N-1 fsx + H-8 polyfill, N-2 secrets |
| S3 | 4–15 Jan | H-5 build config, H-6 contracts, H-9 router, H-10 identity, H-11 upstream changes | H-7 theme, H-12 runtimes and CSP, N-3 egress |
| S4 | 18–29 Jan | H-13 host and tabs, H-14 binding, H-16 tests → **P1 exit** | H-15 size budget, N-9 environments, N-10 Jupyter (start), C-4 Run Python |
| S5 | 1–12 Feb | Projects, PrepFlow, Experiments; Dashboard (start) | N-10 (kernel-backed worker), N-11 runner, N-12 jobs, N-13 trust, N-4 Kaggle, N-5 HF |
| S6 | 15–26 Feb | Dashboard, Data Hub | N-6 databases; C-1 environment UI |
| S7 | 1–12 Mar | Model Builder; code/git overrides; Deployment (start) | N-7 AI relay, N-8 research; C-3 debugging, C-6 New Project |
| S8 | 15–26 Mar | Deployment, Pipelines, Fine-Tune | C-2 notebooks, C-7 first run |
| S9 | 29 Mar–9 Apr | Research, AI tools, Settings; first full QA pass | C-5 viewers, C-8 updater, C-9…C-13 |
| S10 | 12–23 Apr | P5: consolidation, QA fixes, demo rehearsals | P5: installer, notices, performance, release |

The holiday weeks in S2 will be slower; S10 absorbs the slip.

### 6.5 If the MVS must be ready sooner

Cut in this order; each line says what it saves and what the MVS loses. Cutting all seven saves about 23 d (between two and three weeks for two people).

| # | Cut | Saves | Instead |
|---|---|---:|---|
| 1 | Native notebook editor (C-2) | 6 d | "Open notebook in JupyterLab": start JupyterLab from the project's environment and open it in the browser (1 d) |
| 2 | Research as a "must work" module | 4 d | It comes along as best effort |
| 3 | Updater (C-8) and offline help (C-11) | 3 d | Download new versions by hand; docs on the website |
| 4 | Projects tab (M-PR-1…3) | 2.5 d | The DLWAY side bar and the Welcome screen's recent list |
| 5 | MySQL (keep PostgreSQL and SQLite) and research fetching (N-8) | 2.5 d | |
| 6 | Data viewers beyond CSV/Parquet preview (C-5) | 1.5 d | |
| 7 | Dashboard Ask and run-history source; Pipelines GPU step; publishing tests | 3.5 d | They stay best effort |

With a fixed presentation date, count back from it and cut from the top of this table until the remaining work fits.

---

## 7. Conventions

- **Branching**: work on `mvs` (from `master` after P0's commit); one short branch per task ID (`mvs/H-7-theme-bridge`), merged by PR with CI green.
- **Task IDs**: `G-` groundwork, `H-` host, `N-` native seams, `C-` IDE core, `M-<module>-` module work, `X-` consolidation, `Q-` QA/release. Every PR names its ID.
- **Layering**: Tauri is called only from `src/infrastructure/**` (IDE) and `src/studio/desktop/platform/**` (Studio). `scripts/check-architecture.mjs` is extended to enforce this for `src/studio/` (02 H-5).
- **Rust**: thin `#[tauri::command]` wrappers in `application/commands/studio.rs` and `pyenv.rs`; logic in `domain/studio/` and `domain/pyenv/`; every command returns `Result<T, String>` with a sentence a person can read; paths checked against the workspace roots.
- **Tests**: vendored web tests for the libs we rely on run in `npm run studio:test`; every override has a contract test; every Rust handler has unit tests with recorded responses (no network in CI).
- **Docs**: each module plan's acceptance table is updated with the date and result when it passes. User docs: the web's docs pages (`lib/content/docPages.ts`) are vendored; desktop differences go in `docs/desktop-differences.md`.
- **Licences**: vendored code is DLWAY's own (DLWAY Community License, the same licence as the IDE). New npm and Rust dependencies go into `THIRD_PARTY_NOTICES.md` through `scripts/third-party-notices.mjs` (Q-6).

---

## 8. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| A web feature depends on a browser API WebView2 lacks or restricts (File System Access permissions, WebUSB, Serial, WebGPU) | Medium | Medium | Polyfill File System Access ourselves; feature-flag device capture; spike WebGPU in week 1 (H-0) |
| The polyfill's `getFile()` must load whole files into memory over IPC; large datasets are slow or crash | High for files > 1 GB | High | Range reads over the asset protocol for DuckDB (H-0 spike); size guard with a clear message; native DuckDB post-MVS |
| Theme bridge leaves the Studio visibly different | High | Low | Accept for the MVS; spacing/size tweaks in `studio.css`; shared tokens post-MVS |
| Vendor drift: the web changes every day | High | Medium | Pin a commit per sprint; `studio:sync` reports stale overrides; upstream enabling changes cut the number of overrides |
| `tsc` over 2,000+ vendored files is slow | Medium | Low | Separate `tsconfig.studio.json` with `incremental`; run in CI and on demand |
| Installer size grows by 100 MB+ | Medium | Medium | Measure (H-15); drop Tesseract, WebLLM and GLM OCR assets from the MVS if unused |
| CSP: the Studio's JS sandbox and chart frames need permissions the app-wide CSP cannot scope | Medium | Medium | JS sandbox off on desktop; chart frames load D3 from local assets; test each frame type (02 H-12, spike S-5) |
| Jupyter Server missing or broken in the user's environment | High on first run | High | Environment manager installs the DLWAY base set (`jupyter_server`, `ipykernel`, `numpy`, `pandas`, `pyarrow`) on project creation, with a one-click repair |
| Two copilots confuse people | Medium | Low | One chat (the IDE agent); Studio AI shows as actions, not a second chat |
| Licence work slips and blocks release | Medium | High | It is P0; kortex replaced and removed 2026-12-03 |
| Scope creep from "comes along for free" features | High | Medium | Only "must work" lists block the MVS; everything else is best effort |

---

## 9. After the MVS

In rough priority order:

1. **Upstream the seams (option D):** a `lib/platform/` interface in the web repo (files, api, python, identity, runs), implemented by the web and by the desktop; delete the overrides.
2. **Native DuckDB** in Rust behind `EngineHandle` (no WebView memory ceiling for data).
3. **Native PrepFlow execution** on native DuckDB (E2's last story).
4. **macOS**, more Linux distributions, signed installers for all three (E14).
5. **Python environments**: conda/pyenv management beyond venv, CUDA toolkit checks (rest of E9).
6. **Headless TUI** (E12), **collaboration** (E10), **distributed training** (E11).
7. **Portable format v1.1**: dashboards, recipes and pipelines in `dlway/` so the runner and other tools can read them.

---

## 10. Decisions needed from you

These change the plan; each lists the recommended answer. **Answered on 1 December 2026: see [decisions.md](decisions.md)** (D-1 to D-7; D-4 Git behaves like VS Code, D-5 managed Python with venv as the default, D-6 Windows and Linux).

1. **Approach**: vendor the Studio now (B) and upstream the seams later, rather than rebuild modules natively (A). *Recommended: B.*
2. **The IDE's overlapping catalog modules** (`ml-training-ui`, `mlops-pipelines`, `mlflow-tracker`, `model-serving`): retire `ml-training-ui`; keep the other three as optional add-ons. *Recommended as stated* (30-consolidation.md).
3. **Experimental surfaces** (Airi avatar, voice, the "consciousness/biology/digital-life" agent code, Kortex panels, ANE, Ghost runtime, Antigravity hooks, Hermes, Claurst): hide behind a `dlway.experimental` setting for the MVS, delete after. *Recommended: hide now, delete after the MVS.*
4. **PortableGit**: *decided 2026-12-03: not shipped; downloaded on first start when the computer has no Git.*
5. **Default Python setup on first run**: create a project `.venv` automatically, or ask. *Recommended: ask once per project, default "create .venv with the DLWAY base packages".*
6. **Target platforms for the MVS**: Windows only. *Recommended.*
