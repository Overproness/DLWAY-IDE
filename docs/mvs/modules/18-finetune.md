# 18 — Fine-Tune

> **Audit, 4 December 2026.** Continuing a saved tabular model works; Hugging Face fine-tuning was not run. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/FineTune.tsx` + `finetune/` (15 files, ~3,100 lines: `FineTuneScreen`, `SetupPanels`, `HeadPanels`, `KernelPanels`, `RunPanels`, `HubScript`, `useFineTune`, `useHeadTune`, `useKernelRun`); logic in `lib/fineTune/` (25 files: `head/`, `kernel/`, `hubSearch.ts`, `plan.ts`, …); generators `builder/hfFineTuneCodeGenerator.ts`, `tfFineTuneCodeGenerator.ts` |
| Runtime closure | 321 files, ~51,000 lines (the smallest module) |
| Desktop approach | **Vendored as is.** Its "kernel" runs already target an attached Jupyter kernel (`lib/fineTune/kernel/`), which on the desktop is the local one with the project's GPU |
| Estimate | **3 d** |

## 1. What the web module does

Builds a runnable fine-tuning job from a model saved in the Studio or a Hugging Face checkpoint: pick the model and a dataset, choose what to train (a new head, the last layers, everything), set the training settings, then either train a head in the browser (TF.js, `lib/fineTune/head/`), run a **LoRA job on an attached kernel** (`lib/fineTune/kernel/`: `preflight.ts`, `job.ts` sends the script and rows and starts it as its own process on the kernel's machine, `drive.ts` watches it, keeps the project's record and brings the adapter back), or take the generated script away (`HubScript.tsx`).

## 2. MVS scope

**Must work**

1. Search Hugging Face models (03 N-5) and pick one; or pick a model saved in the project.
2. Pick a Data Hub dataset and the columns; the plan and settings.
3. **Generate the script** (PyTorch/`transformers` for Hub models) into the workspace and open it in Monaco.
4. **Run on the local kernel**: preflight (packages, GPU), the LoRA job with progress and records, the adapter brought back into the project, using the project's environment and its CUDA GPU (03 N-10). Because the kernel is on the same machine, the job's folder is inside the project and survives an IDE restart (the web's "pick the run up again" path).
5. **Head tuning** on a model saved in the Studio, in the app (TF.js).
6. The resulting model/run listed (Runs/Experiments) and usable in Deployment where the format allows.

**Comes along**: fine-tune recipes (`lib/ml/fineTuneRecipes.ts`), the pipeline steps Fine-Tune Model and Export Fine-Tune Script.

**Off**: nothing specific.

## 3. How it comes over

- Seams: Hugging Face handlers, the kernel, the Python environment (preflight installs `transformers`, `datasets`, `accelerate` into the project's environment on request, as a job).
- Model downloads happen inside the kernel (Hugging Face cache in the user's home, as Python does normally), not through the WebView.

## 4. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-FT-1 | Bring-up; Hub search; dataset binding | 0.5 d |
| M-FT-2 | Kernel run end to end on a small model (e.g. a DistilBERT text classifier on a small CSV) on CUDA and on CPU; preflight installs | 1.5 d |
| M-FT-3 | Script generation into the workspace; head tuning in the app | 0.5 d |
| M-FT-4 | Results into Runs/Experiments; restart the IDE mid-run and pick the run up again | 0.5 d |

## 5. Acceptance

| Check | Result |
|---|---|
| Fine-tune a small Hugging Face text model on a CSV of labelled sentences on the GPU; progress shows; the run is listed | Not checked |
| The generated script runs from the IDE terminal and gives the same result | Not checked |
| Head tuning on a saved Iris model works in the app | Passed 3 Dec (a saved tabular model, continued) |

## 6. Risks

- **Model and package downloads** are large; preflight must show progress and sizes, and the demo should use a small model.
