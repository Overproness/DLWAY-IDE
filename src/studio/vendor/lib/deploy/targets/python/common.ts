// What every Python target has in common: the files that make a model runnable in Python (the model, what it takes and gives, its tests and the runtime that reads
// them), the requirements, and the small helpers the generators write Python source with. The apps themselves are thin: they read `app.json` and the signature, so
// the same words, controls and answers as the web page come out of the same files.

import type { BuiltBundle } from "../../bundle/build";
import { textFile, type BundleFile } from "../../bundle/files";
import type { PythonRuntimeFiles } from "../../bundle/runtimeFiles";
import type { BundleManifest } from "../../bundle/manifest";
import type { ModelSignature, SignatureField } from "../../signature/types";
import { PYTHON_PINS } from "./pins";

export type PythonTargetId = "streamlit" | "gradio" | "api" | "notebook";

export interface PythonTargetInfo {
  id: PythonTargetId;
  label: string;
  blurb: string;
  /** The file a person runs, in their words. */
  entry: string;
}

export const PYTHON_TARGETS: PythonTargetInfo[] = [
  { id: "streamlit", label: "Streamlit app", blurb: "streamlit_app.py: a form from the signature, the answer with bars, a CSV tab. Runs the model on ONNX Runtime, or on Keras when it cannot be exported; a classical model is scored in Python itself.", entry: "streamlit_app.py" },
  { id: "gradio", label: "Gradio app", blurb: "app.py: an interface with the same inputs and examples. Runs the model on ONNX Runtime, or on Keras when it cannot be exported; a classical model is scored in Python itself.", entry: "app.py" },
  { id: "api", label: "REST API", blurb: "FastAPI with POST /predict, /predict/batch, GET /signature and /healthz, request types from the signature, and a Dockerfile.", entry: "api.py" },
  { id: "notebook", label: "Notebook", blurb: "An .ipynb that loads the model and predicts, for Colab and Kaggle.", entry: "model.ipynb" },
];

export interface PythonSupport {
  ok: boolean;
  /** Why not, in a sentence, and what to use instead. */
  reason?: string;
}

/** Whether a model can run in the Python targets. The runtime reads the same inputs the page does, except those that need a Hugging Face encoder. */
export function pythonSupport(signature: ModelSignature): PythonSupport {
  switch (signature.input.kind) {
    case "encoded":
      return { ok: false, reason: "This model reads text or pictures through a Hugging Face encoder, which the Python apps do not run yet. The web app and the JavaScript module do." };
    case "audio":
      return { ok: false, reason: "Audio input is not supported yet." };
    default:
      return { ok: true };
  }
}

/** The bundle's files that a Python app needs: what the model takes and gives, the model itself, its sample inputs and the page's description. */
export function modelFiles(bundle: BuiltBundle): BundleFile[] {
  return bundle.files.filter((f) => f.path === "dlway.json" || f.path === "app.json" || f.path === "tests.json" || f.path.startsWith("model/"));
}

/** The runtime files, with the paths they have in the app's folder. */
export function runtimeFiles(runtime: PythonRuntimeFiles): BundleFile[] {
  return runtime.files;
}

/** What runs the model in a Python app: ONNX Runtime for a bundle with an ONNX file (no TensorFlow), Keras for TensorFlow.js layers, and DLWAY's own port of the scorer for a classical model. */
export const pythonBackend = (manifest: BundleManifest): "onnx" | "keras" | "classical" => (manifest.model.format === "onnx" ? "onnx" : manifest.model.format === "classical" ? "classical" : "keras");

export function requirements(manifest: BundleManifest, extra: string[]): string {
  const { signature } = manifest;
  const backend = pythonBackend(manifest);
  const lines = backend === "classical" ? [`numpy${PYTHON_PINS.numpy}`] : backend === "onnx" ? [`onnxruntime==${PYTHON_PINS.onnxruntime}`, `numpy${PYTHON_PINS.numpy}`] : [`tensorflow==${PYTHON_PINS.tensorflow}`, `tf-keras==${PYTHON_PINS.tfKeras}`, `numpy${PYTHON_PINS.numpy}`];
  if (signature.input.kind === "image") lines.push(`pillow${PYTHON_PINS.pillow}`);
  lines.push(...extra);
  return `${lines.join("\n")}\n`;
}

/** The file list a Python target ends with, in a stable order. */
export function assemble(...groups: BundleFile[][]): BundleFile[] {
  const byPath = new Map<string, BundleFile>();
  for (const group of groups) for (const file of group) byPath.set(file.path, file);
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export const pyFile = (path: string, text: string) => textFile(path, text, "text/x-python");

const PYTHON_KEYWORDS = new Set(["False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield", "match", "case", "type", "print"]);

/** A name that is a valid Python identifier, made from a column name, and not one of `used`. */
export function pyIdent(name: string, used: Set<string>): string {
  let ident = name
    .normalize("NFKD")
    .replace(/[^\x00-\x7f]/g, "")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  if (ident === "" || /^[0-9]/.test(ident)) ident = `f_${ident}`;
  if (PYTHON_KEYWORDS.has(ident) || ident.startsWith("model_") || ident === "self") ident = `${ident}_`;
  let candidate = ident;
  for (let n = 2; used.has(candidate); n++) candidate = `${ident}_${n}`;
  used.add(candidate);
  return candidate;
}

/** A string as a Python literal. JSON's escapes are Python's. */
export const pyString = (text: string): string => JSON.stringify(text);

/** A value as a Python literal: True and False, not true and false. */
export function pyLiteral(value: string | number | boolean): string {
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  return pyString(value);
}

/** The Python type a field is asked for as, in an API's request model. */
export function pyType(field: SignatureField): string {
  if (field.type === "boolean") return "bool";
  if (field.type === "integer") return "int";
  if (field.type === "number") return "float";
  return "str";
}

/** A Dockerfile that installs the requirements and runs `command`. */
export function dockerfile(command: string[], port: number): string {
  return [
    "FROM python:3.12-slim",
    "WORKDIR /app",
    "COPY requirements.txt .",
    "RUN pip install --no-cache-dir -r requirements.txt",
    "COPY . .",
    `EXPOSE ${port}`,
    `CMD [${command.map((c) => JSON.stringify(c)).join(", ")}]`,
    "",
  ].join("\n");
}
