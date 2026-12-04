# 17 — Deployment

> **Audit, 4 December 2026.** Build, preview and a prediction work. Not built: "Run locally", the `deploy/<name>/` folder. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/Deployment.tsx` + `deployment/` (33 files, ~5,600 lines); logic in `lib/deploy/` (128 files, ~17,800 lines: `targets/`, `bundle/`, `onnx/`, `publish/`, `hub/`, `runtime/`, `checks/`, `python/`, `import/`, `quantize.ts`) |
| Runtime closure | 613 files, ~95,700 lines |
| Desktop approach | **Vendored as is.** Downloads become native "Save as" (02 H-8); "Publish to project folder" is the natural default; a new "Run locally" action |
| Relation to the IDE | The `model-serving` catalog module stays an optional add-on; Deployment can hand a model to it ([30-consolidation.md](../30-consolidation.md)) |
| Estimate | **4 d** |

## 1. What the web module does

Turns a trained model into a web page that runs it on the visitor's device, with a form built from the model's inputs and outputs. Shape the page beside a live preview (a sandboxed frame running the bundle), run checks (it loads, outputs have the right form, sample inputs reproduce the Studio's answers, nothing looks like personal data), then download it as a web app, a single HTML file, a widget, a JavaScript module or model files, or publish it (Hugging Face Space, Hugging Face model repo, GitHub Pages, the project folder). Python apps (Streamlit, Gradio, REST API, notebook) run the same model on ONNX Runtime once its ONNX export is shown to match TF.js. Weights can be stored as float16/int8. Models from elsewhere (ONNX, TF.js, Teachable Machine) can be imported; Hugging Face Hub models deploy with transformers.js. Releases are kept.

## 2. MVS scope

**Must work**

1. Pick a model: an in-app run or an imported GPU run (modules/13).
2. Shape the page (inputs, outputs, labels, text) with the live preview.
3. Checks: load, output form, sample parity with the Studio's predictions.
4. **Save** as a web app folder, a single HTML file, a JS module, or model files, through a native dialog (default `deploy/<name>/` in the project).
5. **ONNX export** with the parity check, and the Python app sources (REST API with FastAPI, Gradio, Streamlit) written into the project.
6. **Run locally** (desktop addition): open the single-HTML or web-app build in the system browser from a local static server, or start the Python REST/Gradio/Streamlit app in the project's environment as a job, with its URL shown.
7. Releases list for the deployment; "Publish to project folder" (`lib/deploy/publish/projectFolder.ts`).

**Comes along**: quantisation, model import (ONNX, TF.js, Teachable Machine), Hugging Face Hub model deployments (transformers.js; needs the network for model files), pipeline "Build Package" and "Publish Deployment" steps, the Copilot's deployment tools.

**Best effort**: publishing to Hugging Face Spaces/model repos and GitHub Pages with a **pasted token** (the OAuth popup is off, 03 N-5). Tokens kept in the keychain.

## 3. How it comes over

- Seams: downloads → Save as (02 H-8), files, ONNX Runtime Web and TF.js in the WebView (preview, parity), the Python environment (N-9) for Python apps, `egress` for publishing (`api.github.com`, `huggingface.co` are already on the allowlist or added for publishing).
- CSP: the preview frame needs `frame-src blob:` and `'wasm-unsafe-eval'` (02 H-12).
- "Run locally" serves web builds with the IDE's existing static preview server (`preview_serve_dir` / `preview_stop` in `commands/modules_shared.rs`, backed by `domain/services/preview_server.rs`) on `127.0.0.1:<port>`.

## 4. Desktop integration

- Deployments appear in the project tree; their output folders in the Explorer.
- "Serve with Model Serving module" hands the ONNX file to the `model-serving` add-on if installed.
- Python app sources open in Monaco; their `requirements.txt` can be installed into the environment from the Packages view.

## 5. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-DP-1 | Bring-up; preview frame under the CSP; checks run | 1 d |
| M-DP-2 | Save targets through the download interception; default folder `deploy/<name>/` | 0.5 d |
| M-DP-3 | ONNX export + parity; Python apps written and run in the environment (REST and Gradio at least) | 1 d |
| M-DP-4 | "Run locally": static server for web builds; Python app as a job with URL; stop | 1 d |
| M-DP-5 | Publishing with pasted tokens (best effort): one HF Space test, one GitHub Pages test | 0.5 d |

## 6. Acceptance

| Check | Result |
|---|---|
| Iris model → single HTML file saved in the project; opens in the system browser and predicts like the Studio | Partly: build, preview and prediction passed (3 Dec); saved file not opened in a browser |
| ONNX export passes the parity check; the FastAPI app answers `POST /predict` from the project's `.venv` | Not checked |
| A model trained on the GPU deploys the same way | Not checked |
| "Run locally" serves the web app; stopping it frees the port | Not built |

## 7. Risks

- **Python app dependencies** (`onnxruntime`, `fastapi`, `uvicorn`, `gradio`, `streamlit`) are not in the base set: the run action checks and offers to install the app's `requirements.txt`.
