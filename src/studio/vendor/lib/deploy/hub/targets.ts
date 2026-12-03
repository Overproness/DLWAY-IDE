// What a Hugging Face model's bundle is handed on as: the folder, the same page as one file, and the model as a Python app. Each is made from the one bundle, so they cannot
// disagree about which model, which task and which settings.

import { decodeText, textFile, type BundleFile } from "../bundle/files";
import type { TargetBuild, TargetId, TargetInfo } from "../targets";
import { headTags } from "../targets/head";
import { folderAddress } from "../targets/embed";
import { embedJson, embedScript, escapeHtml } from "../targets/html";
import { HUB_PYTHON_TARGETS, hubPythonFiles, hubPythonSupport } from "../targets/python/hub";
import { HUB_PAGE_PATH, HUB_WORKER_FILE, type HubBundle } from "./bundle";
import { hubTask, usesCamera, usesMicrophone } from "./tasks";

/** The targets a Hugging Face model can be handed on as. */
export const HUB_TARGETS: TargetInfo[] = [
  { id: "webApp", label: "Web app", blurb: "A site: the page, the worker and, if you chose, the model's files. Host the folder anywhere." },
  { id: "singleFile", label: "Single HTML file", blurb: "The same page as one file. Best for a model that is downloaded from the Hub, since the file then holds no weights." },
  ...HUB_PYTHON_TARGETS.map((t): TargetInfo => ({ id: t.id, label: t.label, blurb: t.id === "streamlit" ? "A Streamlit app around transformers' pipeline. You run it." : t.id === "gradio" ? "A Gradio app around transformers' pipeline. You run it." : "A REST API around transformers' pipeline. You run it." })),
];

export const HUB_TARGET_IDS: TargetId[] = HUB_TARGETS.map((t) => t.id);

/** Why a target cannot be made for this bundle, or null. */
export function hubTargetProblem(id: TargetId, bundle: HubBundle): string | null {
  if (id === "streamlit" || id === "gradio" || id === "api") {
    const support = hubPythonSupport(bundle.manifest.hub.task);
    if (!support.ok) return support.reason ?? "This task is not covered by the Python apps yet.";
    if (bundle.manifest.hub.weights === "bundle") return null;
  }
  return null;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** What goes inside a single file in place of a separate file. */
const NOT_CARRIED = new Set([HUB_PAGE_PATH, "index.html", "README.md", "sw.js", "manifest.webmanifest", "icon.svg"]);

/** The bundle's files as one HTML file: the page's script, the worker's code and the files the page reads, all inside it. */
export function singleFileHubHtml(bundle: HubBundle): string {
  const page = bundle.files.find((f) => f.path === HUB_PAGE_PATH);
  if (!page) throw new Error("The bundle has no page script to put in the file.");
  const text: Record<string, string> = {};
  const binary: Record<string, string> = {};
  for (const file of bundle.files) {
    if (NOT_CARRIED.has(file.path)) continue;
    if (file.contentType === "application/json" || file.contentType === "text/javascript") text[file.path] = decodeText(file);
    else binary[file.path] = base64(file.bytes);
  }
  return [
    "<!DOCTYPE html>",
    `<html lang="${bundle.app.page.language}">`,
    "<head>",
    ...headTags(bundle.app, { installable: false }),
    "<script>",
    embedScript(decodeText(page)),
    "</script>",
    "</head>",
    "<body>",
    '<div id="app"></div>',
    "<script>",
    `var files = ${embedJson(text)};`,
    `var binary = ${embedJson(binary)};`,
    "Object.keys(binary).forEach(function(path) { files[path] = DLWAYHub.bytesFromBase64(binary[path]); });",
    "DLWAYHub.mountHub(document.getElementById('app'), { files: files });",
    "</script>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

const totalBytes = (files: BundleFile[]) => files.reduce((sum, f) => sum + f.bytes.length, 0);

/** Builds one target. Throws when the bundle cannot be made into it, saying why. */
export function buildHubTarget(id: TargetId, bundle: HubBundle): TargetBuild {
  const { stem, files } = bundle;
  const problem = hubTargetProblem(id, bundle);
  if (problem) throw new Error(problem);
  switch (id) {
    case "webApp":
      return { id, files, downloadName: `${stem}.zip`, zipped: true, bytes: totalBytes(files) };
    case "singleFile": {
      const out = textFile(`${stem}.html`, singleFileHubHtml(bundle), "text/html");
      return { id, files: [out], downloadName: `${stem}.html`, zipped: false, bytes: out.bytes.length };
    }
    case "streamlit":
    case "gradio":
    case "api": {
      const { modelId, task, options } = bundle.manifest.hub;
      const out = hubPythonFiles(id, { modelId, task, options, translation: bundle.manifest.translation });
      return { id, files: out, downloadName: `${stem}-${id}.zip`, zipped: true, bytes: totalBytes(out) };
    }
    default:
      throw new Error(`A Hugging Face model cannot be handed on as ${id}.`);
  }
}

/** The worker's file, for a caller that needs to run it (the preview). */
export const hubWorkerFile = (bundle: HubBundle): BundleFile | undefined => bundle.files.find((f) => f.path === HUB_WORKER_FILE);

/** The task's name, for a page's title when the person gave none. */
export const hubTaskLabel = (bundle: HubBundle): string => hubTask(bundle.manifest.hub.task)?.label ?? bundle.manifest.hub.task;

/** An iframe for the page, and the few lines that make it as tall as the page inside it. A page that listens or looks asks the frame for the microphone or the camera. */
export function hubIframeSnippet(bundle: HubBundle, url?: string): string {
  const address = folderAddress(url);
  const task = hubTask(bundle.manifest.hub.task);
  const allowed = [task && usesCamera(task) ? "camera" : "", task && usesMicrophone(task) ? "microphone" : ""].filter(Boolean).join("; ");
  return [
    `<iframe id="dlway-model" src="${escapeHtml(address)}" title="${escapeHtml(bundle.name)}" style="width:100%;height:560px;border:0" loading="lazy"${allowed ? ` allow="${allowed}"` : ""}></iframe>`,
    "<script>",
    '  window.addEventListener("message", function (event) {',
    '    var frame = document.getElementById("dlway-model");',
    '    if (event.source === frame.contentWindow && event.data && event.data.dlway === "resize") frame.style.height = event.data.height + "px";',
    "  });",
    "</script>",
  ].join("\n");
}
