// The single-file web app: the page, the runtime and the model in one HTML file. It is the one form that works when it is
// double-clicked from disk or attached to an email, at the price of the model being a third larger (base64) and not cached
// on its own. Meant for small models; the folder is the form for everything else.

import { resolveAppSpec } from "../app/spec";
import { defaultAppSpec } from "../app/defaults";
import { decodeText, type BundleFile } from "../bundle/files";
import { MANIFEST_PATH, type BundleManifest } from "../bundle/manifest";
import { embedJson, embedScript } from "./html";
import { headTags } from "./head";
import { libraryOf, libraryTag } from "./library";
import { RUNTIME_PATH } from "./webApp";

/** Above this, a single file is a poor idea and the Studio says so. */
export const SINGLE_FILE_ADVISED_BYTES = 8 * 1024 * 1024;

/** What goes inside a single file in place of a separate file: the runtime, and the files the page is made from that are not the model's. */
const NOT_CARRIED = new Set([RUNTIME_PATH, "runtime/dlway-runtime.mjs", "runtime/dlway-widget.js", "index.html", "README.md", "sw.js", "manifest.webmanifest", "icon.svg"]);

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The bundle's files, less the page and the runtime (which the file carries as code), as one HTML file. */
export function singleFileHtml(name: string, files: BundleFile[]): string {
  const runtime = files.find((f) => f.path === RUNTIME_PATH);
  if (!runtime) throw new Error("The bundle has no runtime to put in the page.");
  const manifestFile = files.find((f) => f.path === MANIFEST_PATH);
  const appFile = files.find((f) => f.path === "app.json");
  const manifest = manifestFile ? (JSON.parse(decodeText(manifestFile)) as BundleManifest) : null;
  // The page is titled and described the way the app description says, whether or not the bundle came with one.
  const spec = manifest ? resolveAppSpec(appFile ? JSON.parse(decodeText(appFile)) : undefined, defaultAppSpec(manifest.signature, name)) : null;
  const text: Record<string, string> = {};
  const binary: Record<string, string> = {};
  for (const file of files) {
    if (NOT_CARRIED.has(file.path)) continue;
    if (file.contentType === "application/json") text[file.path] = decodeText(file);
    else binary[file.path] = base64(file.bytes);
  }
  return [
    "<!DOCTYPE html>",
    `<html lang="${spec?.page.language ?? "en"}">`,
    "<head>",
    ...(spec ? headTags(spec, { installable: false }) : ['<meta charset="UTF-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">', "<title></title>"]),
    libraryTag(libraryOf(manifest?.runtime)),
    "<script>",
    embedScript(decodeText(runtime)),
    "</script>",
    "</head>",
    "<body>",
    '<div id="app"></div>',
    "<script>",
    `var files = ${embedJson(text)};`,
    `var binary = ${embedJson(binary)};`,
    "Object.keys(binary).forEach(function(path) { files[path] = DLWAY.bytesFromBase64(binary[path]); });",
    "DLWAY.mountApp(document.getElementById('app'), { files: files });",
    "</script>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
