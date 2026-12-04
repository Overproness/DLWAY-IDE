# 02. Training on PyTorch

**Goal.** Every neural network the Studio trains (Model Builder, Fine-Tune, Research, Tune, pipeline steps) trains with
PyTorch in the project's Python, on the GPU when there is one. Classical algorithms (random forest, k-means…) train in
native code too. TensorFlow.js stays only where its output is the product: web deployments (plan 10).

**Size XL.** Removes: B3 (and B1 for training data) (see the README's three bottlenecks). (the Model Builder's Train button on PyTorch).

## Today

| What trains | Where it runs | Files |
|---|---|---|
| Model Builder **Train** | TensorFlow.js in a page worker (WebGL): the canvas becomes `generated_model.js` | `components/studio/builder/tfCodeGenerator.ts`, `/tfjs-worker.js`, `lib/runtime/tfjsClient.ts` |
| Model Builder classical algorithms (11: random forest, gradient boosting, SVM, kNN, k-means, linear and logistic regression, naive Bayes, decision tree, DBSCAN, PCA) | JavaScript written by a code generator, in the same worker | `components/studio/builder/classicalCodeGenerator.ts` |
| Model Builder **Scale to GPU** | **PyTorch, native.** The design is exported (IR + PyTorch code + data as Parquet), Rust starts the Python runner, events stream back, finished runs are imported. **Verified on CUDA on 3 December.** | `lib/portable/*` (export, `lower/pytorch.ts`, `runner/`, `importRuns.ts`, `weights/tfModel.ts`); Rust `application/commands/portable.rs` (`portable_env_check`, `portable_run_start`, `portable_events`, `portable_run_stop`) |
| Fine-Tune, tabular model | TensorFlow.js in the page | `lib/fineTune/head`, `lib/fineTune/run.ts` |
| Fine-Tune, Hugging Face LoRA | Python on a connected Jupyter runtime | `lib/fineTune/kernel/*` |
| Research runs | TensorFlow.js worker, or a connected Jupyter runtime | `lib/research/execution/browser.ts` + `workers/run.worker.ts`, `execution/native.ts` |
| Tune | Neural trials TF.js; classical trials JavaScript; Optuna in Python (already the desktop kernel) | `lib/ml/tune/neural.ts`, `classicalTrial.ts`, `classicalWorker.ts`, `optuna.ts` |
| Pipeline ML steps | TensorFlow.js | `lib/pipelines/ml/tfjsRun.ts`, `lib/pipelines/adapters/*Model*` |
| The IDE's own "PyTorch ML Studio" | Python, separate from the Studio | `src-tauri/src/domain/ai/ml_studio.rs`, `src/components/pytorch/` |

**Portable subset today: 33 of the builder's 83 layer types** (`lib/portable/ir/layerSupport.ts`):

- Dense, Flatten, Reshape;
- Conv2D, Max/Avg/GlobalAvg pooling 2D;
- BatchNorm, LayerNorm, Dropout;
- seven activations;
- Add, Concatenate;
- LSTM, GRU, SimpleRNN;
- three losses and four optimizers.

**Missing:**

- other convolutions (1D, 3D, depthwise, separable, transposed);
- other pooling;
- attention and transformer blocks (the browser fakes these with a Dense layer);
- recurrent wrappers;
- Embedding, Permute, RepeatVector;
- further activations, merges and losses.

## Target

```
Train ─▶ design lowers to the portable IR? ── yes ─▶ export into the project ─▶ portable_run_start(device)
                     │                                  ─▶ events stream into the Model Builder console
                     │                                  ─▶ import run + weights (+ ONNX for native scoring, plan 08)
                     └─ no ─▶ TF.js in the page, with a notice naming the layer that is not native yet
```

## A. The Train button trains on PyTorch (first)

1. **Find the Train path.** The toolbar has an engine selector ("TF.js: Trains in this browser, on TF.js") and the
   "Scale to GPU" dialog ("Write and open Desktop", which calls `launchDesktop`; already patched in
   `scripts/vite-studio.mjs` to `launchOnThisComputer`). Read the builder component that owns both before choosing the
   seam.
2. **Add an engine choice "PyTorch · this computer",** the default on the desktop when the design is portable. Its
   label carries the device: "PyTorch · RTX 3050 (CUDA)" or "PyTorch · CPU", from `portable_env_check`.
3. **Train with that engine** in four steps:
   - export (same code as Scale to GPU, no dialog);
   - `portable_run_start(device)`;
   - poll `portable_events` (or move to a Tauri Channel) and feed the epochs into the run console (`lib/studio/runConsole.ts`)
     and the live charts;
   - on finish, import the run (`lib/portable/importRuns.ts`).

   Stop maps to `portable_run_stop`.
4. **Missing packages.** `portable_env_check` lists them.
   - First offer the person's other environments that have them, such as a conda environment with PyTorch.
   - Only then offer to install, with the size stated. The CUDA wheel is about 2.5 GB. **Never install into an
     environment DLWAY does not manage without asking.**
5. **Not portable yet:** fall back to TF.js with a one-line notice naming the layer.
6. **Benchmark** in the real window, same design and data on TF.js (WebGL), PyTorch CUDA and PyTorch CPU: time per
   epoch and final validation metric. Use three designs: the iris MLP, a CNN on 28×28 images (the MNIST template), and
   an LSTM text classifier. Record the results in `docs/mvs/spikes.md`.

**Done when:** Train on the MNIST template uses CUDA, the epochs show live, the run lands in Runs/Experiments, and the
model deploys (plan 10's preview runs it). Check this in a packaged build too.

**State 4 December.** Built: `overrides/lib/desktop/training/{engine,pytorch,RuntimeMenu}` and three build patches
(`scripts/vite-studio.mjs`: ModelBuilder's menu and default, BuilderCanvas's Train). The engine is "PyTorch · <GPU>
(CUDA)" by default when `portable_env_check` finds the runner's packages, else TF.js; a design that is not portable
trains with TF.js after a notice naming the reason; a dataset read in pages trains with TF.js (03 step 7). Missing
packages are said, with "Set up Python for PyTorch…" (nothing is installed). Checked in the real window (dev build):
an iris MLP trained on the RTX 3050 through the Train button, 10 epochs live in the run console, the run imported into
Runs (`native-pytorch`, with a model artifact). Not yet: the MNIST template, the benchmark (step 6), a packaged build,
deploying the PyTorch-trained model from this path, repeats (one run per Train), resuming a run after the app closed.

## B. Every neural layer in the portable IR (after the date; web repository, decision N-4)

For each missing layer, in this order:

1. Embedding;
2. Conv1D;
3. attention and Transformer encoder (a real one, unlike the browser);
4. depthwise and separable convolutions, transposed convolutions;
5. other pooling;
6. recurrent wrappers;
7. the rest.

Each layer needs:

- an IR op and shape rule (`lib/portable/ir/*`);
- a PyTorch lowering (`lower/pytorch.ts`);
- the weight layout (`weights/*`);
- the TF.js topology used for importing and deploying (`weights/tfModel.ts`);
- a parity test: the same weights give the same forward pass in PyTorch and TF.js (tolerance 1e-5). Where the browser
  has no real layer (attention), document the difference instead.

## C. Classical algorithms natively (decision N-2)

**Recommended:** port the 11 generated JavaScript algorithms to Rust (`domain/ml/classical/`), keeping their seeded
random generator, so a desktop model equals the website's.

- Expose them as `classical_train(datasetRef, config)`. The data stays in Rust, read from the engine (plan 03).
- Results come back as the same artifact (`lib/ml/classical/store.ts`), with ONNX export (`classical/onnx.ts`) for
  scoring.
- **Parity:** the same metrics as the JavaScript on fixed datasets; exactly the same where the algorithm is
  deterministic.

**Alternative:** scikit-learn through Python. `components/studio/builder/pythonCodeGenerator.ts` already maps the
builder's settings to scikit-learn. It is faster to build, but needs Python and gives different numbers from the
website.

## D. Fine-Tune, Research, Tune, pipelines

- **Fine-Tune, tabular:** a portable warm start (runs can already warm-start from each other's weights).
- **Fine-Tune, Hugging Face LoRA:** works once plan 06 is in. Default device: the GPU.
- **Research:** the "native" execution through plan 06, made the default when Python is set up. The browser template
  becomes the fallback.
- **Tune:**
  - Neural trials run as one Python process: Optuna drives PyTorch trials in that process (no process per trial), and
    trial results stream back.
  - Classical trials call C.
- **Pipeline ML steps** (train, evaluate, predict): call the same runner. The adapters move with plan 07.
- **Retire the IDE's old PyTorch ML Studio** (decision N-6) once A is in, keeping anything it does that A does not
  (check first).

## Risks

- **The person's environment lacks the runner's packages** (numpy, pandas, pyarrow, safetensors, torch). Step A4 is the
  answer: choose an environment, or install only with consent.
- **CUDA, driver and wheel mismatch.** `portable_env_check` already reports what PyTorch sees; show it before the run.
- **The app closes during a run.** The runner is a separate process. On start, reattach through `portable_running`
  and the events offset.
- **TF.js and PyTorch differ** (initialisation, op order). Compare metrics on the benchmark, not weights; the parity
  test in B covers the forward pass.
