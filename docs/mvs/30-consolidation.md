# 30 — Consolidation: the IDE's existing ML pieces and the catalog

> **Audit, 4 December 2026.** Nothing done: X-1 to X-5 are open. All items: [STATUS.md](STATUS.md).

Once the Studio modules are in, several things the IDE built on its own overlap with them. This plan decides what each becomes, so people see one obvious tool per job. Estimate: **3 d**, sprint S10 (decisions are recorded in P0, G-8).

## 1. Decisions

| IDE piece today | Overlaps with | Decision for the MVS | After the MVS |
|---|---|---|---|
| `ml-training-ui` catalog module, "Visual Model Builder" (`src/components/modules/model-builder/`, `src/domain/modules/modelBuilder.ts`, `src/application/modules/modelBuilder/`, `src/infrastructure/modules/modelBuilder.ts`, `src-tauri/src/domain/modules/model_builder.rs`, its commands in `commands/modules_ml.rs`) | Studio Model Builder | **Retire.** Remove from the catalog; registry migration uninstalls it for people who had it | Delete the code |
| `pytorch-studio` ("AI Model Training UI", ML Studio, `layoutMode: 'ml-studio'`, activity-bar flame icon) | Studio Model Builder + Train on GPU | ~~Keep as an advanced, code-first tool~~ **Removed 5 Dec 2026** (decision D-23, X-6) | — |
| `portable-projects` panel | Projects tab, Model Builder Runs, the deep-link handler | **Keep the code path, hide the panel**: `dlway://open?project=&run=` links now open the folder and the Model Builder's Runs tab on that run; opening a web zip moves to the Welcome screen (C-6). The panel stays reachable by command for troubleshooting | Delete the panel |
| `mlops-pipelines` (Kubeflow/TFX/native manifests) | Studio Pipelines | **Keep as an add-on**, renamed "Pipeline Export (Kubeflow / TFX)" | Export a Studio pipeline to KFP/TFX from the Pipelines view |
| `mlflow-tracker` ("Experiment Tracker") | Studio Experiments | **Keep as an add-on**, renamed "MLflow / W&B Runs" | Import MLflow runs into Experiments |
| `model-serving` | Studio Deployment | **Keep as an add-on**; Deployment's "Serve with Model Serving" hands it an ONNX file (modules/17) | Fold into Deployment as a target |
| `automl`, `dvc-integration`, `feature-store`, `model-monitoring` | Partly (tuning, versions) | **Keep as add-ons**, unchanged | Review one by one |
| Developer-tool, documentation, performance and compliance modules (22 entries) | None | **Unchanged** | — |
| Canvases (agent dashboards), Visual Lab, AIM viewer | Dashboard (loosely) | Per G-5 decisions | — |

## 2. Catalog and UI changes

- [x] **X-1** (4 Dec, except the "DLWAY Studio" category of built-in entries, which the catalog's `kind` values cannot express yet) `catalog/dlway-modules.json`: drop `ml-training-ui`; rename `pytorch-studio`, `mlops-pipelines` and `mlflow-tracker` as above; add a category "DLWAY Studio" listing the built-in Studio modules as non-installable entries (they ship with the app) so the catalog explains what is built in versus optional. Bump the catalog version; extend `module_registry.rs`'s migration and its catalog test.
- [x] **X-2** (4 Dec; "DLWAY: Open Python Training Studio" in the palette opens it) `ActivityBar.tsx`: remove the PyTorch Studio icon; the DLWAY icon (02 H-13) is the single entry for ML work.
- [ ] **X-3** Deep links: `dlway://open` handler (`commands/portable.rs` `portable_take_link`, the frontend that consumes it) routes to project binding + Runs tab.
- [x] **X-4** (4 Dec: out of the catalog (version 6), uninstalled by the registry migration (version 3, test `retired_modules_are_uninstalled_and_left_out_of_the_catalog`), out of `MODULE_PANELS`; files and Rust commands kept) Retire `ml-training-ui`: check no other module imports it (on 2026-12-01 only its own layers do), remove it from `MODULE_PANELS` (`src/components/modules/modulePanels.tsx`), remove its commands from `lib.rs`; keep the files until after the MVS demo, then delete.
- [x] **X-5** (4 Dec) Update `PROJECT_GUIDE.md`, `RUN_GUIDE.md` and `catalog/MODULE_SOURCES.md` to describe the Studio modules and the add-ons.
- [x] **X-6** (5 Dec, decision D-23) Remove the PyTorch ML Studio (`pytorch-studio`): catalog version 7, registry migration version 4, its UI, settings page, Rust module and commands, `scripts/ml/`; delete the retired Visual Model Builder's files with it (X-4's "then delete"). Model Serving, MLOps Pipelines, AutoML and Monitoring move to the Model Builder's runs.

## 3. Acceptance

| Check | Result |
|---|---|
| One way to build a model (Studio Model Builder); the old builder is not offered | Done 5 Dec: both the Visual Model Builder and the PyTorch ML Studio are gone (D-23) |
| A `dlway://open` link from the web opens the project and the run | Not checked |
| Python Training Studio runs with the project's environment | Moot: removed (D-23); the Model Builder trains with the project's environment |
| Catalog shows built-in Studio modules and optional add-ons separately | Not built |
