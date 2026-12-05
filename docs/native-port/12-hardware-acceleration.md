# 12. Hardware acceleration setting

**Goal.** One place where the person chooses how DLWAY uses their hardware, shown with what it actually found, and
respected by every native part. Asked for with decision N-2.

**Size S, then grows with plans 02, 05 and 08.** Removes: B3's last piece (the GPU is used where it helps).

## The setting

Settings → **Performance → Hardware acceleration**:

| Choice | Meaning |
|---|---|
| **Automatic** (default) | Use the GPU where it is faster and available (training, inference, the heavy analytics listed in 05). |
| **Prefer GPU** | As Automatic, and use the GPU for every operation that has a GPU path. |
| **CPU only** | Never use the GPU: reproducibility, battery, or a GPU needed elsewhere. |

Below it, **what was found**: GPU name, memory, driver and CUDA version (`domain/pyenv/gpu.rs`), whether the
project's Python can use it (`portable_env_check`), and what each part will use ("Training: RTX 3050 (CUDA 12.4)",
"Analytics: CPU, 12 threads", "Inference: DirectML").

## Who reads it

| Part | With the GPU | Without |
|---|---|---|
| Training (02) | PyTorch on `cuda` (`portable_run_start(device)`) | PyTorch on `cpu` |
| Inference, embeddings, OCR (08) | ONNX Runtime CUDA or DirectML | ONNX Runtime CPU |
| Analytics (05) | PyTorch tensor paths for the listed operations | Rust with `rayon` |
| Engine | CPU (DuckDB has no GPU path) | all cores |
| WebView drawing | The system's (WebView2 / WebKitGTK); not controlled here | — |

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | Store the setting in the app settings (not the project: it is about this computer), with a Rust command `accel_status()` returning the findings | Rust test for the "no GPU", "no Python", "CUDA ready" cases |
| 2 | Settings page section with the choice and the findings | Real window: shows the RTX 3050 on this machine; the choice persists |
| 3 | Training reads it (plan 02) | "CPU only" trains on cpu |
| 4 | Inference and analytics read it as their GPU paths land | A test per part that the choice changes the device |

**State 4 December:** steps 1 to 3 built. `domain/pyenv/accel.rs` (5 tests; `<DLWAY home>/hardware.json`),
`accel_get|set|status`; Settings → DLWAY Studio → Hardware Acceleration (`components/settings/HardwarePanel.tsx`), seen in
the real window with the RTX 3050 and a CPU build of PyTorch; `portable_run_start` trains on `cpu` when "CPU only" is
chosen, whatever the page asks. The Model Builder's own device label comes with plan 02 A.

**Step 3 checked in a real run, 4 December:** the training benchmark (`scripts/bench/train-engines.mjs`) switches to
"CPU only" for its CPU runs and presses Train with the PyTorch engine, which asks for `auto`: all five runs trained on
the CPU (`run.json` hardware `cpu`, Intel64), the CUDA runs with the setting back on Automatic used the RTX 3050. The
`dlway` command line follows the setting when no `--device` is given.

## Risks

- **GPU results differ slightly from CPU** (floating point). Say so next to "Prefer GPU"; parity tests state
  tolerances.
- **No CUDA PyTorch in the project's environment:** say which environment has it, and never install into the
  person's own environment without asking.
