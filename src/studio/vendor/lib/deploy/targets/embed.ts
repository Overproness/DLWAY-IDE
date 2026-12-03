// Putting a published model inside someone else's page: a web component, and an iframe that sizes itself. Both are text a person pastes,
// written with the model's address in it (or a placeholder before there is one).

import type { BundleManifest } from "../bundle/manifest";
import { escapeHtml } from "./html";
import { WIDGET_PATH } from "./webApp";

export const ADDRESS_PLACEHOLDER = "https://YOUR-SITE/";

/** A folder address with its trailing slash. */
export function folderAddress(url: string | undefined): string {
  const address = (url?.trim() || ADDRESS_PLACEHOLDER).replace(/#.*$/, "");
  return address.endsWith("/") ? address : `${address}/`;
}

/** `<dlway-model>`: the one script, then the element. */
export function widgetSnippet(url?: string): string {
  const address = folderAddress(url);
  return [`<script src="${escapeHtml(address)}${WIDGET_PATH}"></script>`, `<dlway-model src="${escapeHtml(address)}"></dlway-model>`].join("\n");
}

/** An iframe, and the few lines that make it as tall as the page inside it. A page that takes pictures asks the frame for the camera. */
export function iframeSnippet(manifest: BundleManifest, url?: string): string {
  const address = folderAddress(url);
  const camera = manifest.signature.input.kind === "image" || (manifest.signature.input.kind === "encoded" && manifest.signature.input.source === "image");
  return [
    `<iframe id="dlway-model" src="${escapeHtml(address)}" title="${escapeHtml(manifest.name)}" style="width:100%;height:520px;border:0" loading="lazy"${camera ? ' allow="camera"' : ""}></iframe>`,
    "<script>",
    '  window.addEventListener("message", function (event) {',
    '    var frame = document.getElementById("dlway-model");',
    '    if (event.source === frame.contentWindow && event.data && event.data.dlway === "resize") frame.style.height = event.data.height + "px";',
    "  });",
    "</script>",
  ].join("\n");
}

/** A page that shows both, for trying them from the folder itself. */
export function embedExamplePage(manifest: BundleManifest): string {
  const title = escapeHtml(manifest.name);
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}: embed examples</title>`,
    '<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;line-height:1.5}pre{background:#f1f5f9;padding:12px;overflow:auto;border-radius:8px}h2{margin-top:36px}</style>',
    "</head>",
    "<body>",
    `<h1>${title}</h1>`,
    "<p>Two ways to put this model in another page. Serve this folder (<code>npx serve .</code>) and open this file to try them; on your own site, replace the address.</p>",
    "<h2>As a web component</h2>",
    `<script src="${WIDGET_PATH}"></script>`,
    '<dlway-model src="./"></dlway-model>',
    "<p>Paste into your page:</p>",
    `<pre>${escapeHtml(widgetSnippet())}</pre>`,
    "<h2>In an iframe</h2>",
    iframeSnippet(manifest, "./"),
    "<p>Paste into your page:</p>",
    `<pre>${escapeHtml(iframeSnippet(manifest))}</pre>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
