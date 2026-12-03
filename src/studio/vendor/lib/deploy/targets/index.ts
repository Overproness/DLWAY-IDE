// The targets: what a built bundle is handed on as. Every target is made from the same bundle, so they cannot disagree about what the model
// takes, gives or answers. The folder (web app) is the bundle itself; the others are that bundle folded into one file, or with a few
// files added, or cut down to what a developer wants.

import { modelCardMarkdown, type CardFacts } from "../card";
import type { BuiltBundle } from "../bundle/build";
import { ONNX_PATH } from "../bundle/build";
import type { PythonRuntimeFiles } from "../bundle/runtimeFiles";
import { decodeText, textFile, type BundleFile } from "../bundle/files";
import { MANIFEST_PATH } from "../bundle/manifest";
import { embedExamplePage, iframeSnippet, widgetSnippet } from "./embed";
import { libraryOfManifest } from "./library";
import { isPythonTarget, PYTHON_TARGETS, pythonTargetFiles, type PythonTargetId } from "./python";
import { singleFileHtml } from "./singleFile";
import { snippets } from "./snippets";
import { typeDeclarations } from "./types";
import { MODULE_RUNTIME_PATH, RUNTIME_PATH } from "./webApp";

export type WebTargetId = "webApp" | "singleFile" | "widget" | "module" | "modelFiles";
export type TargetId = WebTargetId | PythonTargetId;

export interface TargetInfo<Id extends string = TargetId> {
  id: Id;
  label: string;
  blurb: string;
}

export const TARGETS: TargetInfo<WebTargetId>[] = [
  { id: "webApp", label: "Web app", blurb: "A site: the page, the runtime and the model as files. Host the folder anywhere." },
  { id: "singleFile", label: "Single HTML file", blurb: "The same page as one file. Opens from disk or an email. Best for small models." },
  { id: "widget", label: "Widget", blurb: "<dlway-model src=\"…\"> for your own page, and an iframe that sizes itself." },
  { id: "module", label: "JavaScript module", blurb: "predict() with types, and snippets for plain JavaScript, React, Vue and Svelte." },
  { id: "modelFiles", label: "Model files", blurb: "The TensorFlow.js files with a model card, and the model as an ONNX file where it can be exported." },
];

/** Every target a deployment can build: the web ones, which run in a browser, and the Python ones, which run on Keras. */
export const ALL_TARGETS: TargetInfo[] = [...TARGETS, ...PYTHON_TARGETS];

export interface TargetBuild {
  id: TargetId;
  /** The files, by their path inside the download. */
  files: BundleFile[];
  /** What the download is called: a .zip, or the .html itself for the single file. */
  downloadName: string;
  /** The files go in a zip. False for the single file, which is downloaded as it is. */
  zipped: boolean;
  bytes: number;
}

const totalBytes = (files: BundleFile[]) => files.reduce((sum, f) => sum + f.bytes.length, 0);
const byPath = (files: BundleFile[], ...paths: string[]) => files.filter((f) => paths.includes(f.path));
const modelPaths = (files: BundleFile[]) => files.filter((f) => f.path.startsWith("model/"));

function moduleReadme(bundle: BuiltBundle): string {
  const lines = [`# ${bundle.name} as a JavaScript module`, "", "Serve this folder (or put it on any static host) and load the model from it.", ""];
  for (const snippet of snippets(bundle.manifest)) lines.push(`## ${snippet.label}`, "", "```" + snippet.language, snippet.code.trimEnd(), "```", "");
  lines.push(
    "## Files",
    "",
    "- `dlway-model.d.ts`: the types of `predict()`, written from what the model takes and gives.",
    libraryOfManifest(bundle.manifest).id === "none" ? "- `runtime/dlway-runtime.mjs`: the runtime as an ES module. It scores the model itself: nothing else to install." : `- \`runtime/dlway-runtime.mjs\`: the runtime as an ES module. It takes the ${libraryOfManifest(bundle.manifest).name} you import (\`npm install ${libraryOfManifest(bundle.manifest).npm}\`).`,
    "- `model/`, `dlway.json`, `tests.json`: the model, what it takes and gives, and sample inputs with the answers the Studio got. `await model.runTests()` checks that this copy answers the same.",
    "",
  );
  return lines.join("\n");
}

function modelFilesReadme(bundle: BuiltBundle, withOnnx = false): string {
  const onnxOnly = bundle.manifest.model.format === "onnx";
  if (bundle.manifest.model.format === "classical") {
    return [`# ${bundle.name}: model files`, "", `The model as DLWAY saves a classical model (\`${bundle.manifest.model.url}\`): JSON with the columns it reads, how it reads them and its fitted numbers. The runtime in a web app target scores it; so can your own code.`, "", "`dlway.json` says what the model takes and gives, with the hash of every file. `MODEL_CARD.md` says what it is for and where it falls short.", ""].join("\n");
  }
  return [
    `# ${bundle.name}: model files`,
    "",
    ...(onnxOnly
      ? ["A model as an ONNX file, with its model card. Load it without any other file from DLWAY:", "", "```js", 'import * as ort from "onnxruntime-web";', `const session = await ort.InferenceSession.create(await (await fetch("${bundle.manifest.model.url}")).arrayBuffer());`, "```", "", "```python", "import onnxruntime", `session = onnxruntime.InferenceSession("${bundle.manifest.model.url}")`, "```", ""]
      : [
          "A model in the standard TensorFlow.js layers format, with its model card. Load it without any other file from DLWAY:",
          "",
          "```js",
          'import * as tf from "@tensorflow/tfjs";',
          'const model = await tf.loadLayersModel("model/model.json");',
          "```",
          "",
          ...(withOnnx
            ? [
                `The same model is also an ONNX file (\`${ONNX_PATH}\`). DLWAY wrote it from the same layers and weights, and checked that ONNX Runtime Web gives TensorFlow.js's numbers on the bundle's sample inputs and on others before offering it:`,
                "",
                "```js",
                'import * as ort from "onnxruntime-web";',
                `const session = await ort.InferenceSession.create(await (await fetch("${ONNX_PATH}")).arrayBuffer());`,
                "```",
                "",
                "```python",
                "import onnxruntime",
                `session = onnxruntime.InferenceSession("${ONNX_PATH}")`,
                "```",
                "",
              ]
            : []),
        ]),
    "`dlway.json` says what the model takes and gives, with the hash of every file. `MODEL_CARD.md` says what it is for and where it falls short.",
    "",
  ].join("\n");
}

/** The other forms of a bundle that some targets are made from instead of it. */
export interface TargetVariants {
  /** The ONNX form of the bundle: the Python targets are made from it, so their apps run on ONNX Runtime and need no TensorFlow. */
  python?: BuiltBundle | null;
  /** The model as an ONNX file, for the Model files target to carry beside the TensorFlow.js files. */
  onnxFile?: BundleFile | null;
}

/** Builds one target from a bundle. The Python targets need the Python runtime, which is read apart from the web runtime (loadPythonRuntime). */
export function buildTarget(id: TargetId, bundle: BuiltBundle, facts: CardFacts = {}, python?: PythonRuntimeFiles, variants: TargetVariants = {}): TargetBuild {
  const { stem, files } = bundle;
  if (isPythonTarget(id)) {
    if (!python) throw new Error("The Python runtime has not been loaded.");
    const out = pythonTargetFiles(id, variants.python ?? bundle, python);
    return { id, files: out, downloadName: `${stem}-${id}.zip`, zipped: true, bytes: totalBytes(out) };
  }
  switch (id) {
    case "webApp":
      return { id, files, downloadName: `${stem}.zip`, zipped: true, bytes: totalBytes(files) };
    case "singleFile": {
      const page = textFile(`${stem}.html`, singleFileHtml(bundle.name, files), "text/html");
      return { id, files: [page], downloadName: `${stem}.html`, zipped: false, bytes: page.bytes.length };
    }
    case "widget": {
      const out = [...files, textFile("embed.html", embedExamplePage(bundle.manifest), "text/html")];
      return { id, files: out, downloadName: `${stem}-widget.zip`, zipped: true, bytes: totalBytes(out) };
    }
    case "module": {
      const out = [
        ...byPath(files, MANIFEST_PATH, "tests.json", MODULE_RUNTIME_PATH, RUNTIME_PATH),
        ...modelPaths(files),
        textFile("dlway-model.d.ts", typeDeclarations(bundle.manifest), "text/plain"),
        textFile("README.md", moduleReadme(bundle), "text/markdown"),
      ].sort((a, b) => (a.path < b.path ? -1 : 1));
      return { id, files: out, downloadName: `${stem}-module.zip`, zipped: true, bytes: totalBytes(out) };
    }
    case "modelFiles": {
      const onnx = variants.onnxFile && bundle.manifest.model.format !== "onnx" ? variants.onnxFile : null;
      const out = [
        ...byPath(files, MANIFEST_PATH),
        ...modelPaths(files),
        ...(onnx ? [onnx] : []),
        textFile("MODEL_CARD.md", modelCardMarkdown(bundle.manifest, bundle.app, facts), "text/markdown"),
        textFile("README.md", modelFilesReadme(bundle, !!onnx), "text/markdown"),
      ].sort((a, b) => (a.path < b.path ? -1 : 1));
      return { id, files: out, downloadName: `${stem}-model.zip`, zipped: true, bytes: totalBytes(out) };
    }
  }
}

/** The text of one generated file, for reading in place. */
export function fileText(files: BundleFile[], path: string): string | null {
  const file = files.find((f) => f.path === path);
  return file ? decodeText(file) : null;
}

export { iframeSnippet, widgetSnippet };
