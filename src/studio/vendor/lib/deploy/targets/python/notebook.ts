// The notebook: `model.ipynb`, for Colab, Kaggle and Jupyter. It finds the model next to it (or unzips the download), loads it on Keras, asks it something with a starting input,
// runs the self-test, and for a model that takes a row of values scores a small table. Every cell is plain Python over the runtime, so a person can change them.

import type { BuiltBundle } from "../../bundle/build";
import type { BundleFile } from "../../bundle/files";
import { textFile } from "../../bundle/files";
import type { PythonRuntimeFiles } from "../../bundle/runtimeFiles";
import { describeInput, describeOutput } from "../../runtime/describe";
import type { AppSpec } from "../../app/spec";
import { startingValue } from "../../app/defaults";
import type { ModelSignature, SignatureField } from "../../signature/types";
import { PYTHON_PINS } from "./pins";
import { assemble, modelFiles, pyFile, pythonBackend, requirements, runtimeFiles } from "./common";

interface Cell {
  id: string;
  cell_type: "markdown" | "code";
  metadata: Record<string, never>;
  source: string[];
  outputs?: never[];
  execution_count?: null;
}

const lines = (text: string): string[] => {
  const parts = text.replace(/\n+$/, "").split("\n");
  return parts.map((line, i) => (i < parts.length - 1 ? `${line}\n` : line));
};

let counter = 0;
const markdown = (text: string): Cell => ({ id: `cell-${++counter}`, cell_type: "markdown", metadata: {}, source: lines(text) });
const code = (text: string): Cell => ({ id: `cell-${++counter}`, cell_type: "code", metadata: {}, source: lines(text), outputs: [], execution_count: null });

/** A value as Python source. */
export function toPython(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(toPython).join(", ")}]`;
  if (typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).map(([k, v]) => `${JSON.stringify(k)}: ${toPython(v)}`).join(", ")}}`;
  return "None";
}

/** Something to put in a field the model needs and the data gave no starting value for, so that the example runs. */
const placeholderFor = (f: SignatureField): string | number => (f.type === "date" ? "2021-01-01" : f.type === "text" || f.type === "category" ? "" : 0);

/** The row a notebook asks a tabular model about: the page's first example, with the starting value for any field it leaves out. */
function startingRow(signature: ModelSignature, app: AppSpec): Record<string, unknown> {
  if (signature.input.kind !== "tabular") return {};
  const example = app.examples.find((e) => e.values)?.values ?? {};
  return Object.fromEntries(signature.input.fields.map((f) => [f.name, example[f.name] ?? startingValue(f) ?? (f.required ? placeholderFor(f) : null)]));
}

function example(signature: ModelSignature, app: AppSpec): { source: string; text: string } {
  const input = signature.input;
  switch (input.kind) {
    case "tabular":
      return { text: "Ask it about one row of values.", source: `row = ${toPython(startingRow(signature, app))}\nmodel.predict(row)` };
    case "text": {
      const sample = app.examples.find((e) => e.text)?.text ?? "hello world";
      return { text: "Ask it about a text.", source: `model.predict(${toPython(sample)})` };
    }
    case "image":
      return {
        text: "Ask it about a picture: a path to an image file, a PIL image or bytes.",
        source: [
          "import os",
          "from PIL import Image",
          "",
          "# Put a picture called photo.jpg next to this notebook. Until there is one, a made-up gradient is used so that the cell runs.",
          'picture = Image.open("photo.jpg") if os.path.exists("photo.jpg") else Image.linear_gradient("L").convert("RGB")',
          "model.predict(picture)",
        ].join("\n"),
      };
    default:
      return { text: "Ask it about a tensor of the right shape (here, all zeros).", source: `import numpy as np\n\nmodel.predict({"tensor": np.zeros(${toPython(input.kind === "tensor" ? input.shape : [1])}).tolist()})` };
  }
}

export function notebookJson(bundle: BuiltBundle): string {
  counter = 0;
  const { signature } = bundle.manifest;
  const app = bundle.app;
  const ask = example(signature, app);
  const needsPillow = signature.input.kind === "image";
  const backend = pythonBackend(bundle.manifest);
  const onnx = backend === "onnx";
  const cells: Cell[] = [
    markdown(
      [
        `# ${bundle.name}`,
        "",
        onnx ? "A model made with DLWAY, loaded and used from Python. It is an ONNX file, run by ONNX Runtime: no TensorFlow." : backend === "classical" ? "A classical model made with DLWAY, loaded and used from Python. It is scored in Python itself, with numpy." : "A model made with DLWAY, loaded and used from Python. It runs on Keras, from the layers and weights TensorFlow.js saved.",
        "",
        `- **Takes:** ${describeInput(signature.input)}`,
        ...signature.outputs.map((o) => `- **Gives:** ${describeOutput(o)}`),
        "",
        "Put this notebook in the folder with `dlway.json` and `model/` (or upload the zip you downloaded next to it, and the first cells unzip it).",
      ].join("\n"),
    ),
    code(
      (backend === "classical"
        ? ["# numpy is all this model needs, and notebooks have it."]
        : onnx
        ? [
            `# ONNX Runtime ${PYTHON_PINS.onnxruntime} runs the model. Nothing else is needed.`,
            "import importlib.util, subprocess, sys",
            "",
            "def pip(*packages):",
            '    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *packages])',
            "",
            'if importlib.util.find_spec("onnxruntime") is None:',
            `    pip("onnxruntime==${PYTHON_PINS.onnxruntime}")`,
          ]
        : [
            `# TensorFlow ${PYTHON_PINS.tensorflow} and tf-keras ${PYTHON_PINS.tfKeras} run the model (Keras 3 cannot read the layers TensorFlow.js writes).`,
            "# Colab and Kaggle have TensorFlow already: this adds what is missing, matching the TensorFlow that is there.",
            "import importlib.util, subprocess, sys",
            "",
            "def pip(*packages):",
            '    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *packages])',
            "",
            'if importlib.util.find_spec("tensorflow") is None:',
            `    pip("tensorflow==${PYTHON_PINS.tensorflow}")`,
            "import tensorflow as tf",
            'if importlib.util.find_spec("tf_keras") is None:',
            '    pip("tf-keras~=" + ".".join(tf.__version__.split(".")[:2]) + ".0")',
          ]
      )
        .concat(needsPillow ? ['if importlib.util.find_spec("PIL") is None:', '    pip("pillow")'] : [])
        .join("\n"),
    ),
    code(
      [
        "# Find the model: next to this notebook, or in a zip that was uploaded beside it.",
        "import glob, os, zipfile",
        "",
        'if not os.path.exists("dlway.json"):',
        '    for archive in glob.glob("*.zip"):',
        '        zipfile.ZipFile(archive).extractall(".")',
        '    folders = [os.path.dirname(path) for path in glob.glob("*/dlway.json")]',
        "    if folders:",
        "        os.chdir(folders[0])",
        'if not os.path.exists("dlway.json"):',
        '    raise SystemExit("dlway.json was not found. Put this notebook in the folder with dlway.json and model/.")',
        "sys.path.insert(0, os.getcwd())",
      ].join("\n"),
    ),
    code(["import dlway_runtime as runtime", "import selftest", "", "model = runtime.load()", 'print(model.name, "loaded.")'].join("\n")),
    markdown(ask.text),
    code(ask.source),
    markdown("Check that this copy answers the way DLWAY did. The bundle's test cases are sample inputs with the answers DLWAY got for them."),
    code(["report = selftest.check()", "print(selftest.explain(report))"].join("\n")),
  ];
  if (signature.input.kind === "tabular") {
    const row = startingRow(signature, app);
    cells.push(
      markdown("Score a table: a column for each field. Replace this table with yours, for example `table = pd.read_csv(\"your.csv\")`."),
      code(
        [
          "import pandas as pd",
          "from dlway_app import App",
          "",
          `table = pd.DataFrame([${toPython(row)}] * 3)`,
          "header, rows, failed = App.load().score_csv(model, table.to_csv(index=False))",
          'print(failed, "rows could not be scored")',
          "pd.DataFrame(rows, columns=header)",
        ].join("\n"),
      ),
    );
  }
  const notebook = {
    cells,
    metadata: { kernelspec: { display_name: "Python 3", language: "python", name: "python3" }, language_info: { name: "python" } },
    nbformat: 4,
    nbformat_minor: 5,
  };
  return `${JSON.stringify(notebook, null, 1)}\n`;
}

export function notebookFiles(bundle: BuiltBundle, runtime: PythonRuntimeFiles): BundleFile[] {
  return assemble(modelFiles(bundle), runtimeFiles(runtime), [
    textFile("model.ipynb", notebookJson(bundle), "application/x-ipynb+json"),
    pyFile("requirements.txt", requirements(bundle.manifest, [])),
  ]);
}
