# DLWAY desktop app: MVS plan

The plan to turn the DLWAY desktop app into a minimum viable product: a proper Python/ML IDE that also contains every module of the DLWAY web Studio, at least at a basic level. Written 2026-12-01.

**The approach in one paragraph.** The web Studio's modules cannot be copied one at a time: their import graphs share a few hubs, so any one module pulls in most of the Studio (the Data Hub alone reaches 1,324 files; all ten module views together, 2,049). So the IDE **vendors the whole Studio, unchanged and read-only**, under `src/studio/vendor/`, kept in step with the web repo by a sync tool, and replaces only its web-only **seams** with desktop versions: real files instead of browser storage, a local router instead of the Next.js server routes, one local user instead of accounts, native Python through a local Jupyter Server instead of Pyodide, native GPU training through the existing portable runner, and the IDE's theme. Each module then opens as an IDE editor tab beside code and notebooks. Alongside, the IDE gains what a Python/ML IDE lacks today: environments, notebooks, Python debugging, a Run button, data viewers, and a real first-run and New Project flow.

> **Fixed date: Tuesday 15 December 2026, Windows and Linux.** Start with [00-two-week-mvs.md](00-two-week-mvs.md): what must work on the day, the day-by-day split between the two of you, and what to cut if it slips. Decisions taken so far are in [decisions.md](decisions.md).

> **What is actually built (audit of 4 December 2026): [STATUS.md](STATUS.md).** Read it before any plan: several things below were never built, and it lists five faults to fix first.

## Read in this order

| File | What it holds |
|---|---|
| [00-two-week-mvs.md](00-two-week-mvs.md) | **The plan until 15 Dec 2026**: definition of done, module scope, shortcuts, day-by-day schedule, demo script, cut list |
| [decisions.md](decisions.md) | Decisions D-1 … D-7 (approach, retired modules, deletions, Git, managed Python, platforms, date) |
| [00-master-plan.md](00-master-plan.md) | Goal and definition of done, where both repos stand, the central decision with the data behind it, target architecture, module matrix, phases, effort, timeline, risks, decisions needed |
| [01-groundwork.md](01-groundwork.md) | P0: commit the working tree, CI that runs, licence blockers, hide experimental surfaces, baseline numbers |
| [02-studio-host.md](02-studio-host.md) | P1: spikes, the sync tool, build config, shims, theme bridge, File System Access polyfill, API router, identity stubs, runtimes and CSP, StudioHost and Studio tabs, project binding |
| [03-native-seams.md](03-native-seams.md) | P2: Rust and TS behind the seams: files, secrets, egress, Kaggle, Hugging Face, databases, AI relay, research, Python environments, Jupyter and the kernel-backed worker, GPU runner hand-off, jobs, trust |
| [04-ide-core.md](04-ide-core.md) | P4: environment picker and packages, notebooks, Python debugging, Run, data viewers, Welcome and New Project, first run, updater, logs, help |
| [05-managed-python.md](05-managed-python.md) | Managed Python like IntelliJ's JDKs: uv/micromamba, venv/conda/existing choice, `PATH`-prepended execution, library manager, CUDA PyTorch, GPU card |
| [06-linux.md](06-linux.md) | Linux target: CI build, AppImage/deb, WebKitGTK differences, Windows-only code audit |
| [07-proposal-alignment.md](07-proposal-alignment.md) | The FYP proposal's promises and success criteria against the plan; where documents and product disagree |
| [modules/](modules/) | P3: one plan per Studio module with its MVS scope, tasks and acceptance table |
| [30-consolidation.md](30-consolidation.md) | What happens to the IDE's own overlapping ML modules and the catalog |
| [40-quality-and-release.md](40-quality-and-release.md) | Test layers, QA matrix, web ⇄ desktop round trip, the demo script, performance budgets, release checklist |
| [../native-port/](../native-port/README.md) | After the MVS: plans to move every module's work out of the page into Rust, and training to PyTorch (written 3 Dec 2026) |
| [scripts/closure.mjs](scripts/closure.mjs) | The import-graph tool behind the numbers in the master plan |

### Module plans

| # | Module | Approach | Estimate |
|---|---|---|---:|
| [10](modules/10-projects.md) | Projects | New desktop surface over the vendored project store | 3 d |
| [11](modules/11-datahub.md) | Data Hub and Connections | Vendored | 7 d |
| [12](modules/12-prepflow.md) | PrepFlow | Vendored | 3 d |
| [13](modules/13-model-builder.md) | Model Builder, Train, Evaluate, Runs | Vendored; Train on GPU through the portable runner | 6 d |
| [14](modules/14-experiments.md) | Experiments | Vendored | 2 d |
| [15](modules/15-pipelines.md) | Pipelines | Vendored; scheduler in the host | 5 d |
| [16](modules/16-dashboard.md) | Dashboard | Vendored; local D3 for chart frames | 4 d |
| [17](modules/17-deployment.md) | Deployment | Vendored; native Save as, Run locally | 4 d |
| [18](modules/18-finetune.md) | Fine-Tune | Vendored; LoRA runs on the local kernel | 3 d |
| [19](modules/19-research.md) | Research | Vendored; AI through the IDE's provider | 4 d |
| [20](modules/20-ai.md) | AI | IDE agent is the one chat; web capabilities become its tools | 3 d |
| [21](modules/21-settings.md) | Settings | IDE settings gain a DLWAY Studio group | 2.5 d |
| [22](modules/22-code-search-git.md) | Code, Search, Git | IDE's own; overrides for the bits the Studio reaches | 2 d |

## Task IDs

`D-` decisions · `G-` groundwork · `H-` Studio host · `S-` spikes (inside H-0) · `N-` native seams · `C-` IDE core · `M-<module>-` module work (`M-DH-` Data Hub, `M-PF-` PrepFlow, `M-MB-` Model Builder, `M-EX-` Experiments, `M-PL-` Pipelines, `M-DB-` Dashboard, `M-DP-` Deployment, `M-FT-` Fine-Tune, `M-RS-` Research, `M-AI-` AI, `M-ST-` Settings, `M-CD-` code/git, `M-PR-` Projects) · `X-` consolidation · `Q-` quality and release.

## Keeping it current

- Tick checkboxes and fill the "Result" column of acceptance tables with the date when something passes.
- Record spike outcomes in `spikes.md`, decisions in [decisions.md](decisions.md), every vendor sync in `sync-log.md`, baseline and final measurements in `baseline.md`, QA runs in `qa/<date>.md` (these files are created by the tasks that need them).
- When a spike says "no", update the plan that depends on it in the same pull request.
