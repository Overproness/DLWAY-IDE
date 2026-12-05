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

## State on 4 December (evening)

- **Step 1 done.** `domain/infer/runtime.rs` downloads ONNX Runtime 1.24.4 once into `<DLWAY home>/runtime/` from
  Microsoft's PyPI wheel, pinned by SHA-256 (Windows: the DirectML build, which also has the CPU provider; Linux: the
  CPU build), and loads it with `ort` (`load-dynamic`, nothing bundled). `domain/infer/onnx.rs` reads the features from
  an engine query in Arrow batches, runs the model (DirectML first, CPU as fallback, or as asked) and writes
  `row_index`, `prediction` and `p_<class>` (the runner's `predict.py` columns) to a new engine table through a second
  connection. Commands `infer_runtime`, `infer_runtime_install`, `infer_score` (the model must be in a folder the
  Studio may read). Checked in the real window (debug build): the Iris run from plan 02, exported to ONNX, scored
  1,000,000 rows; largest difference from the runner's PyTorch predictions 3.6e-7, no label differs. Time: 2.5 s on
  DirectML (RTX 3050), 3.3 s on the CPU, against 29 s for `predict.py` on the CPU (with Python's start-up). First use
  adds the 25 MB download (about 9 s here).
- **Step 2 done, with one finding.** `domain/infer/embed.rs`: Hugging Face's `tokenizers` crate reads the model's own
  `tokenizer.json` (padding to the longest text, truncation at `model_max_length`, as transformers.js does), ONNX
  Runtime runs the same ONNX file transformers.js picks for a dtype, then mean pooling over the attention mask and L2
  normalisation. Models download once into `<DLWAY home>/models/<owner>/<name>/`. Commands `infer_embed` (texts in,
  vectors out) and `infer_embed_table` (a text column of an engine query into a table `row_index, embedding FLOAT[]`).
  Real window, `Xenova/all-MiniLM-L6-v2`, 100 varied sentences (accents, emoji, numbers, a long one) against the page's
  own `transformersRuntime`: **fp32: worst cosine 0.9999999999996** on the CPU and on DirectML. **q8 (the page's
  WebAssembly default, `model_quantized.onnx`): worst 0.9939, mean 0.9963**: the same file, but native ONNX Runtime's
  integer kernels round differently from the WebAssembly build's, so quantized vectors are close, not equal. Since the
  Studio already treats the dtype as part of a vector space (`encoderKey`), native embedding should default to fp32 and
  keep q8 vectors apart from page-made ones. Time (debug build): 100,000 sentences on DirectML 68 s (≈ 1,500 a second);
  10,000 on the CPU 23 s; the page did 100 in 1–2 s.
- The runner exports `model.onnx` only when the `onnx` package is in the environment; DLWAY's base preset has it, a
  person's own environment may not (the check above exported it from the run's weights).
- CUDA through ONNX Runtime is not used: DirectML covers NVIDIA, AMD and Intel GPUs without the CUDA libraries.

## Risks

- **Bundle size.** The ONNX Runtime with CUDA is large. Ship the CPU and DirectML builds, and download the CUDA
  execution provider on first use, like uv and Python (docs/mvs/05-managed-python.md).
- **Tokeniser differences** change embeddings. Step 2's check is the guard.
