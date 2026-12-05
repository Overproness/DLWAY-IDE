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
Runs (`native-pytorch`, with a model artifact). Benchmark (step 6), first part, 4 December: `scripts/bench/train-engines.mjs`
trains the Builder's design with Train on TF.js, PyTorch CUDA and PyTorch CPU in a running window and prints the
medians; on the iris MLP CUDA was 0.70× TF.js (WebGPU) per epoch and 14× on wall-clock (start-up), see `docs/mvs/spikes.md`.
Not yet: a packaged build, deploying the PyTorch-trained model from this path, repeats (one run per Train), resuming
a run after the app closed.

**5 December: the MNIST template.** The "Simple CNN (MNIST)" template trains on CUDA through Train once its
CrossEntropy layer is replaced by an Output layer naming the target (`label`): the portable format needs a named
target, and the template has none (the web's template, so the fix would be the web's; the desktop says why in the
notice and trains with TF.js). On 10,000 MNIST pictures, 5 epochs: **0.80 s per epoch on CUDA, 2.3 s on the CPU,
41.5 s with TF.js** (WebGPU on the Intel iGPU), so CUDA is 0.019 of TF.js per epoch and 0.58 on wall-clock
(`docs/mvs/spikes.md`, "Training on MNIST"). Two fixes on the way: TF.js could not train on any image dataset on the
desktop (its worker read pictures from the browser's private file system; now `src/public/studio-tfjs-worker.js`
reads the project's store), and writing a 10,000-picture run into the folder went from 389 s to 120 s (`handles.ts`
folder cache, one write plan). The LSTM design of step 6 is not measured. **Packaged release build, same day:** Train
on CUDA ran the MNIST CNN at 0.81 s per epoch (runner 11.5 s), TF.js trained it in the window (1 epoch, the desktop
worker reading the pictures from the project's store), and the TF.js model deployed and predicted in the preview
(plan 10 step 4). **Debug the next run in the IDE** (Train menu, plan 16 step 4): the same run, started by the IDE's
debugger (`portable_run_prepare`, the IDE's `debugPython` through the bridge, `portable_run_record` at the end);
checked in the dev build: the session started with train.py open, 5 CUDA epochs followed in the run console, the run
was recorded and imported. A breakpoint inside train.py on this path was not tried (the debugger itself was, 15.4).

**VRAM check (the user's request, 5 December).** "Check how much VRAM the model will take before we run it, and
suggest lowering or raising the batch size or other changes." Three parts, all for PyTorch on a CUDA card:

- *Before Train:* the Builder already estimates a design's memory from its layers and, when it will not fit the
  budget, stops Train with fixes (smaller batch, narrower layers, pooling). On the desktop the budget for a PyTorch run
  on CUDA is now the card's free memory times the out-of-memory guard's 95 % (`pyenv_gpu`, every 30 s;
  `overrides/components/studio/builder/memoryBudget.ts`, `overrides/lib/desktop/training/memory.ts`), not the web's
  assumption; a figure the person enters still wins, and the budget's popover says which it is (two patches on
  `MemoryCheck.tsx`).
- *Measured:* "Measure GPU memory on the next Train" (Train menu) makes the next Train run the web runner's
  `probe_memory.py` instead of training (`portable_probe_memory`): one real step at each batch size around the
  design's, on its own data. The run console lists each size's peak and step time; a size too big for the card gets
  the largest that fits, a card used below 30 % gets the largest that fits and still leaves ten steps an epoch, with
  "Use N" (sets the design's batch size, a new version of the design).
- *During a run:* the guard's `memory` event at step 1 is said in the console with the same kind of suggestion
  (conservative: all of the peak is taken to grow with the batch).

Checked in the dev build on the RTX 3050 (`docs/mvs/spikes.md`, "GPU memory before and during a run"). Not done:
suggesting other changes than the batch size from a measurement (the estimate's fixes cover layers), mixed precision
as a suggestion, AMD cards (no `nvidia-smi`: the budget stays the web's assumption, the probe works).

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

**State on 4 December (evening): C done.** `src-tauri/src/domain/ml/classical/` ports all eleven generated scripts
(linear and logistic regression with one-vs-rest, ID3/C4.5 trees with pruning, random forests for classes and numbers
with out-of-bag scores, AdaBoost, gradient boosting with subsampling and early stopping, kNN with four distances,
k-means with k-means++ and the elbow curve, three naive Bayes variants, linear/RBF/polynomial SVMs with one-vs-rest,
Gaussian and Parzen density estimation), with what makes them equal: the scripts' mulberry32 generator, JavaScript's
`Number()`/`String()` of a cell, object key order (`js.rs` `JsMap`), `Math.round`, and a correctly rounded `**` for
whole exponents (V8 uses LLVM libc). `scripts/parity/classical.mjs` runs the vendored generator's script in the real
window and the Rust port on the same records and compares the whole `dlway.reportMetrics` payload: **36 of 36 cases
identical** (to 1e-9 relative), on iris, a mixed table with text, blanks and numeric-looking labels, a `split` column,
and regression targets. Command `classical_train_records`. The desktop runner (`host/Runner.tsx`,
`host/nativeClassical.ts`) trains a Builder run natively and records it exactly as the script's report is recorded
(model artifact, training run, evaluations: seen in the real window); edited code or `dlway.classical.native = off`
runs the script. Not yet: reading the rows from the engine instead of the page (they are passed as records today), and
Tune's classical trials (D).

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
- [x] **Retire the IDE's old PyTorch ML Studio** (decision N-6) once A is in, keeping anything it does that A does not
  (check first). Done 5 Dec 2026, decision D-23: ROCm installs, the lessons and the memory check were built first; the
  add-ons that used it moved to the Model Builder's runs.

## Risks

- **The person's environment lacks the runner's packages** (numpy, pandas, pyarrow, safetensors, torch). Step A4 is the
  answer: choose an environment, or install only with consent.
- **CUDA, driver and wheel mismatch.** `portable_env_check` already reports what PyTorch sees; show it before the run.
- **The app closes during a run.** The runner is a separate process. On start, reattach through `portable_running`
  and the events offset.
- **TF.js and PyTorch differ** (initialisation, op order). Compare metrics on the benchmark, not weights; the parity
  test in B covers the forward pass.
