// The site's one service worker, public/sw.js (trust_and_gpu_plan.md, W4). It has two jobs, both off until someone asks for them:
//   - keeping Python or the Studio's libraries for offline use (lib/pipelines/code/pythonOffline.ts, Settings > Compute > Packs);
//   - opening the Studio without a connection, when the person switches that on in Settings > Compute (lib/offlineSession.ts). Only then
//     is the worker registered with ?app=1, which makes it keep the Studio's own files.
// Every caller registers the same address for the current choice, so one job never replaces the other. Opening without a connection
// is offered in production builds only (or a development server started with NEXT_PUBLIC_DLWAY_OFFLINE_DEV=1): development files change
// under one name, so a kept copy would go stale.

import { offlineStudioChosen } from "@/lib/offlineSession";

export const SITE_WORKER_PATH = "/sw.js";
const APP_CACHES = ["dlway-shell-v1", "dlway-static-v1", "dlway-files-v1"];
const KEEPING_CACHES = ["dlway-python-v1", "dlway-runtime-v1"];

/** Whether this build can keep the Studio for opening without a connection. */
export const offlineStudioAvailable = (): boolean => process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_DLWAY_OFFLINE_DEV === "1";

/** Whether the Studio is kept for opening without a connection: available in this build, and switched on in this browser. */
export const offlineStudioOn = (): boolean => offlineStudioAvailable() && offlineStudioChosen();

/** The address to register: the same one from every caller, so a registration is never swapped for a different mode. */
export const siteWorkerUrl = (): string => (offlineStudioOn() ? `${SITE_WORKER_PATH}?app=1` : SITE_WORKER_PATH);

/** Whether a registered worker's script is this site's worker (in either mode). */
export function isSiteWorker(scriptURL: string | undefined | null): boolean {
  if (!scriptURL) return false;
  try {
    return new URL(scriptURL, "https://dlway.invalid").pathname === SITE_WORKER_PATH;
  } catch {
    return false;
  }
}

const supported = (): boolean => typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof window !== "undefined" && window.isSecureContext;

/** Puts the site's worker in the state the person chose, each time the Studio opens and when the choice changes. Switched on: the
 *  worker keeps the Studio. Switched off (the default): nothing is registered for it, and a worker that was keeping the Studio is turned
 *  back into one that keeps only what was asked for (Python, the libraries), or removed with what it kept when nothing else was asked for. */
export async function syncSiteWorker(): Promise<void> {
  if (!supported()) return;
  if (offlineStudioOn()) {
    await registerSiteWorker();
    return;
  }
  try {
    const keeping = typeof caches !== "undefined" && (await Promise.all(KEEPING_CACHES.map((name) => caches.has(name)))).some(Boolean);
    for (const registration of await navigator.serviceWorker.getRegistrations()) {
      const workers = [registration.active, registration.waiting, registration.installing];
      if (!workers.some((worker) => isSiteWorker(worker?.scriptURL) && worker?.scriptURL.includes("app=1"))) continue;
      // The worker in its other mode drops what it kept for the Studio when it takes over (public/sw.js, "activate").
      if (keeping) await navigator.serviceWorker.register(SITE_WORKER_PATH);
      else await registration.unregister();
    }
    if (typeof caches !== "undefined") for (const name of APP_CACHES) await caches.delete(name);
  } catch {
    // Nothing kept, or nothing to remove.
  }
}

/** Registers the site's worker to keep the Studio, and asks it to keep this Studio page and the files the page has loaded: on the
 *  first visit they arrived before the worker was in charge. Does nothing unless opening without a connection is switched on. */
export async function registerSiteWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!supported() || !offlineStudioOn()) return null;
  try {
    const registration = await navigator.serviceWorker.register(siteWorkerUrl());
    const ready = await navigator.serviceWorker.ready;
    const files = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.startsWith(window.location.origin + "/"))
      .map((name) => name.slice(window.location.origin.length));
    ready.active?.postMessage({ type: "keep-studio", page: window.location.pathname, files: [...new Set(files)] });
    return registration;
  } catch {
    return null;
  }
}

/** ?sw=off: drops every DLWAY service worker and what they kept on this browser (a way out if a worker ever misbehaves). */
export async function disableSiteWorker(): Promise<void> {
  if (!supported()) return;
  for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  if (typeof caches !== "undefined") for (const name of await caches.keys()) if (name.startsWith("dlway-")) await caches.delete(name);
}
