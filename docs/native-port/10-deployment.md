# 10. Deployment

**Goal.** Deployment builds natively what can be built natively, and gains native targets, while the web app it
produces stays a web app: that is the product.

**Size M.** Removes no bottleneck: a deployed app is a web page by design, and Deployment works today (fixed 3 December).

## What stays web technology, on purpose

- **The deployed app is a web page.** It runs the model in the visitor's browser with TensorFlow.js or ONNX Runtime
  Web: "nothing is hosted by DLWAY". A web bundle must contain web code.
- **The preview is a sandboxed browser frame** (`public/deploy-runtime/preview.html`), because it shows exactly what a
  visitor's browser will do. It stays.

## Today

- **Building the bundle** runs in the page: `lib/deploy/buildDeployment.ts`, `quantize.ts`, `targets/*`, `bundle/*`.
- **Python targets exist:** `deploy-runtime/python/*` provides `dlway_app.py`, `dlway_runtime.py` and others.
- **Publishing** to Hugging Face and GitHub goes through `fetch`, routed by the desktop's API router and `egress`.
- **A PyTorch-trained model** is deployable because the import rebuilds a TF.js topology for it
  (`lib/portable/weights/tfModel.ts`). Verified on 3 December.

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | **ONNX target from PyTorch.** The runner exports `model.onnx` (plan 02/08); Deployment offers the ONNX target for it (ONNX Runtime Web in the bundle) besides TF.js | A PyTorch-trained CNN deploys with ONNX; the preview predicts |
| 2 | **Native targets:** a Python app (exists: check it runs from the desktop against the project environment), and a "run on this computer" target that serves the model locally through `ort` (plan 08) for testing an API | `dlway_app.py` starts from the Deployment screen; a local endpoint answers |
| 3 | **Bundle building in Rust**, only if measurement shows it is slow (zipping, hashing and quantising a 100 MB model in the page) | Build time of a 100 MB model recorded; port only if over 10 s |
| 4 | Keep `scripts/studio-assets.mjs` copying `deploy-runtime` and the pinned TF.js/ONNX Runtime (fixed 3 December) and add a packaged-build check that the preview runs | Packaged build: preview predicts |

## Risks

- **TF.js and ONNX numbers differ** from PyTorch. The web's parity check (`lib/deploy/onnx/parity.ts`) already
  compares them. Run it on every native-trained model before publishing.
