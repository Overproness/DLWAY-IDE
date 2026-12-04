# 05 — Managed Python and the library manager

> **Audit, 4 December 2026.** Built as §11 describes. Also still missing: the old ML Studio and pyright do not use the project's environment, and no trust prompt comes before code from a folder is run. All items: [STATUS.md](STATUS.md).

DLWAY manages Python the way IntelliJ IDEA manages JDKs: it **downloads the interpreter and tools into its own folder** and runs every Python command with that location **prepended to `PATH`** for that process only. The user never installs Python system-wide, never edits environment variables, and never needs administrator rights. On top of that sits a library manager (install, update, remove packages) with no terminal required.

This replaces the discovery-only design in [03 N-9](03-native-seams.md#n-9-python-environments-5-d) and the UI in [04 C-1](04-ide-core.md#c-1-python-environment-picker-and-package-manager-4-d). It is backlog epic **E9** and matches the proposal: "managed local Python/Conda environment", "Detects & switches conda · venv · pyenv", "pip & conda installs — no terminal", and the risk mitigation "DLWAY installs its own Python + PyTorch (CUDA runtime bundled) — only a GPU driver needed, no admin rights".

Estimate: **Rust bridge 3 d (Muntazar), UI 2 d (Wasif)** for the two-week MVS; the rest in §10 afterwards.

---

## 1. What the person sees

- **New project / first open of a folder**: one question, asked once per project:

  > **How should DLWAY manage Python for this project?**
  > ● **venv** — DLWAY downloads Python and creates `.venv` in the project *(recommended)*
  > ○ **conda** — a conda environment from conda-forge (uses your conda if you have one)
  > ○ **Use an existing interpreter** — pick one DLWAY found, or browse
  > ○ **Not now**
  >
  > Python version: [3.12 ▾] · Packages: [DLWAY base ▾] · PyTorch: [CUDA 12 (NVIDIA RTX 3050 found) ▾]

  Closing the dialog or pressing Enter means **venv** with the defaults (decision D-5).
- **Status bar**: `🐍 3.12.8 (.venv)` and, with an NVIDIA GPU, `GPU 23% · 1.2/4 GB`. Click → environment picker.
- **Python view** (DLWAY side bar section, also `DLWAY: Manage Python` as a tab), after the proposal deck's mock-up:
  - **Environments**: each with its kind (managed venv, conda, pyenv, system, other), Python version, path; "+ New environment"; select / remove.
  - **Packages**: installed packages with version and latest version; search; Install / Update / Uninstall; "Install from requirements.txt"; "Check for updates".
  - **GPU**: name, driver and CUDA version, utilisation, memory; whether the selected environment's PyTorch can use it.
- **Every Python thing uses the selected environment**: terminals opened in the project, Run Python File, the notebook tab, the Studio's Python (Jupyter kernel and the kernel-backed worker), Train on GPU, Fine-Tune, pipelines, the debugger, pyright.

## 2. The engine: uv (and micromamba for conda)

| Job | Tool | Why |
|---|---|---|
| Download Python builds | **uv** (`uv python install`) | Installs relocatable CPython builds from python-build-standalone ([uv docs](https://docs.astral.sh/uv/concepts/python-versions/)); `UV_PYTHON_INSTALL_DIR` puts them in DLWAY's folder |
| Create venvs | **uv** (`uv venv`) | Fast, no `pip` bootstrap needed |
| Install / list / remove packages in a venv | **uv** (`uv pip install/list/uninstall --python <env>`) | 10–100× faster than pip; JSON output; works from cache offline |
| Conda environments when the person has no conda | **micromamba** | Single binary, no base install, conda-forge packages |
| Conda environments when conda is installed | the person's `conda` | Respect what they have |
| Existing interpreters (system, pyenv, poetry, pipenv) | discovery only | Selected as-is; packages installed with `uv pip --python <that interpreter>` |

Licences: uv is MIT/Apache-2.0, micromamba BSD-3-Clause; both fit DLWAY's licence and go into `THIRD_PARTY_NOTICES.md`. Python builds are downloaded by the person's action from their official source, not shipped by DLWAY.

**Shipping**: uv is bundled with the installer as a Tauri sidecar (`bundle.externalBin`, one binary per target: `uv-x86_64-pc-windows-msvc.exe`, `uv-x86_64-unknown-linux-gnu`), so creating environments works even before any download. micromamba is downloaded on first use of the conda option (pinned version, checked sha256).

## 3. Where things live

| Path | What |
|---|---|
| `~/.dlway/tools/micromamba/<version>/` | micromamba, downloaded on demand |
| `~/.dlway/python/` | Python builds (`UV_PYTHON_INSTALL_DIR`) |
| `~/.dlway/cache/uv/` | package and Python download cache (`UV_CACHE_DIR`), shared by all projects |
| `~/.dlway/conda/` | micromamba root (`MAMBA_ROOT_PREFIX`) and package cache |
| `<project>/.venv/` | the project's venv (default) |
| `<project>/.dlway/envs/conda/` | the project's conda environment |
| `<project>/.dlway/studio-desktop.json` | `{ "python": { "manager": "venv", "path": ".venv", "version": "3.12" } }` |

`~` is the user's home (`%USERPROFILE%` on Windows). Nothing is written outside these folders and the project; nothing touches the registry or the system `PATH`.

## 4. How commands run ("prepended location")

One Rust function builds every Python process (`domain/pyenv/exec.rs`, `py_command(env, program, args)`):

- `PATH` = the environment's executables folder first (`<env>\Scripts;<env>` on Windows, `<env>/bin` on Linux; for conda also `<env>\Library\bin`), then the inherited `PATH`.
- `VIRTUAL_ENV` (venv) or `CONDA_PREFIX` (conda) set; `PYTHONUTF8=1` on Windows; `PIP_DISABLE_PIP_VERSION_CHECK=1`.
- `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR` set for uv calls.
- Arguments as a vector, never a shell string; hidden console window on Windows (the existing `hidden_command` helper).
- Terminals: the PTY spawn (`commands/terminal.rs`) receives the same environment variables for terminals opened in the project, so `python`, `pip` and installed console scripts just work in the terminal.

Everything that starts Python today (`pytorch.rs::resolve_python()`, `portable.rs::python_for`, ML Studio, the Jupyter launcher, the runner) goes through `py_command` with the project's environment.

## 5. Rust bridge (`src-tauri/src/domain/pyenv/`, commands in `application/commands/pyenv.rs`)

| Command | Does |
|---|---|
| `pyenv_status()` | uv path and version; micromamba present?; conda present?; GPU summary |
| `pyenv_python_available()` | `uv python list --output-format json`: installable and installed versions |
| `pyenv_python_install(version)` | `uv python install <version>` into `~/.dlway/python` (job with progress) |
| `pyenv_env_list(root)` | Discovered environments: project `.venv`/`venv`/`env`, project conda env, `~/.dlway` managed ones, `conda env list --json`, `py -0p` (Windows), `PATH` pythons, pyenv versions; de-duplicated by resolved executable, each probed once for version and key packages (cached by path + mtime) |
| `pyenv_env_create({ root, manager, pythonVersion, location, preset, torch })` | venv: `uv python install` if needed → `uv venv --python <v> <location>`; conda: `micromamba create -p <location> python=<v> -c conda-forge -y` (or `conda create -p …`); then the preset packages; then PyTorch (§7) |
| `pyenv_env_select(root, env)` | Writes `.dlway/studio-desktop.json`; restarts the project's Jupyter Server and pyright with it; new terminals pick it up |
| `pyenv_env_remove(env)` | Deletes a DLWAY-managed environment (never a system or user-made one) |
| `pyenv_packages(env)` | `uv pip list --format json --python <py>`; conda: `micromamba list --json` |
| `pyenv_outdated(env)` | `uv pip list --outdated --format json` |
| `pyenv_install(env, specs, { index_url? })` / `pyenv_uninstall(env, names)` | `uv pip install/uninstall --python <py>` (conda envs: `micromamba install` for conda-forge packages, uv for PyPI ones) |
| `pyenv_install_requirements(env, file)` | `uv pip install -r <file>` |
| `pyenv_package_info(name)` | PyPI JSON API (`https://pypi.org/pypi/<name>/json`) through `egress`: latest version, summary |
| `pyenv_gpu()` | `nvidia-smi --query-gpu=name,driver_version,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits` (and the CUDA version from `nvidia-smi`'s header); polled every 2 s only while something shows it |

Long operations are IDE jobs (03 N-12) with streamed output and Cancel. Errors are sentences ("Downloading Python 3.12 failed: no network. DLWAY needs the internet once to fetch Python.").

**Package presets** (`src-tauri/resources/python/`): `dlway-base.txt` = `numpy pandas pyarrow scikit-learn matplotlib jupyterlab ipykernel safetensors onnx onnxruntime duckdb debugpy`; `minimal.txt` = `ipykernel`. `jupyterlab` brings `jupyter_server`, which the Studio's kernel needs (03 N-10) and which also serves the MVS notebook tab.

## 6. UI (`src/components/studio-shell/python/`)

- `PythonStatusItem.tsx` (status bar), `EnvironmentPicker.tsx` (quick pick), `NewEnvironmentDialog.tsx` (the §1 dialog, also used by the New Project wizard), `PythonView.tsx` (environments, packages, GPU), `PackageSearch.tsx`.
- **Search**: PyPI has no search API, so the box does an exact-name lookup (`pyenv_package_info`) plus suggestions from a bundled list of the ~300 most-used data-science packages; conda environments also search conda-forge with `micromamba search --json`.
- All calls go through `src/infrastructure/pyenv/` (the only layer allowed to `invoke`, per `scripts/check-architecture.mjs`).

## 7. PyTorch and the GPU

- NVIDIA found (`nvidia-smi`): install `torch` (and `torchvision` when the template needs it) from `https://download.pytorch.org/whl/cu<NN>` chosen from the driver's supported CUDA version (driver ≥ 525 → `cu121`/`cu124` wheels). The wheels carry the CUDA runtime, so **no CUDA toolkit is installed**, only the driver must be present (as the proposal deck promises).
- No NVIDIA GPU: the CPU wheels. AMD on Linux: the ROCm wheels as an option after the MVS.
- After install, a one-line probe (`torch.cuda.is_available()`, device name) is shown in the GPU card; a mismatch (GPU present, torch cannot use it) shows "Reinstall PyTorch for CUDA" (the same check `portable_env_check` already makes: `install-cuda-torch`).
- **TensorFlow**: TensorFlow has no native Windows GPU support after 2.10, so Desktop GPU training is PyTorch; TensorFlow GPU is offered on Linux only. See [07-proposal-alignment.md](07-proposal-alignment.md).

## 8. Linux notes

python-build-standalone builds run on glibc 2.17+; uv's `x86_64-unknown-linux-gnu` binary is the sidecar. Downloaded tools get `chmod +x`. `PATH` separator `:` and `bin/` layout are handled in `exec.rs`. The system Python of the distribution is listed but never modified.

## 9. Tests

- `exec.rs`: the built environment for venv and conda on Windows and Linux layouts (unit tests with temp folders).
- Parsing of `uv python list`, `uv pip list --format json`, `conda env list --json`, `micromamba list --json`, `py -0p` and `nvidia-smi` samples.
- Integration (CI on Windows and Ubuntu): create a venv with Python 3.12 from a clean `~/.dlway`, install `numpy`, run `python -c "import numpy"` through `py_command`; select it and see the terminal environment.
- Manual: a machine with no Python at all (the clean VM in [40](40-quality-and-release.md) §2).

## 10. After the MVS

- **Offline kit**: import a zip with uv, a Python build and a wheelhouse (the web already defines a wheelhouse for portable projects, `DLWAY/lib/portable/wheelhouse.ts`), then `uv pip install --no-index --find-links` — for air-gapped sites.
- Global named environments shared by several projects; environment export/import (`requirements.txt`, `environment.yml`, `uv.lock`).
- pyenv-managed versions as a source for venvs; poetry/pipenv projects recognised by their lock files.
- Managed Git on Windows (download portable Git on request), if decision D-4 is revisited.

---

## 11. As built (2 December 2026)

What differs from the plan above, and what exists:

- **Files**: `src-tauri/src/domain/pyenv/{exec,parse,uv,discover,config,gpu,ops,kernel}.rs` (+ `kernel.py`), commands in `application/commands/pyenv.rs` (`pyenv_*`, `kernel_*`); TypeScript in `src/infrastructure/pyenv/api.ts`, `src/application/python/`, `src/components/dlway/python/`.
- **uv is downloaded on first use**, not shipped as a sidecar: a pinned version and SHA-256 per platform (`uv.rs`), into `~/.dlway/tools/uv/<version>/`. A `uv` already on `PATH` is used when there is no managed copy. Nothing needs to be in `externalBin`, so the installers do not grow by 30 MB and there is no per-platform binary to commit. Python itself comes from uv (python-build-standalone) into `~/.dlway/python/`.
- **venvs are created with `--seed`**, so `pip` works in the terminal, and with `--managed-python`, so the project never silently uses a Python found on the machine.
- **DLWAY marks what it creates** with `.dlway-managed` inside the environment; only such environments can be deleted from the Python view. Environments the person made (a `.venv` they already had, a conda env) are listed and usable, never deleted.
- **`DLWAY_HOME`** (environment variable) replaces `~/.dlway` for the managed folders; tests and a second instance use it.
- **PyTorch**: `auto` asks `nvidia-smi` for the driver's CUDA version and takes the newest PyTorch wheel index it can run (`cu130` … `cu118`, probed with a request before use), else the CPU index. No CUDA toolkit is installed.
- **Long jobs** report on the `pyenv-job` event (`{ jobId, stream, text }`) and stop on `pyenv_cancel`; with no output for 15 s they say "Still working…" because uv prints no progress when it is not in a terminal.
- **Tests**: unit tests for the environment builder, parsers, discovery, project config, archive extraction, requirement validation, the kernel (run, data in and out, top-level `await`, syntax check, missing imports, interrupt, stop), process streaming and cancel; two `--ignored` tests download the real uv and create a real venv.
- **Not yet**: environment export/import, an offline kit, the package search box (an exact-name lookup exists as `pyenv_package_info`, not wired into the view), conda package search, per-project GPU utilisation in the status bar, AMD ROCm wheels.
