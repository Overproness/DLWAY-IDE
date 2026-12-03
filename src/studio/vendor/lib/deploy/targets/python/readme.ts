// The README each Python target carries: how to run it, what is in the folder, and where it can be deployed. Written from the bundle, so it names the model.

import type { BuiltBundle } from "../../bundle/build";
import { describeInput, describeOutput } from "../../runtime/describe";
import { PYTHON_PINS } from "./pins";
import { pythonBackend, type PythonTargetId } from "./common";

const MODEL_LINE = {
  onnx: "- `model/model.onnx`: the model, as an ONNX file. `dlway_runtime.py` runs it on ONNX Runtime.",
  keras: "- `model/`: the model in TensorFlow.js's layers format. `dlway_runtime.py` rebuilds it on Keras and copies the weights in.",
  classical: "- `model/classical.json`: the model as DLWAY saved it. `dlway_classical.py` scores it, with the same rules the Studio scores it by.",
};

const filesFor = (backend: keyof typeof MODEL_LINE) => [
  "- `dlway.json`: what the model takes and gives, with the hash of every file of the model.",
  MODEL_LINE[backend],
  "- `tests.json`: sample inputs with the answers DLWAY got for them.",
  "- `app.json`: the page's words, controls and examples. Edit it to change the app.",
  "- `dlway_runtime.py`, `dlway_app.py`, `selftest.py`: the runtime, what the apps share, and the self-test.",
];

const WHAT: Record<PythonTargetId, { title: string; run: string[]; extra: string[]; deploy: string[] }> = {
  streamlit: {
    title: "a Streamlit app",
    run: ["```", "pip install -r requirements.txt", "streamlit run streamlit_app.py", "```"],
    extra: ["- `streamlit_app.py`: the app. It checks the model against `tests.json` when it starts and shows a failure in place of the form.", "- `Dockerfile`: runs the app on port 7860, for a Docker host (Hugging Face Docker Spaces use that port)."],
    deploy: [
      "**Streamlit Community Cloud:** put this folder in a GitHub repository, then at https://share.streamlit.io choose *Create app*, pick the repository and set the main file to `streamlit_app.py`.",
      "**Docker:** `docker build -t model-app . && docker run -p 7860:7860 model-app`.",
    ],
  },
  gradio: {
    title: "a Gradio app",
    run: ["```", "pip install -r requirements.txt", "python app.py", "```"],
    extra: ["- `app.py`: the app. It checks the model against `tests.json` when it starts and shows a failure in place of the interface."],
    deploy: [
      "**Hugging Face Space:** make a Space with the Gradio SDK, and upload this folder with `app.py` as the app file. Add `sdk: gradio` and `app_file: app.py` to the README's header.",
      "**For a few hours, from a notebook:** `demo.launch(share=True)` gives a temporary public link that lasts 72 hours.",
    ],
  },
  api: {
    title: "a REST API",
    run: ["```", "pip install -r requirements.txt", "uvicorn api:app --port 8000", "```", "", "Then open http://localhost:8000/docs for the interactive documentation."],
    extra: [
      "- `api.py`: the API. `POST /predict`, `POST /predict/batch`, `GET /signature`, `GET /healthz`.",
      "- `Dockerfile`: `docker build -t model-api . && docker run -p 8000:8000 model-api`.",
      "Set `DLWAY_API_KEY` to ask for an `X-API-Key` header on `/predict`. It is off when the variable is not set.",
    ],
    deploy: ["**Any host that runs a container:** build the `Dockerfile`. **Hugging Face:** a Docker Space, with `sdk: docker` and `app_port: 8000` in the README's header."],
  },
  notebook: {
    title: "a notebook",
    run: ["Open `model.ipynb` in Jupyter, or upload this folder to Colab or Kaggle and open it there. The first cell installs what it needs."],
    extra: ["- `model.ipynb`: loads the model, predicts, and runs the self-test."],
    deploy: [],
  },
};

export function readmeFor(target: PythonTargetId, bundle: BuiltBundle): string {
  const { signature } = bundle.manifest;
  const backend = pythonBackend(bundle.manifest);
  const what = WHAT[target];
  return [
    `# ${bundle.name} as ${what.title}`,
    "",
    backend === "onnx"
      ? "Made by DLWAY from a model trained in the browser. The model is an ONNX file and runs on ONNX Runtime: TensorFlow is not needed."
      : backend === "classical"
        ? "Made by DLWAY from a classical model trained in the browser. It is scored in Python itself, with numpy only."
        : "Made by DLWAY from a model trained in the browser. The model runs on Keras, from the layers and weights TensorFlow.js saved.",
    "",
    "## What it takes and gives",
    "",
    `- **Takes:** ${describeInput(signature.input)}`,
    ...signature.outputs.map((o) => `- **Gives:** ${describeOutput(o)}`),
    "",
    "## Run it",
    "",
    backend === "onnx"
      ? `Python 3.10 to 3.13. It was tested with Python ${PYTHON_PINS.python} and ONNX Runtime ${PYTHON_PINS.onnxruntime}, a small install.`
      : backend === "classical"
        ? "Python 3.10 to 3.13, with numpy: a small install."
        : `Python 3.10 to 3.13. It was tested with Python ${PYTHON_PINS.python}, TensorFlow ${PYTHON_PINS.tensorflow} and tf-keras ${PYTHON_PINS.tfKeras} (Keras 3 cannot read the layers TensorFlow.js writes, which is why the model runs on tf-keras). TensorFlow is a large install, a few hundred megabytes.`,
    "",
    ...what.run,
    "",
    "## What is in this folder",
    "",
    ...filesFor(backend),
    ...what.extra,
    "- `requirements.txt`: the libraries, at the versions this was tested with.",
    "",
    "Check the model any time: `python selftest.py` runs the test cases and says whether this copy gives the answers DLWAY got.",
    ...(what.deploy.length ? ["", "## Put it online", "", ...what.deploy] : []),
    "",
    "Nothing is hosted by DLWAY: this folder is yours.",
    "",
  ].join("\n");
}
