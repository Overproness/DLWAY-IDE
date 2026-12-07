<div align="center">

<a href="https://dlway.org">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/logo-on-dark.svg">
    <img src=".github/readme/logo-on-light.svg" alt="DLWAY" width="300">
  </picture>
</a>

<h3>Deep Learning, Your Way.</h3>

A desktop IDE for machine learning. Prepare data, design models, train them on your own GPU<br>
and ship them, with an AI agent beside you and everything on your own computer.

<br>

[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-9A6CFF?style=flat-square&labelColor=16131F)](#download)
[![Tauri](https://img.shields.io/badge/Tauri-2-9A6CFF?style=flat-square&logo=tauri&logoColor=white&labelColor=16131F)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-core-9A6CFF?style=flat-square&logo=rust&logoColor=white&labelColor=16131F)](src-tauri)
[![React](https://img.shields.io/badge/React-19-9A6CFF?style=flat-square&logo=react&logoColor=white&labelColor=16131F)](src)
[![PyTorch](https://img.shields.io/badge/PyTorch-CUDA-9A6CFF?style=flat-square&logo=pytorch&logoColor=white&labelColor=16131F)](#features)
[![License](https://img.shields.io/badge/license-DLWAY%20Community-DE6EFE?style=flat-square&labelColor=16131F)](LICENSE.md)

**[Download](https://github.com/Overproness/DLWAY-IDE/releases)** &nbsp;·&nbsp;
[Features](#features) &nbsp;·&nbsp;
[Quick start](#quick-start) &nbsp;·&nbsp;
[Build from source](#build-from-source) &nbsp;·&nbsp;
[dlway.org](https://dlway.org)

</div>

<br>

<picture>
  <source media="(prefers-color-scheme: light)" srcset=".github/readme/welcome-light.png">
  <img src=".github/readme/welcome-dark.png" alt="The DLWAY window: the welcome page with Start actions, the activity bar with the Studio modules, and the AI agent panel on the right">
</picture>

<br>

> [!NOTE]
> DLWAY is in early development (version 0.1) and still has rough edges. If something breaks or is missing, write to
> **support@dlway.org** or use the [feedback page](https://dlway.org/feedback). Every report is read.

## What is DLWAY?

DLWAY puts the **DLWAY Studio** from [dlway.org](https://dlway.org) (Data Hub, PrepFlow, Model Builder, Dashboard,
Pipelines, Deployment and more) inside a full code editor, and runs all of it natively on your machine.

The Web Studio does what a browser tab can do. The desktop app goes further: real Python environments, PyTorch on your
NVIDIA GPU, DuckDB compiled into the app, and files read straight from disk. One window covers the whole path, from
raw data to a trained model to an app that serves it, without exporting and re-uploading between tools.

## Features

<table>
<tr>
<td width="50%" valign="top">

#### A project is a folder

Datasets, model designs, runs, dashboards and pipelines live in `.dlway/` inside the project, so copying or moving the
folder takes the whole project with it. A folder DLWAY did not make opens in restricted mode: its Python, scripts and
schedules do not run until you choose **Trust Folder**.

</td>
<td width="50%" valign="top">

#### Train on your own GPU

Model Builder trains with **PyTorch on an NVIDIA GPU** (CUDA) when there is one, or with TensorFlow.js in the window.
DLWAY checks that a design fits in GPU memory first, streams the epochs live, and keeps every run with its curves,
dataset version and weights.

</td>
</tr>
<tr>
<td width="50%" valign="top">

#### Python, managed per project

DLWAY finds the Python environments you already have, or makes one in the project with the packages it needs. It
downloads Python itself: nothing to install, no `PATH` changes. It **never installs into an environment you made
yourself** without asking.

</td>
<td width="50%" valign="top">

#### Large data stays on disk

Tables are queried by **native DuckDB**: 2.6 to 5 times faster than the browser's WebAssembly build for group by, sort,
join and Parquet writes on a million rows. Parquet, Arrow and large CSV files open as tables in the editor, and
spreadsheets, SQLite and NumPy files are imported whole.

</td>
</tr>
<tr>
<td width="50%" valign="top">

#### An AI agent that knows the Studio

The agent reads your project, edits files, runs commands and uses the Studio's tools, with checkpoints to undo and MCP
servers to extend it. Use a **local model through Ollama**, or OpenAI, Anthropic or Gemini with your own key. Keys stay
in the system keychain. AI is optional: everything else works without it.

</td>
<td width="50%" valign="top">

#### A real code editor

Monaco with **VS Code keybindings** (or a Cursor preset), bundled language servers (Pyright, rust-analyzer, Bash, Lua),
Run and Debug for Python, notebooks, Git and integrated terminals. Extensions come from **Open VSX**, checked before
install: verified publisher, SHA-256 and Ed25519 signatures, and Microsoft's removed-packages list.

</td>
</tr>
</table>

### The Studio, built in

Every Studio module opens as a full page from the activity bar (or as an editor tab, if you prefer:
**Settings → Appearance → Layout**).

| Module | What it does |
| --- | --- |
| **Data Hub** | Import, preview and profile datasets: CSV, Parquet, Arrow, spreadsheets, SQLite, NumPy, images, PDFs and more |
| **Connections** | Query PostgreSQL, MySQL, MariaDB, Redshift and SQLite databases |
| **PrepFlow** | Clean and prepare data on a visual graph of steps, run as SQL in DuckDB wherever it can be |
| **Model Builder** | Design networks on a canvas with live shape checks; train with PyTorch or TensorFlow.js, classical algorithms natively in Rust |
| **Experiments** | Compare runs side by side |
| **Pipelines** | Repeatable jobs that run on a schedule or when a file lands in a watched folder |
| **Dashboard** | Drag-and-drop charts and dashboards |
| **Deployment** | Turn a trained model into a web page, a Streamlit or Gradio app, or a REST API, checked before it ships |
| **Fine-Tune** | Fine-tune a saved model or a Hugging Face checkpoint |
| **Research** | Go from a paper to a runnable project and a real training run |

### Desktop app or Web Studio?

Both share one interface and one way of working. Pick the one that fits the job:

| | Web Studio | DLWAY desktop app |
| --- | --- | --- |
| **Setup** | Nothing to install: open [dlway.org](https://dlway.org) | Per-user installer, no admin rights; updates itself |
| **Python** | Pyodide (WebAssembly) in the page | The project's own environment, on your computer |
| **Training** | TensorFlow.js on WebGL / WebGPU | PyTorch on your NVIDIA GPU, or TensorFlow.js |
| **Data engine** | DuckDB-WASM, bounded by page memory | Native DuckDB, files read from disk |
| **Editor** | Monaco workspace with a terminal and Git | Full IDE: language servers, debugger, notebooks, extensions |
| **Accounts and sharing** | Yes | Not yet: works offline, one local user |

Everything that differs, module by module: [docs/desktop-differences.md](docs/desktop-differences.md) (also in the app,
under **Help → DLWAY Help**).

## Download

Get the latest installer from the **[Releases](https://github.com/Overproness/DLWAY-IDE/releases)** page.

| Platform | File | Notes |
| --- | --- | --- |
| **Windows 10 and 11** (x64) | `DLWAY_<version>_x64-setup.exe` | Installs for your user only, no administrator rights needed. DLWAY updates itself from the Releases page. |
| **Linux** (x64) | `.AppImage` or `.deb` | Ubuntu 22.04 or newer, or any distribution with WebKitGTK 4.1. |
| **macOS** | | Not released yet. |

> [!IMPORTANT]
> The Windows installer is not code-signed yet, so SmartScreen warns about it. Choose **More info → Run anyway**.
> Updates are signed and checked by the app before they install.

**What you need:** no graphics card is required. For GPU training you need an NVIDIA driver; DLWAY can install PyTorch
with CUDA into a project's environment for you (about 2.5 GB). AI features need either [Ollama](https://ollama.com) on
your computer or an API key, and are optional.

## Quick start

1. **Start DLWAY.** The first-run setup asks for a theme, an AI model (or none), and checks Python and Git. Every step
   can be skipped and run again later from **Help → Run First-Time Setup…**.
2. **Open a project.** Choose **File → New Project…** and pick a template (*Iris* is a small, complete example), or
   **File → Open Folder…** for a folder you already have.
3. **Add data.** Open the **Data Hub** from the activity bar and add a CSV or Parquet file, or right-click a data file
   in the Explorer and choose **Open in Data Hub**.
4. **Train.** Design a model in **Model Builder** and press **Train**. With PyTorch available it trains on this
   computer, on the GPU when there is one; the epochs show live and the run is kept in the project.

## The `dlway` command

DLWAY's terminals have a `dlway` command for working with a project without opening the Studio:

```bash
dlway train ./my-project --device cuda:0          # train the project's design on the first GPU
dlway train ./my-project --design my-model --device cpu
dlway train ./my-project --resume <run id>        # pick up a stopped run
dlway runs ./my-project                           # list the project's runs, newest first

dlway pipelines ./my-project                      # which pipelines can run without the app, and why not
dlway run-pipeline ./my-project "Weekly export"   # run a published pipeline from the terminal
```

`train` uses the project's Python, writes the run into `dlway/runs/` exactly as the app does, and prints each epoch as
it finishes. Ctrl+C stops after the current batch and keeps the weights. Outside DLWAY's terminals the command is
`dlway-cli`, in the `binaries/cli` folder of the installation.

## How it is built

DLWAY is a [Tauri 2](https://tauri.app) app. The window draws the interface; the Rust core and the project's Python do
the heavy work, so whole datasets and training never run inside the page.

```mermaid
flowchart LR
    UI["<b>Window</b><br/>React · Monaco · xterm.js<br/>workbench and Studio modules"]
    CORE["<b>Rust core</b><br/>DuckDB · ONNX Runtime<br/>pipelines · files · LSP · keychain"]
    PY["<b>Project Python</b><br/>PyTorch · CUDA"]
    PRJ[("<b>Project folder</b><br/>.dlway/")]

    UI <-- IPC --> CORE
    CORE --> PY
    CORE --> PRJ
```

The Studio's modules are copied from the web repository by `npm run studio:sync` and run in a same-origin frame, with
browser services (files, storage, network, Python) replaced by native ones. The two apps stay one product without two
copies of the same code to maintain.

| Layer | Technology |
| --- | --- |
| Shell | Tauri 2: WebView2 on Windows, WebKitGTK on Linux |
| Interface | React 19, TypeScript, Vite, Tailwind CSS, Monaco, xterm.js, Zustand |
| Core | Rust, DuckDB, ONNX Runtime, portable-pty |
| Machine learning | PyTorch in the project's environment, TensorFlow.js, classical algorithms in Rust |

## Build from source

**Prerequisites:** Node.js 23.6 or newer (24 LTS recommended), stable Rust from [rustup](https://rustup.rs), and on
Windows the MSVC Build Tools (C++ workload) and the WebView2 runtime.

The Studio's code comes from the [web repository](https://github.com/Overproness/DLWAY), which must sit next to this
one as `../DLWAY` (or set `DLWAY_WEB_DIR`), with `npm install` run in it once.

```bash
git clone https://github.com/Overproness/DLWAY.git
git clone https://github.com/Overproness/DLWAY-IDE.git
(cd DLWAY && npm install)

cd DLWAY-IDE
npm install
npm run tauri dev          # the desktop app, with reload on save
```

The first Rust build compiles DuckDB and takes several minutes; later builds are incremental.

| Command | What it does |
| --- | --- |
| `npm test` | Architecture check and unit tests (Vitest) |
| `npm run typecheck` | TypeScript type-check |
| `npm run test:rust` | Rust unit tests |
| `npm run studio:sync` | Copy the Web Studio's code into `src/studio/vendor/` |
| `npm run build:tauri` | Production build and installer |

Prerequisites in detail, every script and troubleshooting: **[RUN_GUIDE.md](RUN_GUIDE.md)**. How the code is
organised: **[PROJECT_GUIDE.md](PROJECT_GUIDE.md)**.

<details>
<summary><b>Repository layout</b></summary>

```
src/                 React workbench: editor, terminals, agent, settings
src/studio/          The Studio inside the app (vendor/ is synced from the web repo: never edit it)
src-tauri/           Rust core: DuckDB engine, Python environments, pipelines, inference, the dlway command
catalog/             Optional add-on modules
scripts/             Build, release, sync and test scripts
docs/                User documentation and engineering plans
claurst/             Optional agent engine (GPL-3.0, built as a separate program)
```

</details>

## Contributing

Contributions are welcome. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** first: it covers setup, the rules every change
must keep, and the [Contributor License Agreement](CLA.md). For bigger changes, open an issue first so we can agree on
the approach. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

**Security:** please do not open a public issue. Write to support@dlway.org with "Security" at the start of the
subject; see [SECURITY.md](SECURITY.md).

## License

DLWAY's own code is **source-available** under the [DLWAY Community License 1.0](LICENSE.md): free for non-commercial
use, including personal projects, study, teaching, research and non-profit organisations. Commercial use needs a
separate licence: write to info@dlway.org.

Code from other projects keeps its own licence. DLWAY started from
[vscodium-rust](https://github.com/H4D3ZS/vscodium-rust) (MIT), and builds on Tauri, Monaco, DuckDB, PyTorch, ONNX
Runtime and many more; see [LICENSE.md](LICENSE.md) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<br>

<div align="center">
<sub><a href="https://dlway.org">dlway.org</a> &nbsp;·&nbsp; © 2026 DLWAY</sub>
</div>
