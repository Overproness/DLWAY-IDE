// The Python libraries a generated app is held to: the versions it was tested with. `scripts/deploy-python-smoke.mjs` installs exactly these into a clean environment, builds every
// app from a bundle, and runs it, so an app is never written for a version nobody has run.
//
// TensorFlow.js writes a model in the Keras 2 layer format. `tf-keras` is Keras 2 beside a current TensorFlow, and it read every family of layers the Model Builder draws
// (dense, convolution in one, two and three dimensions, separable and transposed, pooling, normalisation, embeddings, simple, LSTM and GRU, every merge layer, several outputs)
// with the same numbers TensorFlow.js gave. Keras 3 did not: its `model_from_json` cannot read that configuration format at all. That is why the pin is tf-keras.

export const PYTHON_PINS = {
  tensorflow: "2.21.0",
  tfKeras: "2.21.0",
  /** For a model that was exported to ONNX, which runs on ONNX Runtime and needs no TensorFlow. */
  onnxruntime: "1.31.0",
  numpy: ">=1.26",
  pillow: ">=10.0",
  streamlit: "1.66.0",
  gradio: "6.30.0",
  fastapi: "0.143.2",
  uvicorn: "0.54.0",
  multipart: "0.0.32",
  /** For a Hugging Face model as a Python app, which runs it with transformers on PyTorch. */
  transformers: "5.20.0",
  torch: "2.14.1",
  /** transformers 5 removed the pipelines for summarisation, translation, question answering and picture captioning ("The task summarization has been removed from transformers"), so an app for one of
   *  those is pinned to the last 4.x. That version needs huggingface-hub below 1.0, and Gradio 6.30 needs it above 1.16, so a Gradio app for one of them takes the newest Gradio that works with it. */
  transformersLegacy: "4.57.6",
  gradioLegacy: "6.17.3",
  /** The Python of the Docker images, and of the tests. TensorFlow 2.21 has wheels for 3.10 to 3.13. */
  python: "3.12",
} as const;
