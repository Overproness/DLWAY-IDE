// Building a bundle for a Hugging Face model: the page that asks for what the task needs, the worker that runs the model, the description of both, and, if the person
// chose to, the model's own files. Like a trained model's bundle it is a list of files with a manifest that names each by hash, built the same way every time from the same
// inputs, so an identical rebuild is recognised by its hash.

import { resolveAppSpec, APP_PATH, type AppSpec } from "../app/spec";
import type { BuiltBundle } from "../bundle/build";
import { asMemoryFiles, jsonFile, sha256, textFile, type BundleFile } from "../bundle/files";
import type { RuntimeFiles } from "../bundle/runtimeFiles";
import { TRANSFORMERS_URL, TRANSFORMERS_VERSION } from "../pins";
import { headTags } from "../targets/head";
import { escapeHtml, safeFileName } from "../targets/html";
import { ICON_PATH, REGISTER_SERVICE_WORKER, SERVICE_WORKER_PATH, WEB_MANIFEST_PATH, iconSvg, serviceWorker, webManifest } from "../targets/offline";
import { defaultHubAppSpec } from "./app";
import { downloadBytes, type HubFacts } from "./facts";
import { translationFamily, hearsManyLanguages } from "./languages";
import { HUB_FORMAT_VERSION, HUB_MANIFEST_PATH, HUB_MODEL_DIR, resolveHubStrings, type HubManifest, type HubSource } from "./source";
import { hubTask } from "./tasks";

export const HUB_PAGE_PATH = "runtime/dlway-hub.js";
export const HUB_WORKER_FILE = "runtime/dlway-hub-worker.js";

export interface BuildHubBundleInput {
  source: HubSource;
  /** What the bundle is called. */
  name: string;
  /** What the web app shows. Whatever it leaves out is the starting page for the task. */
  app?: unknown;
  runtime: RuntimeFiles;
  /** What the Hub said about the model, when it could be asked. */
  facts: HubFacts | null;
  /** The model's own files, at their path inside the bundle (`model/<id>/…`), when the weights travel with the page. */
  weights?: BundleFile[];
  /** The person's wording for the words only a Hub page has. */
  strings?: unknown;
}

export interface HubBundle {
  kind: "hub";
  name: string;
  stem: string;
  app: AppSpec;
  manifest: HubManifest;
  /** Every file, `hub.json` included, in path order. */
  files: BundleFile[];
  /** "sha256-<hex>" of `hub.json`. It names every file by hash, so it names the bundle. */
  hash: string;
}

/** A bundle of either kind: a model trained here, or a Hugging Face model. */
export type AnyBundle = BuiltBundle | HubBundle;

export const isHubBundle = (bundle: AnyBundle | null | undefined): bundle is HubBundle => !!bundle && "kind" in bundle && bundle.kind === "hub";

/** `index.html` for a Hub page served as a folder. */
export function hubIndexHtml(spec: AppSpec): string {
  return [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtml(spec.page.language)}">`,
    "<head>",
    ...headTags(spec, { installable: spec.offline }),
    `<script src="${HUB_PAGE_PATH}"></script>`,
    "</head>",
    "<body>",
    '<div id="app"></div>',
    "<script>",
    "DLWAYHub.mountHub(document.getElementById('app'));",
    ...(spec.offline ? [REGISTER_SERVICE_WORKER] : []),
    "</script>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function readme(manifest: HubManifest, spec: AppSpec): string {
  const { hub } = manifest;
  const task = hubTask(hub.task);
  const license = spec.card.license.trim();
  return [
    `# ${spec.page.title}`,
    "",
    `A page that runs the Hugging Face model [${hub.modelId}](https://huggingface.co/${hub.modelId}) in the visitor's browser, made with [DLWAY](https://dlway.org).`,
    "",
    "## What it does",
    "",
    `- **Task:** ${task?.label ?? hub.task}. ${task?.blurb ?? ""}`,
    `- **Model:** ${hub.modelId}${hub.revision ? ` at commit ${hub.revision.slice(0, 7)}` : ""}`,
    `- **Runs with:** transformers.js ${manifest.runtime.library.version}, in a web worker, on WebGPU where the visitor's device has it and the model's files suit it, and on WebAssembly otherwise`,
    `- **Precision:** ${hub.dtype.cpu} on the processor, ${hub.dtype.gpu} on the graphics chip`,
    `- **Weights:** ${hub.weights === "bundle" ? "part of this folder (model/), so the page does not depend on the Hugging Face Hub" : "downloaded from the Hugging Face Hub the first time the page is opened, and kept by the browser"}`,
    ...(license ? [`- **Licence of the model:** ${license}`] : []),
    "",
    "## Run it",
    "",
    "Put this folder on any static host (GitHub Pages, a Hugging Face static Space, Netlify, your own server), or serve it locally:",
    "",
    "```",
    "npx serve .",
    "```",
    "",
    "Open `index.html` from that address. A browser will not start the worker from a file on disk; for that, use the single-file page.",
    "What a visitor enters stays on their device. The model's files are downloaded from the Hub (or from this folder, if the weights are part of it).",
    ...(spec.offline ? ["", "The page keeps itself in the browser after the first visit, and a browser may offer to install it."] : []),
    "",
    "## Files",
    "",
    "- `index.html` and `app.json`: the page, and what it shows. Edit `app.json` or the HTML and CSS as you like.",
    "- `hub.json`: which model and task the page is for, the settings, and the hash of every file.",
    "- `runtime/dlway-hub.js` and `runtime/dlway-hub-worker.js`: the page's code, and the worker that loads transformers.js and runs the model.",
    ...(hub.weights === "bundle" ? ["- `model/`: the model's files, in the layout transformers.js reads."] : []),
    "",
  ].join("\n");
}

/** The manifest's picture of what the Hub said, for the page's details. */
function modelFacts(facts: HubFacts | null): HubManifest["model"] {
  return { license: facts?.license ?? null, gated: !!facts && facts.gated !== false, pipelineTag: facts?.pipelineTag ?? null };
}

export function manifestOf(input: BuildHubBundleInput, files: BundleFile[], hashes: string[]): HubManifest {
  const { source, facts } = input;
  const weights = (input.weights ?? []).reduce((n, f) => n + f.bytes.length, 0);
  const dtype = source.device === "webgpu" ? source.dtype.gpu : source.dtype.cpu;
  return {
    formatVersion: HUB_FORMAT_VERSION,
    kind: "dlway-hub-bundle",
    name: input.name,
    hub: source,
    model: modelFacts(facts),
    runtime: { version: input.runtime.version, library: { name: "@huggingface/transformers", version: TRANSFORMERS_VERSION, url: TRANSFORMERS_URL } },
    download: { bytes: source.weights === "bundle" ? weights : facts ? downloadBytes(facts, dtype) : null },
    translation: source.task === "translation" ? translationFamily(source.modelId, facts?.modelType) : null,
    speech: { manyLanguages: source.task === "automatic-speech-recognition" && hearsManyLanguages(source.modelId, facts?.modelType) },
    strings: resolveHubStrings(input.strings),
    files: files.map((file, i) => ({ path: file.path, size: file.bytes.length, hash: hashes[i] })),
  };
}

/** Builds the bundle. Nothing here needs the network: the model is not loaded, so a build is quick and the same whether or not the Hub can be reached. */
export async function buildHubBundle(input: BuildHubBundleInput): Promise<HubBundle> {
  const { source } = input;
  const name = input.name.trim() || source.modelId;
  const base = defaultHubAppSpec(source, name, input.facts?.license ?? "");
  const app = resolveAppSpec(input.app, base);
  const weights = input.weights ?? [];
  const body: BundleFile[] = [textFile("index.html", hubIndexHtml(app), "text/html"), jsonFile(APP_PATH, app, true), ...input.runtime.files, ...weights];
  if (app.offline) {
    // The worker is named after what it keeps, so a new release opens a new cache and the old one is dropped. A model's own files are not kept here: they are large, and the browser keeps them itself.
    body.push(textFile(ICON_PATH, iconSvg(app), "image/svg+xml"), textFile(WEB_MANIFEST_PATH, webManifest(app), "application/manifest+json"));
    const small = body.filter((f) => !f.path.startsWith(HUB_MODEL_DIR));
    const key = (await sha256(new TextEncoder().encode([...(await Promise.all(small.map((f) => sha256(f.bytes)))), input.runtime.version].join("|")))).slice("sha256-".length, "sha256-".length + 12);
    body.push(textFile(SERVICE_WORKER_PATH, serviceWorker(key, [...small.map((f) => f.path), HUB_MANIFEST_PATH], TRANSFORMERS_URL), "text/javascript"));
  }
  const draft = manifestOf({ ...input, name }, body, await Promise.all(body.map((f) => sha256(f.bytes))));
  body.push(textFile("README.md", readme(draft, app), "text/markdown"));

  const sorted = body.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = manifestOf({ ...input, name }, sorted, await Promise.all(sorted.map((f) => sha256(f.bytes))));
  const manifestFile = jsonFile(HUB_MANIFEST_PATH, manifest, true);
  return { kind: "hub", name, stem: safeFileName(name), app, manifest, files: [manifestFile, ...sorted], hash: await sha256(manifestFile.bytes) };
}

/** The bundle's files as the in-memory source the page reads, for the Studio's preview. */
export const memoryFilesOf = (bundle: HubBundle): Record<string, Uint8Array> => asMemoryFiles(bundle.files);
