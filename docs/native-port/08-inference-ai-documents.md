# 08. Inference, AI, OCR and documents

**Goal.** Running a model, embedding text, reading a PDF or a scanned page, and talking to a local language model
happen in native code, on the GPU where it helps.

**Size L.** Removes: B2 (see the README's three bottlenecks).

## Today (in the page unless noted)

| Work | Library | Files |
|---|---|---|
| Hugging Face pipelines and sentence embeddings (PrepFlow text steps, encoders) | `@huggingface/transformers` (transformers.js, ONNX in WebAssembly/WebGPU) | `lib/ml/huggingFacePipeline.ts`, `lib/ml/encoders.ts`, `lib/ml/preprocessing/transforms/text/sentenceEmbed.ts` |
| Running ONNX models (scoring, deployment checks) | `onnxruntime-web` | `lib/ai/runtime-assets.ts`, `lib/deploy/onnx/*` |
| Scoring trained models (Evaluate, predictions, Experiments) | TensorFlow.js | `lib/ml/predictions.ts`, `lib/ml/runEvaluation.ts`, `lib/ml/readSavedModel.ts` |
| OCR of scanned PDFs and images | `tesseract.js`; a GLM OCR model in `/glm-ocr-worker.js` | `lib/dataHub/parse/ocr/*`, `lib/research/ingestion/ocr.ts`, `glmModel.ts` |
| PDF text and page images | `pdfjs-dist` | `lib/dataHub/parse/pdfDocument.ts`, `lib/research/pageImage.ts`; viewer `components/studio/research/PdfPagePreview.tsx` |
| docx, HTML to Markdown | `mammoth`, `turndown` | `lib/dataHub/parse/docx.ts`, `html.ts` |
| A language model in the page | WebLLM (`/webllm-worker.js`, WebGPU) | `lib/ai/local/browserModel.ts` |
| Calls to hosted models | Already Rust (`egress`, decision D-9) | `src/studio/desktop/api/ai.ts` |

## Design

- **ONNX Runtime in Rust** (`ort` crate) for every ONNX model: scoring, embeddings, OCR models. It runs on CUDA on
  NVIDIA, DirectML on any Windows GPU, and the CPU elsewhere.
  - The transformers.js models are ONNX already, so the same model files run natively; only tokenisation is needed
    (`tokenizers` crate, Hugging Face's own).
  - Models are cached in `~/.dlway/models/`.
- **Scoring trained models.** Plan 02's runner exports ONNX next to the safetensors weights; Rust scores datasets with
  `ort` straight from the engine, with no Python needed to score. TF.js models trained in the page are converted once
  (TF.js → ONNX in the runner's Python, or keep TF.js scoring for them).
- **OCR:** an ONNX OCR model through `ort` (no system Tesseract to install). The GLM model if it has an ONNX export;
  otherwise PaddleOCR's ONNX models. Keep `tesseract.js` as the fallback.
- **PDF:** text and page images through PDFium (`pdfium-render`, which needs `pdfium.dll`/`libpdfium.so` bundled with
  the app: a licence check is needed, PDFium is BSD-3-Clause). The viewer keeps pdf.js for drawing; drawing is UI.
- **docx and HTML:** `docx-rs`/`quick-xml` and `html2md`, or keep the JavaScript (small documents, low gain): lowest
  priority.
- **Local language model:** use Ollama, which the IDE already talks to, through a desktop override of
  `lib/ai/local/browserModel.ts`. Remove WebLLM from the desktop build.

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | `domain/infer/onnx.rs`: load a model, run batches from an engine query, return predictions as a new table; device choice CUDA/DirectML/CPU | A model exported from plan 02 scores 1M rows; numbers equal the runner's own predictions (1e-5) |
| 2 | Embeddings: tokenizer + ONNX model, same model id transformers.js uses | Same vectors (cosine > 0.9999) on 100 sentences; 100k sentences embedded on GPU, time recorded |
| 3 | Override the scoring entry points (Evaluate, predictions, Experiments' compare) to call 1 for native models | Evaluate on a PyTorch-trained model works with the page holding no rows |
| 4 | OCR via ONNX | Same text as tesseract.js on 10 scanned pages, ±5% character error; 50-page scan time recorded |
| 5 | PDF via PDFium (after the licence note in `THIRD_PARTY_NOTICES.md`) | Research ingests a 300-page paper; text equals pdf.js's on the test papers |
| 6 | Local model via Ollama | Research and the AI settings list Ollama models; a chat answer arrives (first real AI answer test, listed as untested so far) |
| 7 | docx/HTML (optional) | — |

## Risks

- **Bundle size.** The ONNX Runtime with CUDA is large. Ship the CPU and DirectML builds, and download the CUDA
  execution provider on first use, like uv and Python (docs/mvs/05-managed-python.md).
- **Tokeniser differences** change embeddings. Step 2's check is the guard.
