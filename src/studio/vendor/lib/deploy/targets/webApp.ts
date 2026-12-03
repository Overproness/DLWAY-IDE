// The web app target: the page that opens a bundle, and the README beside it. The page is the runtime's own shell
// (lib/deploy/runtime/shell.ts) mounted on the bundle's files and drawn from `app.json`, so every model gets a working page without
// configuring one.

import type { BundleRuntime } from "../bundle/manifest";
import type { AppSpec } from "../app/spec";
import type { BundleManifest } from "../bundle/manifest";
import { describeInput, describeOutput } from "../runtime/describe";
import { headTags } from "./head";
import { libraryOfManifest, libraryOf, libraryTag } from "./library";
import { REGISTER_SERVICE_WORKER } from "./offline";

export const RUNTIME_PATH = "runtime/dlway-runtime.js";
export const MODULE_RUNTIME_PATH = "runtime/dlway-runtime.mjs";
export const WIDGET_PATH = "runtime/dlway-widget.js";

/** `index.html` for a bundle served as a folder. `runtime` says which library runs the model (TF.js, unless it says ONNX). */
export function indexHtml(spec: AppSpec, runtime?: BundleRuntime): string {
  const offline = spec.offline;
  return [
    "<!DOCTYPE html>",
    `<html lang="${spec.page.language}">`,
    "<head>",
    ...headTags(spec, { installable: offline }),
    libraryTag(libraryOf(runtime)),
    `<script src="${RUNTIME_PATH}"></script>`,
    "</head>",
    "<body>",
    '<div id="app"></div>',
    "<script>",
    "DLWAY.mountApp(document.getElementById('app'));",
    ...(offline ? [REGISTER_SERVICE_WORKER] : []),
    "</script>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** A short README: what the model takes and gives, and how to host or use the folder. */
export function readme(manifest: BundleManifest, spec: AppSpec): string {
  const { signature } = manifest;
  const library = libraryOfManifest(manifest);
  const onnx = manifest.model.format === "onnx";
  const license = spec.card.license.trim();
  return [
    `# ${spec.page.title}`,
    "",
    "A model made with [DLWAY](https://dlway.org), with the page and the code to run it in a browser.",
    "",
    ...(spec.card.summary.trim() ? [spec.card.summary.trim(), ""] : []),
    "## What it takes and gives",
    "",
    `- **Takes:** ${describeInput(signature.input)}`,
    ...signature.outputs.map((o) => `- **Gives:** ${describeOutput(o)}`),
    ...(license ? [`- **Licence:** ${license}`] : []),
    "",
    "## Run it",
    "",
    "Put this folder on any static host (GitHub Pages, a Hugging Face static Space, Netlify, your own server), or serve it locally:",
    "",
    "```",
    "npx serve .",
    "```",
    "",
    "Open `index.html` from that address. A browser will not run it from a file on disk; for that, use the single-file page.",
    "The model runs on the visitor's device. Nothing they enter is sent anywhere.",
    ...(onnx ? ["The first visit downloads ONNX Runtime's engine (about 13 MB from jsDelivr, under a pinned version); the browser keeps it after that."] : []),
    ...(library.webgpu
      ? [
          `On a browser with WebGPU, the page also fetches ${library.webgpu.name} (${onnx ? "about 24 MB, in place of the 13 MB engine" : "about 320 KB"}, from jsDelivr under a pinned version and hash), runs the sample inputs in \`tests.json\` on it, and uses it if every answer matches. Anywhere else, or if one does not, the model runs on ${onnx ? "WebAssembly" : "WebGL"}. The page's details say which.`,
        ]
      : []),
    ...(spec.offline ? ["", "The page keeps itself in the browser after the first visit, so it works with no network, and a browser may offer to install it."] : []),
    "",
    "## Put it in another page",
    "",
    "```html",
    `<script src="https://YOUR-SITE/${WIDGET_PATH}"></script>`,
    '<dlway-model src="https://YOUR-SITE/"></dlway-model>',
    "```",
    "",
    "The host of this folder has to allow other sites to read its files (GitHub Pages does). An `<iframe src=\"https://YOUR-SITE/\">` needs nothing; the page tells the frame how tall it is.",
    "",
    "## Use it from your own code",
    "",
    "```html",
    ...(library.url ? [libraryTag(library)] : []),
    `<script src="${RUNTIME_PATH}"></script>`,
    "<script>",
    '  DLWAY.load("./").then(async (model) => {',
    "    const answer = await model.predict(/* your input */);",
    "    console.log(answer);",
    "  });",
    "</script>",
    "```",
    "",
    "## Files",
    "",
    "- `index.html` and `app.json`: the page, and what it shows. Edit `app.json` or the HTML and CSS as you like.",
    ...(manifest.model.format === "classical"
      ? [`- \`${manifest.model.url}\`: the model, as JSON (a ${manifest.model.algorithm.replace(/_/g, " ")}). The runtime scores it itself.`]
      : onnx
        ? [`- \`${manifest.model.url}\`: the model, as an ONNX file. Any ONNX runtime loads it without DLWAY (\`onnxruntime-web\` in a browser, \`onnxruntime\` in Python). This page runs it on ${library.name}.`]
        : ["- `model/model.json` and its `.bin` files: the model, in the standard TensorFlow.js format. `tf.loadLayersModel('model/model.json')` loads it without DLWAY."]),
    "- `dlway.json`: what the model takes and gives, and the hash of every file.",
    "- `tests.json`: sample inputs with the answers DLWAY got, which any copy must reproduce.",
    "- `runtime/`: the code that runs it.",
    "",
    "Anyone who can open this page can also download the model. Do not publish a model that must stay private.",
    "",
  ].join("\n");
}
