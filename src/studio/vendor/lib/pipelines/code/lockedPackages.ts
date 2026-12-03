// Locking the npm packages of a JavaScript code step, so they run the same bytes every time — and without a network once they
// have been saved on this device.
//
// A package loads from the jsDelivr CDN as an ES module, which imports the modules it depends on (as absolute /npm/... paths).
// Locking fetches that whole set of modules, records a SHA-256 hash for each (the "lock", kept in the step's settings and
// carried with the pipeline), and saves the modules in the browser's Cache Storage. A locked step then loads every module from
// that copy — or, when the copy is missing, from the CDN — and refuses any module whose hash differs from the lock. The
// modules are rewired to load each other from local blob: URLs, so a run needs no network at all once they are saved.
//
// The lock only ever narrows what runs: a path the lock doesn't list is never fetched, and each URL is built from the exact
// package version the step lists. A worker is still not a security boundary — the locked code has the same powers as the script.

/** Per package spec ("lodash@4.17.21"), the SHA-256 of every module it loads, by the module's CDN path. */
export type PackageLock = Record<string, Record<string, string>>;

import { runtimeAssetUrl } from "@/lib/ai/runtime-assets";
const CDN = runtimeAssetUrl("https://cdn.jsdelivr.net").replace(/\/$/, "");
export const LOCK_HASH = /^sha256-[0-9a-f]{64}$/;
export const LOCK_PATH = /^\/npm\/[A-Za-z0-9@._~+\/-]+$/;
export const MAX_MODULES_PER_PACKAGE = 200;
const MAX_BYTES_PER_PACKAGE = 12 * 1024 * 1024;
const CACHE_NAME = "dlway-code-packages-v1";

/** The module a package spec loads from. */
export function entryPath(spec: string): string {
  return `/npm/${spec}/+esm`;
}

/** The jsDelivr paths a module imports: `from"/npm/x/+esm"`, `import"/npm/x/+esm"`, `import("/npm/x/+esm")`. */
const IMPORT_OF_NPM = /(\bfrom\s*|\bimport\s*\(?\s*)(["'])(\/npm\/[^"'\s]+)\2/g;

export function importsOf(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(IMPORT_OF_NPM)) found.add(match[3]);
  return [...found];
}

/** The module's source with each of those imports pointing at the address `urlFor` gives for it. */
export function rewriteImports(source: string, urlFor: (path: string) => string): string {
  return source.replace(IMPORT_OF_NPM, (_whole, before: string, quote: string, path: string) => `${before}${quote}${urlFor(path)}${quote}`);
}

/** Where verified modules are kept between runs. */
export interface ModuleStore {
  get(path: string): Promise<string | null>;
  put(path: string, text: string): Promise<void>;
}

/** The browser's Cache Storage, or null where there is none (not a secure context, or a test). */
export function cacheStorageModules(): ModuleStore | null {
  if (typeof caches === "undefined") return null;
  const key = (path: string) => `${CDN}${path}`;
  return {
    async get(path) {
      try {
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(key(path));
        return hit ? await hit.text() : null;
      } catch {
        return null;
      }
    },
    async put(path, text) {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(key(path), new Response(text, { headers: { "content-type": "text/javascript" } }));
      } catch {
        // A full or unavailable cache only costs the offline copy, never the run.
      }
    },
  };
}

export interface LockServices {
  /** Fetches one module's text from the CDN (a path such as /npm/lodash@4.17.21/+esm); throws when it can't. */
  fetchText?: (path: string) => Promise<string>;
  store?: ModuleStore | null;
  /** Builds the address a module is loaded from (a blob: URL in the browser). */
  createUrl?: (text: string) => string;
  revokeUrl?: (url: string) => void;
}

async function defaultFetchText(path: string): Promise<string> {
  const response = await fetch(`${CDN}${path}`);
  if (!response.ok) throw new Error(`the CDN answered ${response.status} for ${path}`);
  return response.text();
}

/** A plain SHA-256 of the module's text as UTF-8 (so `sha256sum` on the file agrees), not the content store's chunked hash. */
async function hashText(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256-${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

interface Fetched {
  text: string;
  hash: string;
}

/** Every module a package loads, found by following imports from its entry. With `expected` (a lock), each one must be listed there
 *  and must hash to what is listed; without, the CDN's current bytes are taken as they are. */
async function fetchClosure(spec: string, expected: Record<string, string> | undefined, services: LockServices, signal?: AbortSignal): Promise<{ ok: true; modules: Map<string, Fetched> } | { ok: false; message: string }> {
  const fetchText = services.fetchText ?? defaultFetchText;
  const store = services.store === undefined ? cacheStorageModules() : services.store;
  const modules = new Map<string, Fetched>();
  const queue = [entryPath(spec)];
  let bytes = 0;
  while (queue.length > 0) {
    if (signal?.aborted) return { ok: false, message: "Cancelled." };
    const path = queue.shift()!;
    if (modules.has(path)) continue;
    if (modules.size >= MAX_MODULES_PER_PACKAGE) return { ok: false, message: `"${spec}" loads more than ${MAX_MODULES_PER_PACKAGE} modules, which is more than a step can lock.` };
    const want = expected?.[path];
    if (expected && !want) return { ok: false, message: `"${spec}" now imports ${path}, which the lock doesn't list, lock the package again.` };

    let fetched: Fetched | null = null;
    // A locked run prefers the saved copy — but only one that still matches the lock.
    if (want && store) {
      const saved = await store.get(path);
      if (saved !== null) {
        const hash = await hashText(saved);
        if (hash === want) fetched = { text: saved, hash };
      }
    }
    if (!fetched) {
      let text: string;
      try {
        text = await fetchText(path);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        return { ok: false, message: want ? `Couldn't load ${path} for "${spec}": it isn't saved on this device and ${why}. Lock the package while online to use it offline.` : `Couldn't load ${path} for "${spec}": ${why}.` };
      }
      const hash = await hashText(text);
      if (want && hash !== want) return { ok: false, message: `The CDN now serves different code for "${spec}" (${path}) than was locked, so it was not run. Lock the package again if you have reviewed the change.` };
      fetched = { text, hash };
      if (store) await store.put(path, text);
    }
    bytes += fetched.text.length;
    if (bytes > MAX_BYTES_PER_PACKAGE) return { ok: false, message: `"${spec}" and its dependencies are larger than ${Math.round(MAX_BYTES_PER_PACKAGE / 1024 / 1024)} MB, which is more than a step can lock.` };
    modules.set(path, fetched);
    for (const next of importsOf(fetched.text)) if (!modules.has(next)) queue.push(next);
  }
  return { ok: true, modules };
}

/** Fetches every package's modules from the CDN, saves them on this device, and returns the lock for them. */
export async function lockPackages(specs: string[], services: LockServices = {}, signal?: AbortSignal): Promise<{ ok: true; lock: PackageLock; files: number; bytes: number } | { ok: false; message: string }> {
  const lock: PackageLock = {};
  let files = 0;
  let bytes = 0;
  for (const spec of specs) {
    const closure = await fetchClosure(spec, undefined, services, signal);
    if (!closure.ok) return closure;
    lock[spec] = Object.fromEntries([...closure.modules].map(([path, m]) => [path, m.hash]));
    files += closure.modules.size;
    for (const m of closure.modules.values()) bytes += m.text.length;
  }
  return { ok: true, lock, files, bytes };
}

/** What is wrong with a lock next to the packages it should cover (empty when it is fine). */
export function lockProblems(specs: string[] | undefined, lock: PackageLock | undefined): string[] {
  if (!lock) return [];
  const problems: string[] = [];
  for (const spec of specs ?? []) if (!lock[spec]) problems.push(`The lock doesn't cover "${spec}", lock the packages again, or remove the lock.`);
  for (const spec of Object.keys(lock)) if (!(specs ?? []).includes(spec)) problems.push(`The lock lists "${spec}", which isn't one of the step's packages, lock the packages again, or remove the lock.`);
  return problems;
}

export interface LoadedPackages {
  /** The address to import each package from, by spec. */
  urls: Record<string, string>;
  /** Releases the addresses once the run is over. */
  dispose(): void;
}

/** Loads locked packages: every module verified against the lock, then wired to load each other from local addresses. */
export async function loadLockedPackages(specs: string[], lock: PackageLock, services: LockServices = {}, signal?: AbortSignal): Promise<{ ok: true; loaded: LoadedPackages } | { ok: false; message: string }> {
  const createUrl = services.createUrl ?? ((text: string) => URL.createObjectURL(new Blob([text], { type: "text/javascript" })));
  const revokeUrl = services.revokeUrl ?? ((url: string) => URL.revokeObjectURL(url));
  const created: string[] = [];
  const dispose = () => {
    for (const url of created.splice(0)) revokeUrl(url);
  };
  const urls: Record<string, string> = {};
  try {
    for (const spec of specs) {
      const closure = await fetchClosure(spec, lock[spec], services, signal);
      if (!closure.ok) {
        dispose();
        return closure;
      }
      // Modules import one another, so each is created after the ones it imports; a loop between them can't be wired up.
      const made = new Map<string, string>();
      const building = new Set<string>();
      const build = (path: string): string | null => {
        const done = made.get(path);
        if (done) return done;
        if (building.has(path)) return null;
        building.add(path);
        const found = closure.modules.get(path)!;
        let failed = false;
        const text = rewriteImports(found.text, (dep) => {
          const url = closure.modules.has(dep) ? build(dep) : null;
          if (!url) failed = true;
          return url ?? dep;
        });
        building.delete(path);
        if (failed) return null;
        const url = createUrl(text);
        created.push(url);
        made.set(path, url);
        return url;
      };
      const entry = build(entryPath(spec));
      if (!entry) {
        dispose();
        return { ok: false, message: `"${spec}" has modules that import each other in a loop, which a locked package can't load. Remove the lock to load it from the CDN.` };
      }
      urls[spec] = entry;
    }
  } catch (err) {
    dispose();
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  return { ok: true, loaded: { urls, dispose } };
}
