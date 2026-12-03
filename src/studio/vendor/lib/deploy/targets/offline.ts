// Making a web app work with no network after its first visit, and installable: a service worker that keeps the bundle's files (and
// the pinned TensorFlow.js) in the browser's cache, a web app manifest, and an icon. Only the folder form can have these: a service
// worker cannot be registered from a file opened from disk.

import { TFJS_URL } from "../pins";
import type { AppSpec } from "../app/spec";

export const SERVICE_WORKER_PATH = "sw.js";
export const WEB_MANIFEST_PATH = "manifest.webmanifest";
export const ICON_PATH = "icon.svg";

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A square in the page's accent colour with the first letter of its title: what an installed copy is called on a home screen. */
export function iconSvg(spec: AppSpec): string {
  const letter = escapeXml((Array.from(spec.page.title.trim())[0] ?? "M").toUpperCase());
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="${spec.look.accent}"/><text x="256" y="350" font-family="system-ui,sans-serif" font-size="280" font-weight="700" text-anchor="middle" fill="#ffffff">${letter}</text></svg>\n`;
}

export function webManifest(spec: AppSpec): string {
  return JSON.stringify(
    {
      name: spec.page.title,
      short_name: Array.from(spec.page.title).slice(0, 12).join(""),
      description: spec.page.tagline || undefined,
      start_url: "./",
      scope: "./",
      display: "standalone",
      background_color: "#ffffff",
      theme_color: spec.look.accent,
      icons: [{ src: ICON_PATH, sizes: "any", type: "image/svg+xml", purpose: "any" }],
    },
    null,
    2,
  );
}

/**
 * The service worker. `cacheKey` names the cache after the bundle's content, so a new release opens a new cache and the old one is dropped. `library` is what the page loads from a CDN:
 * its script, and for ONNX Runtime the engine files it fetches by itself. `whenFetched` are files only some visitors fetch (a WebGPU build, on a device with WebGPU): they are kept the
 * first time a visit fetches them, not downloaded by every visitor when the worker is installed.
 */
export function serviceWorker(cacheKey: string, paths: string[], library: string | string[] = TFJS_URL, whenFetched: string[] = []): string {
  return [
    "// Keeps this page and its model so that it works with no network after the first visit. Written by DLWAY.",
    `const CACHE = ${JSON.stringify(`dlway-${cacheKey}`)};`,
    `const FILES = ${JSON.stringify(["./", ...paths])};`,
    `const LIBRARY = ${JSON.stringify(Array.isArray(library) ? library : [library])};`,
    ...(whenFetched.length > 0 ? [`const WHEN_FETCHED = ${JSON.stringify(whenFetched)};`] : []),
    "self.addEventListener('install', (event) => {",
    "  event.waitUntil(",
    "    caches.open(CACHE).then(async (cache) => {",
    "      await cache.addAll(FILES.map((file) => new URL(file, self.registration.scope).href));",
    "      await Promise.all(LIBRARY.map((url) => cache.add(new Request(url, { mode: 'cors', credentials: 'omit' }))));",
    "    }).then(() => self.skipWaiting()),",
    "  );",
    "});",
    "self.addEventListener('activate', (event) => {",
    "  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith('dlway-') && key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));",
    "});",
    "self.addEventListener('fetch', (event) => {",
    "  if (event.request.method !== 'GET') return;",
    ...(whenFetched.length > 0
      ? [
          "  const keep = WHEN_FETCHED.includes(event.request.url);",
          "  event.respondWith(caches.match(event.request, { ignoreVary: true, ignoreSearch: true }).then((hit) => hit || fetch(event.request).then((response) => {",
          "    if (keep && response.ok) { const copy = response.clone(); event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy))); }",
          "    return response;",
          "  })));",
        ]
      : ["  event.respondWith(caches.match(event.request, { ignoreVary: true, ignoreSearch: true }).then((hit) => hit || fetch(event.request)));"]),
    "});",
    "",
  ].join("\n");
}

/** The lines that go at the end of the page's script to register the worker. */
export const REGISTER_SERVICE_WORKER = `if ('serviceWorker' in navigator) navigator.serviceWorker.register('${SERVICE_WORKER_PATH}').catch(function () {});`;
