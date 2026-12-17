# Running the Project

This is a **Tauri 2** desktop app:

- **Frontend:** React + Vite (`src/`), served on `http://localhost:5173` in dev
- **Backend:** Rust (`src-tauri/`)

## 1. Prerequisites

| Tool | Requirement |
| --- | --- |
| Node.js | **23.6 or newer** (24 LTS recommended). Enforced by `engines` in `package.json`. |
| Rust | Stable toolchain via [rustup](https://rustup.rs) |
| Windows extras | MSVC Build Tools (C++ workload) and WebView2 runtime |

Check versions:

```powershell
node -v
rustc --version
```

### Upgrading Node

Older Node versions (e.g. 22.16) fail with `ERR_UNKNOWN_FILE_EXTENSION ".ts"` because the scripts in `scripts/*.ts` are run directly by Node, which needs native TypeScript support (23.6+).

```powershell
# nvm-windows
nvm install 24
nvm use 24

# or winget
winget install OpenJS.NodeJS

# or conda
conda install -c conda-forge nodejs=24
```

Open a **new terminal** afterwards and confirm `node -v`.

## 2. Install dependencies (once)

```powershell
cd D:\GitHub\DLWAY\DLWAY-IDE
npm install
```

If you switched Node versions, re-run `npm install`.

### The DLWAY Studio modules

The IDE contains the web Studio's modules (Data Hub, Model Builder, Dashboard and so on). The web
repository must sit next to this one (`..\DLWAY`, or set `DLWAY_WEB_DIR`), with `npm install` run in
it once.

| Command | Purpose |
| --- | --- |
| `npm run studio:sync` | Copy the web Studio code into `src/studio/vendor/` (never edit that folder) |
| `npm run studio:check` | Fail if a vendored file was edited by hand |
| `npm run studio:assets` | Copy DuckDB, pdf.js, chart libraries and DuckDB extensions into `src/public/` (also run by `npm install`) |
| `npm run studio:smoke` | After `npm run build`: open every module in headless Chrome with the app's CSP |

The modules query data with DuckDB running natively in the app (`src-tauri/src/domain/studio/engine.rs`). The first
Rust build compiles DuckDB itself, which takes several minutes. To compare against the website's WebAssembly engine,
run `localStorage.setItem('dlway.engine', 'wasm')` in the Studio frame's console (remove it to go back).

### Python, project files and the web Studio's native layer

DLWAY manages Python itself (nothing to install, no PATH changes): open a folder, then **DLWAY → Python** (or the
status bar item "Set up Python"). The first environment downloads the Python manager (uv) and Python once into
`~/.dlway/` (set `DLWAY_HOME` to put it elsewhere). The project's choice is kept in `.dlway/studio-desktop.json`; new
terminals in the project have the environment first on `PATH`, and **Python: Run Python File** runs the open file in it.

The Studio keeps a project's records (datasets, versions, models, runs, dashboards, pipelines) in
`<project>/.dlway/project.db`, so copying the folder copies them; `.dlway/` data stays out of Git. It keeps dataset
copies in `<project>/.dlway/store/` (with a `.gitignore` for it) and writes
exports, figures (`outputs/figures/`) and the portable project (`dlway.json`) into the open folder.

Rust tests for these parts (run from `src-tauri`):

```powershell
cargo test --lib -- domain::studio domain::pyenv               # fast, offline
cargo test --lib domain::pyenv -- --ignored --test-threads=1   # downloads uv and Python, creates a venv (needs the internet)
```

`npm run studio:sync` reads the web repository's **working tree**. If the web repository has uncommitted edits, sync from
a clean checkout so the vendored copy matches a commit: `git clone --local -c core.autocrlf=false ../DLWAY ../dlway-web-head`, then
`DLWAY_WEB_DIR=../dlway-web-head npm run studio:sync`. The commit is recorded in `src/studio/VENDOR.json`, with
`"dirty": true` when the tree was not clean.

## 3. Development

### Frontend only (browser)

```powershell
npm run dev          # Vite on :5173, exposed on the network (0.0.0.0)
npm run dev:direct   # Vite on :5173, localhost only
```

Features that call Tauri commands (Rust backend) will not work in a plain browser.

### Frontend + backend (desktop app)

```powershell
npm run dev:full
```

Aliases: `npm run tauri:dev`, `npm run dev:tauri` (all run `npx tauri dev`).

What happens:

1. `beforeDevCommand` in `src-tauri/tauri.conf.json` runs `npm run dev` (Vite on port 5173).
2. Cargo compiles the Rust backend in `src-tauri/`.
3. The desktop window opens, pointing at the dev server.

The first Rust compile takes several minutes; later runs are incremental.

> Port 5173 is fixed (`devUrl`). If another process is using it, `tauri dev` fails. Stop that process first.

### Backend only

```powershell
cargo check --manifest-path src-tauri/Cargo.toml
npm run test:rust
```

## 4. Tests and checks

```powershell
npm test                 # architecture check + vitest
npm run test:watch       # vitest in watch mode
npm run typecheck        # TypeScript type-check
npm run studio:typecheck # type-check of the Studio frame (vendored web code; three known errors are allowed)
npm run studio:check     # the vendored Studio equals its record
npm run studio:test      # the web repository's own tests against the vendored code (needs ../DLWAY with npm install)
npm run test:rust        # Rust unit tests
npm run test:all         # all of the above test suites
```

Checks against the real app (a test instance with its own data folder, driven through WebView2's debugging port):

| Script | What it does |
| --- | --- |
| `scripts/real/run-packaged.ps1` | Starts a built `dlway.exe` as a test instance (`DLWAY_TEST_INSTANCE`, `DLWAY_HOME`, debugging port 9333) |
| `node scripts/bench/startup.mjs <dlway.exe> <empty DLWAY_HOME> [csv]` | Start-up, first module, memory and a CSV import (Q-4 budgets) |
| `node scripts/bench/train-engines.mjs [--runs 5]` | Model Builder's design trained on TF.js, PyTorch CUDA and PyTorch CPU in a running test instance; medians and the CUDA/TF.js ratio |
| `node scripts/parity/classical.mjs` | The native classical algorithms against the web's training scripts |

## The `dlway` command line

`src-tauri/src/bin/dlway_cli.rs` builds `dlway-cli`, a console program that trains a project's design with the
portable runner (`dlway train <project> --device cuda:0`, `dlway runs <project>`). `cargo build` builds it beside
the app; release builds copy it into `src-tauri/binaries/cli/` so the installer ships it, and DLWAY's terminals have
it as `dlway` (a small `dlway.cmd` in `<DLWAY home>/bin`, first on the terminal's `PATH`).

## 5. Production build

```powershell
npm run build:tauri
```

This runs, in order:

1. `npm run prebuild:sidecar` (`scripts/prebuild-release.ts`, prepares sidecar binaries)
2. `npm run build` (Vite production build into `dist/`)
3. `npx tauri build` (compiles Rust and bundles the installer)

Other build scripts:

| Script | Purpose |
| --- | --- |
| `npm run build` | Frontend only (Vite build) |
| `npm run build:mac` | macOS universal build (`scripts/build-macos-universal.sh`) |
| `npm run build:mac:arm64` | macOS Apple Silicon |
| `npm run build:mac:intel` | macOS Intel |
| `npm run fetch:ripgrep` | Download the ripgrep binary |
| `npm run fetch:lsp` | Download language server binaries |
| `npm run release` | Run `scripts/release.ps1` |

A release for every platform is built by GitHub Actions when a version tag is pushed (`git tag v0.2.2 && git push origin v0.2.2`); see [docs/releasing.md](docs/releasing.md#release-with-github-actions).

## 6. Optional AI services

AI is optional and is switched in the app under **Settings → AI access** (AI on this computer, cloud AI, or neither). Some AI features depend on Ollama and related services. Helper scripts in the repo root:

- `setup-ollama.ps1`, `setup-cloud-ollama.ps1`
- `start-all-services.ps1`, `start-background-services.ps1`
- `start-cloud-ollama-quick.ps1`

These are only needed for the AI features. The app itself runs without them.

## 7. Troubleshooting

| Problem | Fix |
| --- | --- |
| `ERR_UNKNOWN_FILE_EXTENSION ".ts"` | Node is older than 23.6. Upgrade Node (see section 1). |
| `tauri dev` fails immediately | Port 5173 is in use. Free it or stop the other Vite instance. |
| Rust build errors about `link.exe` or MSVC | Install Visual Studio Build Tools with the "Desktop development with C++" workload. |
| Blank window on Windows | Install the WebView2 runtime. |
| Stale or odd build state | Delete `node_modules` and re-run `npm install`, or run `cargo clean --manifest-path src-tauri/Cargo.toml`. |
