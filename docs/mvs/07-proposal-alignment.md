# 07 — What the FYP proposal promises, and where the plan stands

> **Audit, 4 December 2026.** Native DuckDB is now built (D-11), so that row of §3 is settled. The five round-trip projects, the benchmark script, signing and the `dlway` command are not built, and web ⇄ desktop reopening does not work yet. All items: [STATUS.md](STATUS.md).

Checked against the proposal document (v1.2, submitted 1 October 2026) and the proposal-defense deck, both in `FYP Docs/ProposalDefense/`. This page lists every Desktop-relevant promise, where the plan covers it, and the places where the proposal and the code disagree, so the documents and the product can be brought in line before the next evaluation.

## 1. Objectives (proposal §1.3)

| Objective | Desktop delivery in this plan | Status for 15 Dec |
|---|---|---|
| Eliminate tool-switching: Web Studio and Tauri Desktop with one interface, project format and transform model | Vendored Studio in the IDE (D-1); one project folder for both ([00-master-plan.md](00-master-plan.md) §4.5) | All modules at a basic level |
| Keep regulated data in-house: local-first, network services opt-in | No accounts, no telemetry, `egress` allowlist, secrets in the OS keychain (02 H-10, 03 N-2, N-3) | Yes |
| Lower the skill barrier: Monaco + drag-and-drop ML + PrepFlow + BI shelf | IDE editor + Studio modules | Yes |
| Cut setup friction: managed local Python/Conda with native CUDA; Kaggle and Hugging Face built in | [05-managed-python.md](05-managed-python.md); 03 N-4, N-5 | Yes (venv; conda as the first cut if late) |

## 2. Success criteria (proposal §4.3, deck slide 05.1)

| Criterion | What the Desktop needs | When |
|---|---|---|
| Both products pass the four scripted stages (ingest, clean/EDA, train/evaluate, dashboard) | The 15 Dec "done" list item 2 | MVS |
| 100% of **five** fixed test projects reopen across Web and Desktop without conversion | Five fixture projects and the round-trip test ([40](40-quality-and-release.md) §3). The web has two (`iris-mlp`, `digits-cnn`); add three (UCI Adult, the frozen housing set, a CIFAR-10 subset) | After MVS, before evaluation |
| Desktop CUDA median training time ≤ 70% of WebGL on a fixed workload (five runs each) | Same design trained in the app (TF.js/WebGL) and with Train on GPU; both record wall-clock time (`run.json` timing for the runner). Benchmark script built 4 December (`scripts/bench/train-engines.mjs`: five runs of each engine, medians, the ratio). First result on the iris MLP: 0.70 per epoch, 14× on wall-clock (start-up dominates a 131-parameter model; `spikes.md`). **On MNIST (5 December, the CNN template on 10,000 pictures, 3 runs each): CUDA 0.80 s per epoch against 41.5 s for TF.js: 0.019 per epoch and 0.58 on wall-clock, both under 0.70.** TF.js picks WebGPU where it can, and on this laptop the browser gives it the Intel iGPU, so the documents should say "TF.js in the browser (WebGPU or WebGL)" and name the adapter | Five runs of each for the evaluation itself (three so far); state the adapter TF.js used |
| ≥ 95% crash-free scripted sessions (19/20) per product | Crash and error logging (04 C-10) and a written list of scripted sessions | After MVS |
| End-to-end task ≤ 75% of the five-tool baseline, ≥ 80% unaided success | Usability study (5–10 participants) | After MVS |
| Signed installers work on at least two of Windows, macOS, Linux | MVS ships unsigned Windows and Linux installers. Before the evaluation: GPG-sign the AppImage/`.deb` (cheap) and get a Windows code-signing certificate or a signing service (has a lead time: start now) | Plan now, do after MVS |

Benchmark data noted in §4.2 (UCI Adult, a frozen housing set, CIFAR-10): CIFAR-10 has 60,000 images, which is the portable format's zip limit (`docs/project-format.md`: "more files than a zip can hold (60,000)"); use folder export, not zip, for that project.

## 3. Places where the proposal and the product disagree

| Proposal says | Reality | Suggested fix |
|---|---|---|
| Desktop trains with "PyTorch / TensorFlow … local CUDA" (Table 3.1, deck slide 05) | TensorFlow has no native Windows GPU support after version 2.10. Desktop GPU training is PyTorch (the portable runner); TensorFlow GPU works on Linux or WSL2 only | Say "PyTorch on CUDA (TensorFlow on Linux)" in the documents, or support TensorFlow GPU on Linux only |
| Desktop data engine is "Native DuckDB + filesystem bridge" (Table 3.1, architecture L2) | The MVS runs DuckDB-WASM inside the app window; native DuckDB is the first item after the MVS ([00-master-plan.md](00-master-plan.md) §9) | Keep the claim for the final product; until then, large data can be queried natively with the `duckdb` Python package in the project's environment (it is in the base preset) |
| "Detects & switches conda · venv · pyenv" (deck slide 05) | Plan: venv (managed, default), conda (micromamba or existing), existing interpreters incl. pyenv ones (D-5) | Matches; pyenv is detected, not managed |
| "Package manager: pip & conda installs — no terminal"; "Search PyPI and conda-forge" | PyPI has no search API: the plan does exact-name lookup plus suggestions; conda-forge search works through micromamba ([05](05-managed-python.md) §6) | Describe search as "look up and suggest" for PyPI |
| "DLWAY installs its own Python + PyTorch (CUDA runtime bundled) — only a GPU driver needed, no admin rights" (deck risk 02) | Exactly what [05](05-managed-python.md) builds | Matches |
| `$ dlway train churn.dlway --device cuda:0` (deck slide 05) | Built 4 December: `dlway train <project folder> --device cuda:0` (also `--design`, `--python`, `--resume`, `dlway runs`), a console program beside the app (`dlway-cli`, `application/portable_cli.rs`) that DLWAY's terminals have as `dlway`. Projects are folders with `dlway.json`, not `.dlway` files | Fix the slide's file name (`dlway train churn/ --device cuda:0`) |
| Sprint table: Desktop "Port builder/BI; conda/venv and pip UI" in month 4, "Port hub browsing" in month 5 | All of these land together in the two-week MVS through the vendored Studio | Update the sprint plan in the next report (the earlier note in `DLWAY/docs/proposal/document.md` says the same) |
| Headless TUI (E12), collaboration (E10), distributed training (E11) | Stretch; not in the MVS | Unchanged |

## 4. Work division

The two-week plan ([00-two-week-mvs.md](00-two-week-mvs.md) §5) follows Table 7.1: Wasif on the model builder and training, canvas/editor integration, the environment manager UI, the BI shelf and PrepFlow; Muntazar on the runtime bridge (venv/conda), the Tauri shell, packaging and installers, DuckDB/ETL, the hubs and the research pipeline.

## 5. AI use

The AI-use clause in proposal §5.2 is out of date: the policy has changed and does not stop AI being used for implementation (told by the project owner on 1 December 2026). The new policy documents have not been shared yet; check this page against them when they are. Until then, ignore §5.2 of the proposal.
