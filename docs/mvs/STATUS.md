# What is built: audit of every plan (4 December 2026)

Every task and acceptance check in `docs/mvs/` was compared with the code at commit `51f7e27`.

**How it was checked.** Reading and searching the code, plus what was seen working in the real app on 2 and 3 December
([spikes.md](spikes.md)). Run on 4 December: `npm run typecheck` (passes), `npm test` (697 tests pass),
`npm run studio:check` (passes), `npm run studio:typecheck` (3 errors, all in the web's
`lib/research/execution/browser.ts`). Not run on 4 December: the Rust tests (71 passed on 3 December; the build folder
has since been deleted), the app itself, any installer.

| Word used below | Meaning |
|---|---|
| **Done** | Built, and seen working in the real app or covered by tests |
| **Not checked** | The code is there; nobody has run it through |
| **Partly** | Some of it is built; the note says what is missing |
| **Not built** | No code for it |
| **Broken** | The code is there and cannot work |
| **Changed** | Done another way, by a later decision |

## Found by this audit: fix these first

All five were read from the code. None was reproduced in the running app. Plans:
native-port/13 (1 to 4; done 4 December, the plan since deleted: decisions D-15 and D-16) and
[native-port/14](../native-port/14-studio-ai-and-settings.md) (5).

1. **Opening someone else's project folder can run their code.** `.dlway/project.db` carries pipelines with their
   schedules and their "trusted" mark (a hash stored in the step's own settings). `platform/records/sync.ts` `load()`
   copies the rows as they are, `host/services.ts` starts the scheduler, and an overdue schedule runs once. A Python
   "Run Code" step passes the trust check because the folder supplies the matching hash. The Python used is the one the
   folder names (`.dlway/studio-desktop.json`, or a `.venv` inside it). No trust prompt exists on this path. It needs
   the person to open the folder and then any Studio module. Introduced with records in the folder (3 December).
2. **A release installer would be missing the Studio's runtime files.** `src/public/duckdb/`, `pdfjs/`,
   `runtime-assets/` and `deploy-runtime/vendor/` are not committed; they are copied from `../DLWAY`.
   `.github/workflows/release.yml` does not check out the web repository, and `scripts/studio-assets.mjs` only warns.
3. **CI does not run on pushes.** The branch is `master`; the workflows trigger on `main`, `windows`, `linux`, `macos`.
4. **AI keys are kept in plain text in the app's browser storage** (the IDE's LiteLLM and Azure keys in
   `store/inferenceSlice.ts`; the Studio's "remember key" in `lib/ai/credentials.ts`).
5. **The Studio's AI actions cannot be set up.** Nothing on the desktop writes the Studio's provider settings (the web's
   Settings view is not included), the IDE's AI settings are not passed to the Studio, and "set up a provider" opens the
   IDE settings, which have no such setting. So Research analysis, canvas suggestions and Dashboard Ask cannot answer.

## Summary

| Area | State |
|---|---|
| Studio inside the IDE, ten modules, native files, records, DuckDB | Done |
| Managed Python, Train on GPU | Done |
| IDE core (04): notebooks, debugging, data viewers, New Project, first run, updater, logs, help | **Not built** |
| Projects module (10), DLWAY Studio settings (21), AI tools for the agent (20), consolidation (30) | **Not built** |
| Web ⇄ Desktop project round trip | **Not built** (each keeps its records where the other cannot read them) |
| Module acceptance checks | Few have been run; see the tables in each module plan |
| Installers, Linux desktop, CI | Never built or run |

## 01 Groundwork

| Item | State | Note |
|---|---|---|
| G-1 commit the tree | Done | No `pre-mvs` tag |
| G-2 branch and layout | Partly | `.gitattributes` and RUN_GUIDE done; no `mvs` branch, all work is on `master` |
| G-3 CI | Not built | Triggers do not include `master`; no `baseline.md` |
| G-4 licence blockers | Partly | Third-party kortex gone; claurst kept (decided). In-tree code still named Kortex is compiled and registered (`kortex_gac/`, `kortex_kvcache/`, `commands/kortex.rs`, two CLI binaries, the `aim_*` agent tools). Owner steps left: the upstream author's confirmation, the purge on GitHub |
| G-5 experimental code | Done | Hermes, Claurst bridge, ANE, Ghost runtime, Antigravity hooks and voice remain; no `dlway.experimental` setting |
| G-6 developer setup | Partly | RUN_GUIDE covers both repositories; no single setup command (`--from-lock` does not exist) |
| G-7 baseline measurements | Not built | |
| G-8 decisions | Done | |

## 02 Studio host

| Item | State | Note |
|---|---|---|
| H-0 spikes | Partly | Done: S-1, S-3, S-5, S-6, S-8. S-4 no longer needed (D-8). Not tried: S-2 (range reads), S-7 (Linux desktop) |
| H-1 sync tool | Partly | Copy, `--check`, `--dry-run`, package and server-only reports. Missing: stale-override detection, refusing a dirty web tree (the current copy says `dirty: true`), list of `/api` routes reached, tests |
| H-2 vendor copy | Done | 2,159 files, web `2da7e7f7`. The web is 9 commits ahead; 25 vendored files differ |
| H-3 dependencies and assets | Done | See fault 2 |
| H-4 shims | Done | Only those the build needed |
| H-5 build configuration | Partly | Resolver and Studio tsconfig; `npm run typecheck` skips the Studio; the architecture check has no Studio rules |
| H-6 override contract tests | Not built | |
| H-7 theme | Changed | Same-origin frame (S-3), colours bridged in `host/theme.ts`; theme switching not checked |
| H-8 files and downloads | Partly | Polyfill, project storage in `.dlway/store`, downloads to `exports/`. Missing: the Rust download backstop, large-file linked sources |
| H-9 API router | Partly | Kaggle, database, AI, research. No Hugging Face routes. Copilot routes off by design |
| H-10 identity and features | Partly | One local user, analytics off. No `features.ts`, no "coming to Desktop" cards |
| H-11 upstream changes | Not built | `StudioApp.tsx` repeats the web shell's state |
| H-12 runtimes and CSP | Partly | TF.js, DuckDB, kernel worker, CSP. The JavaScript sandbox worker is the web's own file, not a "not available" stub; whether JavaScript steps run is not checked |
| H-13 host, tabs, side bar | Partly | Frame, an activity bar icon per module (D-12), page or tab mode. Missing: project tree, Explorer context menus, DLWAY commands other than opening modules and Python; generated code is written to the folder's top level without asking before it overwrites |
| H-14 project binding | Changed, partly | Any folder becomes a project when a module is opened; records in `.dlway/project.db` (D-14). `dlway.json` and `.dlway/project.json` are neither read nor written; read-only and multi-root folders not checked |
| H-15 size budget | Not built | Only module switching was measured |
| H-16 tests | Partly | Four desktop test files and `studio:smoke`. The web's vendored tests are not run; no router or override tests |

## 03 Native seams

| Item | State | Note |
|---|---|---|
| N-1 files | Done | |
| N-2 secrets | Partly | Kaggle and database secrets in the keychain. AI keys are not (fault 4); no Linux fallback when there is no keyring |
| N-3 egress | Done | |
| N-4 Kaggle | Partly | Key and search checked; download and import not checked |
| N-5 Hugging Face | Not built | No credential or model routes, so a token cannot be saved; public search calls the Hub directly (not checked) |
| N-6 databases | Changed, partly | PostgreSQL and Redshift (D-10), MySQL/MariaDB and SQLite files (D-24), checked against PostgreSQL 17, MySQL 8.4 and a SQLite file in the real window. Other engines and writes not in the desktop |
| N-7 AI relay | Broken | Relay built; nothing can configure it (fault 5) |
| N-8 research routes | Not checked | arXiv, OCR and task routes mounted |
| N-9 Python environments | Done | As [05](05-managed-python.md) |
| N-10 Studio Python | Changed | DLWAY's own kernel instead of Jupyter (D-8) |
| N-11 Train on GPU | Done | Through the Portable Projects panel; CUDA run on 3 December |
| N-12 Studio jobs in the IDE's Jobs panel | Not built | |
| N-13 workspace trust gates | Not built | See fault 1 |

## 04 IDE core

| Item | State | Note |
|---|---|---|
| C-1 environments and packages | Done | Package search box and environment export are missing |
| C-2 notebooks | Not built | No editor and no JupyterLab tab; `.ipynb` opens as JSON text |
| C-3 Python debugging | Not built | `commands/debug.rs` knows only Node and C/C++ adapters |
| C-4 run | Partly | "Python: Run Python File" in the command palette. No Run button or shortcut, no run selection, no debug or tasks template |
| C-5 data and binary viewers | Not built | The reader accepts text only (`read_to_string`), so Parquet, images and other binary files fail to open; CSV opens as plain text |
| C-6 Welcome and New Project | Not built | Welcome has Open Folder, Clone and recent folders |
| C-7 one first-run setup | Not built | The old Ollama and agent wizards remain |
| C-8 updater | Not built | Plugin listed, never started; placeholder address |
| C-9 Git without a bundled copy | Changed | Downloaded on first start when missing (3 December) |
| C-10 logs and reports | Not built | Logs go to the console only |
| C-11 offline help | Not built | |
| C-12 shortcuts and palette pass | Not checked | |
| C-13 pyright and formatting | Not built | pyright is not told the project's Python; no Python formatter |

## 05 Managed Python, 06 Linux, 07 proposal

| Item | State | Note |
|---|---|---|
| uv, venv, conda, existing interpreter, packages, PyTorch, GPU card | Done | Conda creation through micromamba not checked in the app |
| "Every Python command uses the project's environment" | Partly | Terminals, Studio and the runner do. The old ML Studio (`pytorch.rs`, `ml_studio.rs`) and pyright do not |
| Linux: Rust modules | Done | Tests passed in WSL on 3 December |
| Linux: window fix for NVIDIA drivers | Done | `main.rs` sets `WEBKIT_DISABLE_DMABUF_RENDERER` |
| Linux: app on a desktop, AppImage or `.deb`, release job, Windows-only code audit, QA | Not built | Never run on a Linux desktop |
| Five round-trip projects, signed installers | Not built | |
| Training benchmark | Script built (4 Dec) | `scripts/bench/train-engines.mjs`; iris MLP measured (`spikes.md`); the fixed workload needs the MNIST template |
| `dlway` CLI | Built (4 Dec) | `dlway train <project> --device cuda:0` trained the iris design on the RTX 3050 from PowerShell and recorded the run; `dlway` resolves in DLWAY's terminals |
| Proposal's "native DuckDB" | Done | D-11 (the table in plan 07 predates it) |

## Modules (10 to 22): what is not built

| Plan | Not built |
|---|---|
| 10 Projects | Everything (M-PR-1 to 4): there is no Projects module |
| 11 Data Hub | Explorer "Open in Data Hub"; large-file linked sources (one file opened in the page is limited to 512 MB); Hugging Face token; SQLite and MySQL; "coming to Desktop" cards; datasets tree |
| 12 PrepFlow | "Prepare with PrepFlow" in the Explorer; recipes in a tree; JavaScript steps marked off |
| 13 Model Builder | Code written to `models/<design>/`; "Debug in IDE" on a GPU run; runner output in Jobs; fixture tests (`iris-mlp`, `digits-cnn`) |
| 14 Experiments | "Reveal run folder" |
| 15 Pipelines | Rust timer for a minimised window; Jobs mirror; GPU training step |
| 16 Dashboard | "Open Dashboard" from the Explorer |
| 17 Deployment | "Run locally"; default folder `deploy/<name>/` (saves go to `exports/`) |
| 18 Fine-Tune | Nothing of its own; the Hugging Face token (03 N-5) is needed for gated models |
| 19 Research | The native data path question (M-RS-4) was never looked into |
| 20 AI | One provider setting (M-AI-1), the ten agent tools, the system prompt section |
| 21 Settings | Everything (M-ST-1 to 3) |
| 22 Code and Git | Git overrides for run capsules (M-CD-1); `workspace-store` override (M-CD-2) |
| 30 Consolidation | Everything (X-1 to X-5): the old model builder and PyTorch Studio are as before |
| 40 Quality and release | Vendored web tests, bundle check, QA records, demo run from an installer, budgets, `README.md`, `docs/desktop-differences.md`, updater files, Linux release |

Each acceptance table now has a result per check. Rows marked **Not checked** are the list of checks to run before a
module is called finished ([native-port/11](../native-port/11-verification.md) says how to run the real app).
