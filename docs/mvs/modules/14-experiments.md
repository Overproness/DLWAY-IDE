# 14 — Experiments

> **Audit, 4 December 2026.** The list shows runs; comparing was not checked. "Reveal run folder" is not built. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/experiments/ExperimentsView.tsx` (416 lines), `DiffPanel.tsx`, `OverlayChart.tsx`; logic in `lib/experiments/` (12 files: compare with statistical tests, groups, annotations, live tables, research links) and `lib/stats/` |
| Runtime closure | 1,025 files, ~159,000 lines (mostly shared hubs; its own code is small) |
| Desktop approach | **Vendored as is.** Sees every run the project store knows, including GPU runs imported from `dlway/runs/` |
| Relation to the IDE | The `mlflow-tracker` catalog module stays an optional add-on for MLflow/W&B stores ([30-consolidation.md](../30-consolidation.md)) |
| Estimate | **2 d** |

## 1. What the web module does

A table of runs across designs and datasets with their metrics, grouping and filtering, overlaid training curves, a diff of two runs' configurations, statistical comparison of models on the same rows (`lib/experiments/compare.ts` with tests from `lib/stats/`), annotations, and a "send to dashboard" page.

## 2. MVS scope

**Must work**

1. List all runs of the project: in-app (TF.js) runs, GPU runs (portable runner), classical runs; columns for design, dataset version, metrics, device, duration, status.
2. Select two or more: overlay loss/accuracy curves; diff their configurations.
3. Compare two evaluated models on the same rows (the statistical test the web shows).
4. Open a run in the Model Builder's Runs tab; reveal a GPU run's folder in the Explorer.

**Comes along**: annotations, groups, live tables, the dashboard page, research links.

**Off**: nothing specific.

## 3. How it comes over

- No new seam. GPU runs appear because N-11 imports them into the project store the same way the web's "Check for new runs" does.
- Small desktop addition: when the project has runs in `dlway/runs/` that were never imported (e.g. trained from the terminal), offer "Import N runs from the project folder" (the web's `importRuns.ts`).

## 4. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-EX-1 | Bring-up with a mix of in-app and GPU runs; curves and diff | 1 d |
| M-EX-2 | Statistical comparison on two evaluated runs; "Import runs from folder" prompt; reveal-in-Explorer action | 1 d |

## 5. Acceptance

| Check | Result |
|---|---|
| A TF.js run and a GPU run of the same design appear side by side with comparable metrics | Not checked |
| Curves overlay; configuration diff shows the device and optimiser differences | Not checked |
| A run trained from the terminal with `train.py` is offered for import and then listed | Not checked |
