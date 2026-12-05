# 40 — Quality, demo and release (P5)

> **Audit, 4 December 2026.** Q-5 done apart from the owner's steps; Q-6 and Q-7 partly; Q-1 to Q-4 and Q-8 not done. No installer has been built and the demo script has never been run from one. The release workflow would build an installer without the Studio's runtime files. All items: [STATUS.md](STATUS.md).

How the MVS is tested, shown and shipped. Estimate: **10 d** plus the bug-fix buffer of the last sprint (S10).

## 1. Test layers

| Layer | What | Where | Runs |
|---|---|---|---|
| IDE unit tests | Existing vitest suites (65 files on 2026-12-01) and the architecture check | `src/**/__tests__`, `scripts/check-architecture.mjs` | CI on every PR (`npm test`) |
| Rust unit tests | Existing (~780 `#[test]`) plus new `fsx`, `egress`, secrets, `pyenv`, databases (SQLite), Jupyter launcher (with a fake server) | `src-tauri/src/**` | CI (`npm run test:rust`) |
| Vendored web tests | The web's tests for the libraries the desktop vendors (data hub, portable format, preprocessing, experiments, builder, Kaggle; deploy left out for now), run in place from `../DLWAY/__tests__` against the vendored code and overrides, minus `scripts/studio-test-known-failures.json` (each with a reason) | `scripts/studio-test.mjs`, `scripts/studio-test.config.mjs` | Locally (`npm run studio:test`): 2,652 pass, 42 known failures on 4 Dec. Not in CI yet |
| Desktop Studio tests | Override contracts (type-level), the File System Access polyfill on a temp folder, the API router, the kernel-backed worker against a stub kernel, host smoke render of every view | `src/studio/desktop/__tests__` | CI (`npm run studio:test`, `studio:typecheck`) |
| Vendor integrity | Vendored files equal `VENDOR.json` | `npm run studio:check` | CI |
| Bundle discipline | No Studio code in the IDE's start-up chunk | `scripts/check-studio-chunks.mjs` (02 H-15) | CI after `npm run build` |
| Manual QA | The matrix in §2 with the scripts in §3–4 | `docs/mvs/qa/` | End of S9 and S10 |

Optional, if time allows: drive the built app with `tauri-driver` (WebDriver) for the demo script in §4, so it becomes a regression test.

## 2. QA matrix

**Machines**

| Machine | Why |
|---|---|
| Reference laptop: Windows 11, NVIDIA RTX 3050, Python 3.11, Git, Ollama | The demo machine; the one the portable runner was proven on |
| Laptop without an NVIDIA GPU (Intel graphics) | CPU-only paths, WebGL fallback |
| Clean Windows 11 VM: no Python, no Git, no Ollama | First-run guidance, managed Python download, installer, nothing assumed |
| Ubuntu 24.04 (VM without GPU; a Linux install with an NVIDIA GPU if available) | Linux AppImage/deb, WebKitGTK behaviour, managed Python on Linux ([06](06-linux.md)) |

**Services** (Docker on the reference laptop): PostgreSQL 16, MySQL 8; Ollama with a 7B+ instruct model and a vision-capable model; one cloud AI key.

**Conditions**: network on; **network off** (everything local must work: Data Hub files, PrepFlow, Model Builder, Dashboard, Deployment save, notebooks, Python); untrusted folder; a folder with a space and non-ASCII characters in its path; a project on a second drive; Light+ and Dark+ themes; 125% and 150% display scaling.

**Scenarios**: every module acceptance table ([modules/](modules/)), the IDE core table ([04](04-ide-core.md)), and the P1/P2 exit tables ([02](02-studio-host.md), [03](03-native-seams.md)). Results go into `docs/mvs/qa/<date>.md` with pass/fail and issue links.

## 3. Web ⇄ Desktop round trip (Q-2)

The promise both products make is one project format. Test it both ways:

1. **Web → Desktop**: in the Web Studio, create a folder-backed project; import Iris; PrepFlow it; design an MLP; train once in the browser; build a dashboard; "Scale to GPU" (export). Open the folder in the DLWAY desktop app: every asset is there, the browser run is listed, "Train on GPU" trains it, the dashboard opens.
2. **Desktop → Web**: in the IDE, create a project from the Tabular template, train on GPU, deploy a single HTML, save a dashboard. Open the folder in the Web Studio (Chrome's folder picker): the project, the GPU run ("Check for new runs"), the dashboard and the deployment are there.
3. **Conflict**: edit `dlway/designs/<slug>/graph.json` by hand, then export from the web: the Keep / Replace / Keep both prompt appears (the format's `files` hashes).

## 4. The end-to-end demo script (Q-3)

About 15 minutes, on the reference laptop, from the installed app. This is also MVS condition 1.

1. **Start**: first run (theme, Ollama detected, Python found, Git found). New DLWAY Project → *Tabular classification* → create `.venv` with base packages and CUDA PyTorch (pre-installed before the demo to save time).
2. **Data Hub**: import `titanic.csv` from disk (drag from Explorer); profile it; import a dataset from Kaggle; attach a Hugging Face dataset live and query it with SQL.
3. **PrepFlow**: fill missing ages, one-hot encode, scale, split; save as version 2; export the flow as Python and run it in the terminal.
4. **Model Builder**: start from a template; fix a red connection with its one-click fix; train in the app; then **Train on GPU** and watch the CUDA run's curves; evaluate; look at the Errors tab.
5. **Experiments**: compare the in-app and GPU runs; overlay curves.
6. **Dashboard**: a page with survival rate by class and sex, a KPI and a slicer; cross-filter.
7. **Deployment**: save the model as a single HTML page and open it in the browser; export ONNX and start the FastAPI app; call `/predict`.
8. **Pipelines**: "read → recipe → train → evaluate → gate" scheduled every 5 minutes; show a scheduled run.
9. **IDE**: open the generated `train.py`, set a breakpoint, debug a step; open a notebook, load the dataset with pandas, plot; commit everything with Source Control.
10. **AI**: ask the agent "profile the training data and add dropout to the model"; approve the edit; see it in the Model Builder.
11. **Research** (if time): drop in a paper PDF, analyze, generate, smoke run.

Rehearse twice before any presentation; keep a recorded video as a fallback.

## 5. Performance budgets (Q-4)

| Measure | Budget | Baseline (G-7) | MVS |
|---|---|---|---|
| IDE cold start to interactive | ≤ baseline + 10% | | 2.7–3.0 s (release build, 4 Dec, 3 runs: process start to the workbench) |
| First Studio tab interactive (warm / cold) | ≤ 2.5 s / 5 s | — | Data Hub 0.27 s warm (3 Dec, `tauri dev`); 0.54–0.83 s as the first module after start (release, 4 Dec) ✓ |
| Idle memory, Data Hub open with Iris | ≤ baseline + 350 MB | | 0.84–0.92 GB, one run 1.48 GB (working set of the app and all its WebView processes, 5 s after the Data Hub opened) |
| Data Hub: import 1M-row CSV | ≤ 15 s | — | 1.1–4.1 s (35.7 MB, 6 columns, to "ready"; memory after it 0.93–1.0 GB) ✓ |
| 2 GB Parquet `count(*)` (if S-2 passed) | ≤ 5 s, memory ≤ +500 MB | — | Not measured |
| Installer size | report the delta; target ≤ baseline + 150 MB | | 83.2 MB (NSIS, 4 Dec) |

Measured with `node scripts/bench/startup.mjs <dlway.exe> <empty DLWAY_HOME> <csv>` on the RTX 3050 laptop (a test instance; it closes the app after each run). The baseline column needs G-7 (the same script runs against a pre-MVS build for the first and third rows).

## 6. Release (Q-5 … Q-8)

- [ ] **Q-5 Licence gate**. Done on 2026-12-03: kortex replaced and removed from the tree and the history; claurst kept as an optional engine, shipped with its GPL text and source (`scripts/package-claurst-source.mjs`); Git downloaded on first start instead of shipped; licence texts put into the installer; `ee/` added; `LICENSE-CLIENT-MIT.txt` and `claude-map/` deleted. Left, for the owner:
  - [ ] Before the repository is made public: GitHub can still serve the old commits (with kortex) by their IDs. Delete the GitHub repository and create it again from a clone, or ask GitHub Support to purge them. Never push `DLWAY-IDE-before-history-rewrite-2026-12-03.bundle`.
  - [ ] Ask the author of [H4D3ZS/vscodium-rust](https://github.com/H4D3ZS/vscodium-rust) to confirm that its MIT licence covers our copy from July 2026 (their licence file was added in September).
  - [ ] Publish each installer release with its `claurst-complete-source-<version>.tar.gz` (the release workflow attaches it), where the people who get the installer can reach it.
- [ ] **Q-6 Notices**: run `node scripts/third-party-notices.mjs` with the new npm packages (the Studio's dependencies), the Rust crates added (`keyring`, `sqlx` mysql feature) and the vendored assets (DuckDB-WASM, pdf.js, TF.js, ONNX Runtime Web); check the web's `THIRD_PARTY_NOTICES.md` for anything vendored that the IDE's script misses. The vendored Studio code itself is DLWAY's own (DLWAY Community License, same as the IDE).
- [ ] **Q-7 Release pipeline**: `release.yml` builds the Windows NSIS installer (current-user install, as configured), runs `studio:check` first, verifies the bundle contains no `claurst`, no kortex artefacts and (per decision) no PortableGit, publishes the installer, signed update bundles and `latest.json` for the updater (C-8) to GitHub Releases. Code signing of the installer is post-MVS (SmartScreen will warn; say so in the release notes).
- [ ] **Q-8 Docs**: `README.md` of this repository rewritten around the MVS (what it is, install, first project); `RUN_GUIDE.md` (both repos, `studio:sync`); `docs/desktop-differences.md` (features off or different on the desktop, generated from `features.ts` where possible); release notes; update the web README's "Desktop IDE" row (the desktop app is now called DLWAY) and `DLWAY/docs/backlog.md` statuses (E2, E3, E5, E6, E9 stories).
- [ ] **Smoke from the installer** on the clean VM: install, first run, Tabular template, train in app, uninstall leaves no running processes.

## 7. Definition of done (repeated from the master plan)

1. The demo script (§4) runs from the installer on the reference laptop and, minus the GPU steps, on the no-GPU laptop.
2. Every module's "must work" list passes.
3. The licence blockers are closed.
4. `typecheck`, `test`, `test:rust`, `studio:typecheck`, `studio:test`, `studio:check` green in CI.
