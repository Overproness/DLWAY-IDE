# 13 — Model Builder (with Train, Evaluate and Runs)

> **Audit, 4 December 2026.** In-app training and Train on GPU work. Not built: fixture tests, "Debug in IDE", code in `models/<design>/`. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/ModelBuilder.tsx` + `builder/` (73 files, ~20,900 lines, including `shapes/`), `components/studio/ml/` (errors, explain, tune), `components/studio/portable/ExportPortableDialog.tsx`; logic in `lib/ml/`, `lib/portable/`, `lib/studio/trainingQueue.ts`, `lib/training/`; training in `public/tfjs-worker.js` via `hooks/use-tfjs.tsx` |
| Runtime closure | 1,278 files, ~196,000 lines |
| Desktop approach | **Vendored as is**, with one desktop change that matters: *Train on GPU* starts the native PyTorch runner directly (03 N-11) |
| Replaces | The IDE's `ml-training-ui` catalog module (linear chains only), see [30-consolidation.md](../30-consolidation.md) |
| Estimate | **6 d** |

## 1. What the web module does

A React Flow canvas of layers (Dense, Conv2D, pooling, normalisation, dropout, recurrent, attention, embedding, Hugging Face blocks, classical algorithms…) with a per-layer inspector. Every connection carries its tensor shape; a connection that cannot work turns red with a reason and a one-click fix (`builder/shapes/`, tested against TF.js). Templates (LeNet, VGG-style, ResNet-style, LSTM), several designs per project, a resource estimator (parameters, memory, time), code generators (TF.js, PyTorch, classical, fine-tuning), training in a TF.js worker with live curves and a queue, evaluation (confusion matrix, quality gates), the Errors tab (failure slices with corrected tests), explanations, tuning, and the Runs tab. *Scale to GPU* compiles the design to the portable IR (`lib/portable/ir/`), generates PyTorch (`lib/portable/lower/pytorch.ts`), exports the project folder, and hands off to the desktop; runs come back through `dlway/runs/`.

## 2. MVS scope

**Must work**

1. Canvas: add layers from the rail and quick-add, connect, inspector edits, undo/redo, several designs, templates.
2. Shape checks with reasons and fixes; the portability badge (portable to PyTorch or browser-only, with reasons).
3. Choose the training dataset (a Data Hub dataset version) and target.
4. Resource estimate.
5. **Generate code**: TF.js and PyTorch into workspace files (02 H-13 `onGenerateCode`).
6. **Train in the app** (TF.js worker in the WebView, WebGL or WebGPU): live loss/accuracy, stop, queue a second run.
7. **Train on GPU**: export the portable project into the folder, check the environment (offer to install requirements or CUDA PyTorch), start the runner, live curves from `events.jsonl`, stop/kill, the finished run imported back (weights → TF.js model) and shown in the Runs tab.
8. **Evaluate** a run: metrics and confusion matrix on the validation/test split, for in-app and GPU runs.
9. Runs tab: list, compare to Experiments (modules/14), delete.

**Comes along**: classical models (they run as JavaScript in the TF.js worker), the Errors tab, explanations, tuning, X-ray, capsules, suggestions, canvas AI actions (through the AI relay, N-7), fine-tuning code generators.

**Off on the desktop**: the in-browser local copilot model (`builder/localCopilot.ts` if it needs WebLLM; feature map).

## 3. How it comes over

- Seams: files (export writes `dlway/` through the polyfill), TF.js worker and its runtime assets, the runner hand-off (N-11), the Python environment (N-9), AI relay for canvas suggestions.
- Override: `lib/portable/desktop.ts` `launchDesktop()` → host action "start native run" (N-11).
- The training queue (`lib/studio/trainingQueue.ts`) and run records stay the web's; GPU runs enter them through the existing import path (`lib/portable/importRuns.ts`).

## 4. Desktop integration

- **"Train on GPU"** is promoted: a primary button next to "Train" when the design is portable and a CUDA (or MPS) device is available; the header shows the device ("NVIDIA GeForce RTX 3050 · CUDA 12.x") from the environment probe.
- **Generated code** lands in `models/<design>/model.py` / `model.js` (ask before overwriting).
- **Debug training**: "Debug in IDE" on a GPU run's menu starts `train.py --run …` under debugpy (04 C-3) for people who want to step through the generated model.
- The runner's stdout/stderr show in the Jobs panel; the run folder can be revealed in the Explorer.
- The IDE's ML Studio (code-first CSV training) stays as a separate tool; nothing in it is required for the MVS.

## 5. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-MB-1 | Bring-up: tab opens, templates load, shape checks and badge work; dataset menu sees Data Hub datasets | 1 d |
| M-MB-2 | In-app training: TF.js worker under Vite and the CSP; WebGPU or WebGL backend chosen as on the web; the OOM guard (`lib/training/oom/`) works; queue | 1 d |
| M-MB-3 | Code generation into workspace files | 0.5 d |
| M-MB-4 | Train on GPU end to end on N-11: export, environment prompts, start, curves, stop/kill, import, Runs tab | 2 d |
| M-MB-5 | Evaluate in-app and GPU runs; Runs tab actions; link to Experiments | 0.5 d |
| M-MB-6 | Tests on the web's golden fixtures (`iris-mlp`, `digits-cnn`): CPU and CUDA runs; numbers between runner and in-app evaluation agree | 1 d |

## 6. Acceptance

| Check | Result |
|---|---|
| Iris MLP template trains in the app to > 90% validation accuracy | Partly: a small model trained in the app (3 Dec); the accuracy target not checked |
| The same design trains with "Train on GPU" on CUDA (`run.json` hardware says CUDA); the imported model's Evaluate numbers match the runner's metrics | Partly: CUDA run listed in Runs (3 Dec, made-up data); metrics not compared |
| Digits CNN trains on GPU; stop, then resume, works | Not checked |
| Generated PyTorch code runs in the IDE terminal in the project's environment | Not checked |
| An LSTM design shows "browser-only" with the reason and still trains in the app | Not checked |
| With no NVIDIA GPU, "Train on GPU" explains CPU-only and can still run on CPU | Not checked |

## 7. Risks

- **CUDA PyTorch install size** (2–3 GB) makes the first GPU run slow: the environment step shows download progress and can be done ahead (New Project wizard, C-6).
- **WebGPU in WebView2** (spike S-1): TF.js falls back to WebGL, which is fine for the MVS.
- **Two trainers on one GPU** (TF.js in the WebView and PyTorch) can contend for memory; the queue runs one at a time per project, but an in-app run and a GPU run can overlap. Show a warning if both are going.
