// Keeping Python for offline use. A Python step downloads the Pyodide runtime (about 10 MB) and its packages from a CDN on the first
// run of every session. "Keep for offline use" turns on keeping in the site's service worker (public/sw.js, which imports
// public/dlway-python-cache-sw.js) that keeps a copy
// of those files — and of any PyPI wheel a pinned package needs — on this device, and answers for them from then on: the Python
// runtime and the packages the step lists then start with no network. Only what a run really fetched is kept, so the step is run
// once (online) to fill the copy.

import { isSiteWorker, SITE_WORKER_PATH, siteWorkerUrl } from "@/lib/net/serviceWorker";

/** The worker that keeps the copy: the site's own (lib/net/serviceWorker.ts). */
export const PYTHON_SW_URL = SITE_WORKER_PATH;
export const PYTHON_CACHE = "dlway-python-v1";
/** The Studio's own libraries, kept from Settings > Packs (lib/net/runtimeOffline.ts). The same worker serves them. */
export const RUNTIME_CACHE = "dlway-runtime-v1";

export interface SavedPython {
  files: number;
  bytes: number;
}

/** Whether this browser can keep an offline copy (it needs service workers and Cache Storage, which need a secure page). */
export function pythonOfflineSupported(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof caches !== "undefined";
}

/** What is kept on this device now. */
export async function savedPython(): Promise<SavedPython> {
  if (typeof caches === "undefined") return { files: 0, bytes: 0 };
  try {
    if (!(await caches.has(PYTHON_CACHE))) return { files: 0, bytes: 0 };
    const cache = await caches.open(PYTHON_CACHE);
    const keys = await cache.keys();
    let bytes = 0;
    for (const key of keys) {
      const response = await cache.match(key);
      bytes += response ? (await response.blob()).size : 0;
    }
    return { files: keys.length, bytes };
  } catch {
    return { files: 0, bytes: 0 };
  }
}

/** Whether the worker that keeps the copy is registered on this page. */
export async function pythonOfflineRegistered(): Promise<boolean> {
  if (!pythonOfflineSupported()) return false;
  try {
    return (await navigator.serviceWorker.getRegistrations()).some((r) => [r.active, r.waiting, r.installing].some((worker) => isSiteWorker(worker?.scriptURL)));
  } catch {
    return false;
  }
}

/** Registers the keeping worker, waits until it answers for this page, then runs `warm` — a Python run that loads the runtime and the
 *  step's packages, which is what fills the copy. Resolves to what is kept afterwards. */
export async function keepPythonOffline(warm: () => Promise<void>): Promise<SavedPython> {
  await serveKeptPython();
  // The copy's existence is the switch the worker reads: it keeps Python's files only while it exists.
  await caches.open(PYTHON_CACHE);
  await warm();
  return savedPython();
}

/** Registers the worker that answers for the kept files, and waits until it answers for this page. A copy that came from a pack needs this as much as one kept here:
 *  without the worker the next run would still go to the network. */
export async function serveKeptPython(): Promise<void> {
  if (!pythonOfflineSupported()) throw new Error("This browser can't keep an offline copy (it needs service workers, which only work on a secure page).");
  await navigator.serviceWorker.register(siteWorkerUrl());
  await navigator.serviceWorker.ready;
  // The worker takes over this page as soon as it is active; a page that opened before it existed hears about it a moment later.
  if (!navigator.serviceWorker.controller) {
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      navigator.serviceWorker.addEventListener("controllerchange", done, { once: true });
      setTimeout(done, 4000);
    });
  }
}

/** Stops keeping a copy: deletes what was kept, and unregisters the worker unless it still has work: the kept libraries, or keeping the
 *  Studio itself for offline use (registered with app=1). */
export async function removeOfflinePython(): Promise<void> {
  const serving = typeof caches !== "undefined" && (await caches.has(RUNTIME_CACHE));
  if (pythonOfflineSupported() && !serving) {
    for (const registration of await navigator.serviceWorker.getRegistrations()) {
      const workers = [registration.active, registration.waiting, registration.installing];
      if (workers.some((worker) => isSiteWorker(worker?.scriptURL)) && !workers.some((worker) => worker?.scriptURL.includes("app=1"))) await registration.unregister();
    }
  }
  if (typeof caches !== "undefined") await caches.delete(PYTHON_CACHE);
}
