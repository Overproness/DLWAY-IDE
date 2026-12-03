// Locking the offline copy of Python (see pythonOffline.ts) so a step runs exactly the files it was locked to.
//
// A lock is a SHA-256 for every file kept on this device — Pyodide's runtime and packages, PyPI index pages and wheels — by the key
// the keeping worker stores each under. Before a locked step runs, every file is read back and checked against its hash; then the
// keeping worker is told to go "strict" for the length of the run: it answers only for the files the lock covers and refuses (403)
// everything else it would otherwise fetch, so nothing unchecked can be loaded as code. What a lock cannot do: it pins the bytes of
// the libraries, not what the script does with them (the script is trusted separately and has the same powers as ever), and Python
// run on an attached remote kernel never uses these files at all.

import { PYTHON_CACHE } from "./pythonOffline";
import { isSiteWorker } from "@/lib/net/serviceWorker";

/** Cache key (the file's address, as the keeping worker stores it) -> "sha256-<hex>". */
export type PythonLock = Record<string, string>;

export const PYTHON_LOCK_KEY = /^https:\/\/(cdn\.jsdelivr\.net\/pyodide\/v0\.26\.4\/full\/|pypi\.org\/simple\/|files\.pythonhosted\.org\/packages\/)\S*$/;
export const PYTHON_LOCK_HASH = /^sha256-[0-9a-f]{64}$/;
export const MAX_PYTHON_LOCK_FILES = 400;

async function sha256(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return `sha256-${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Records a hash for every file kept now. */
export async function lockPythonCopy(): Promise<{ ok: true; lock: PythonLock; files: number; bytes: number } | { ok: false; message: string }> {
  if (typeof caches === "undefined" || !(await caches.has(PYTHON_CACHE))) return { ok: false, message: "Nothing is kept on this device yet, keep Python for offline use first." };
  const cache = await caches.open(PYTHON_CACHE);
  const keys = await cache.keys();
  if (keys.length === 0) return { ok: false, message: "Nothing is kept on this device yet, keep Python for offline use first." };
  if (keys.length > MAX_PYTHON_LOCK_FILES) return { ok: false, message: `${keys.length} files are kept, which is more than a lock can hold (${MAX_PYTHON_LOCK_FILES}). Remove the offline copy and keep it again for just this step.` };
  const lock: PythonLock = {};
  let bytes = 0;
  for (const key of keys) {
    const response = await cache.match(key);
    if (!response) continue;
    const buffer = await response.arrayBuffer();
    bytes += buffer.byteLength;
    lock[key.url] = await sha256(buffer);
  }
  return { ok: true, lock, files: Object.keys(lock).length, bytes };
}

const short = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.length > 60 ? "…" + u.pathname.slice(-50) : u.pathname}`;
  } catch {
    return url.slice(0, 80);
  }
};

/** Whether every file the lock covers is kept on this device and is byte for byte what was locked. */
export async function verifyPythonLock(lock: PythonLock): Promise<{ ok: true; files: number } | { ok: false; message: string }> {
  if (typeof caches === "undefined" || !(await caches.has(PYTHON_CACHE))) return { ok: false, message: "This step is locked to files that aren't kept on this device. Keep Python for offline use here (online), and it is checked against the lock." };
  const cache = await caches.open(PYTHON_CACHE);
  for (const [key, expected] of Object.entries(lock)) {
    const response = await cache.match(key);
    if (!response) return { ok: false, message: `${short(key)} is covered by this step's lock but isn't kept on this device. Keep Python for offline use here (online) to fetch it, and it is checked against the lock.` };
    if ((await sha256(await response.arrayBuffer())) !== expected) return { ok: false, message: `${short(key)} is not what this step was locked to. Its contents changed, so the step was not run. Lock the step again if you have reviewed the change.` };
  }
  return { ok: true, files: Object.keys(lock).length };
}

/** What is wrong with a lock itself (empty when it is fine). */
export function pythonLockProblems(lock: PythonLock | undefined): string[] {
  if (!lock) return [];
  const entries = Object.entries(lock);
  if (entries.length === 0) return ["The Python lock is empty."];
  if (entries.length > MAX_PYTHON_LOCK_FILES) return [`The Python lock lists more than ${MAX_PYTHON_LOCK_FILES} files.`];
  const bad = entries.find(([key, hash]) => !PYTHON_LOCK_KEY.test(key) || !PYTHON_LOCK_HASH.test(hash));
  return bad ? [`The Python lock has an entry that isn't a kept Python file with a SHA-256 (${short(bad[0])}).`] : [];
}

/** The worker that is keeping the copy, when it is also the one answering for this page. */
function controllingWorker(): ServiceWorker | null {
  const controller = typeof navigator !== "undefined" ? navigator.serviceWorker?.controller : null;
  return controller && isSiteWorker(controller.scriptURL) ? controller : null;
}

function ask(worker: ServiceWorker, message: Record<string, unknown>, timeoutMs = 4000): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(false);
    }, timeoutMs);
    channel.port1.onmessage = () => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(true);
    };
    worker.postMessage(message, [channel.port2]);
  });
}

export interface StrictRun {
  id: string;
}

/** Tells the keeping worker to refuse everything outside `keys` until `end` is called (or `ttlMs` passes, whichever comes first). */
export async function beginStrictPython(keys: string[], ttlMs: number): Promise<{ ok: true; run: StrictRun } | { ok: false; message: string }> {
  const worker = controllingWorker();
  if (!worker) return { ok: false, message: "The worker that keeps Python offline isn't answering for this page, so a locked step can't be run safely. Reload the page, or keep Python for offline use again." };
  const id = `strict-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  if (!(await ask(worker, { type: "strict", id, keys, until: Date.now() + ttlMs }))) return { ok: false, message: "The worker that keeps Python offline didn't acknowledge the lock, so the step was not run." };
  return { ok: true, run: { id } };
}

export async function endStrictPython(run: StrictRun): Promise<void> {
  const worker = controllingWorker() ?? (typeof navigator !== "undefined" ? navigator.serviceWorker?.controller : null);
  if (worker) await ask(worker, { type: "strict-end", id: run.id });
}
