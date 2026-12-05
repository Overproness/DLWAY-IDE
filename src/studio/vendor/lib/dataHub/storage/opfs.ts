// Per-project, content-addressed OPFS blob storage — chunk 3's restructure of the old flat,
// un-namespaced lib/dataHub/storage.ts. Layout:
//
//   dlway/projects/<projectId>/blobs/<uuid>     opaque names; content addressing lives in IDB
//   dlway/projects/<projectId>/scratch/<uuid>   DuckDB spill (chunk 5), wiped at boot
//
// The old flat dlway-datasets/<key> root (lib/dataHub/storage.ts) is left exactly where it is
// — never moved, never copied. A "legacy-<opfsKey>" hash (lib/dataHub/model/migrate.ts) is
// lazily adopted into this project's `blobs` tracking (IDB) the first time something here
// touches it — see resolveRow — rather than eagerly bulk-scanning the shared namespace, which
// would risk registering blobs that belong to a *different* project (the old namespace was
// never project-scoped in the first place).
//
// Why opaque UUID filenames, not the content hash itself: OPFS has no rename. Naming a file by
// its hash requires knowing the hash before the write starts, which means buffering the whole
// file or doing a second copy pass — both defeat streaming. Instead this writes to
// blobs/<uuid> while hashing in the same pass (a TransformStream tap on the existing pipeTo),
// then records {hash -> opfsKey} in IDB once the digest is known; if that hash already has a
// row, the just-written temp file is deleted and the existing row's refCount is bumped —
// one wasted write for a duplicate, streaming fully preserved.

import { openStudioDb } from "@/lib/idb/schema";
import { get as idbGet, getAll as idbGetAll, getAllByIndex, put as idbPut, del as idbDel } from "@/lib/idb/db";
import { createChunkedHasher } from "./hash";
import { asStorageFullError } from "./storageErrors";
import { legacyBlobKeyFromHash } from "../model/migrate";
import type { ContentHash } from "../model/types";
import { getBlob as getLegacyBlob } from "../storage";

const ROOT_DIR = "dlway";
const LEGACY_ROOT_DIR = "dlway-datasets";

interface BlobRow {
  projectId: string;
  hash: ContentHash;
  /** UUID under this project's blobs/ dir for a real blob; the original flat key under
   *  dlway-datasets/ for a legacy-adopted one (see `legacy`). */
  opfsKey: string;
  size: number;
  refCount: number;
  legacy?: boolean;
  createdAt: number;
}

export interface StoredBlob {
  hash: ContentHash;
  opfsKey: string;
  size: number;
  /** True if this call found an existing blob with the same hash and reused it instead of
   *  keeping the newly-written copy. */
  deduped: boolean;
}

export interface OrphanedBlobsResult {
  deletedKeys: string[];
  freedBytes: number;
  failedKeys: string[];
}

export function canUseOpfs(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "storage" in navigator &&
    typeof navigator.storage.getDirectory === "function"
  );
}

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(ROOT_DIR, { create: true });
}

async function getLegacyRootDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(LEGACY_ROOT_DIR, { create: true });
}

async function getProjectDir(projectId: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await getOpfsRoot();
  const projectsDir = await root.getDirectoryHandle("projects", { create });
  return projectsDir.getDirectoryHandle(projectId, { create });
}

async function getBlobsDir(projectId: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  const projectDir = await getProjectDir(projectId, create);
  return projectDir.getDirectoryHandle("blobs", { create });
}

/** Per-project scratch space for transient work (DuckDB spill files, chunk 5) — wiped at boot
 *  by whoever owns app startup, not by this module. */
export async function openScratch(projectId: string): Promise<FileSystemDirectoryHandle> {
  const projectDir = await getProjectDir(projectId, true);
  return projectDir.getDirectoryHandle("scratch", { create: true });
}

function newOpfsKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Resolves a content hash to its tracking row, lazily adopting a not-yet-tracked
 * "legacy-<opfsKey>" hash on first touch (see module header) rather than requiring an eager
 * bulk-registration pass. Returns null for a real (non-legacy) hash with no row — chunk 5+
 * territory, nothing to adopt.
 */
async function resolveRow(projectId: string, hash: ContentHash): Promise<BlobRow | null> {
  const db = await openStudioDb();
  const existing = await idbGet<BlobRow>(db, "blobs", [projectId, hash]);
  if (existing) return existing;

  const legacyKey = legacyBlobKeyFromHash(hash);
  if (!legacyKey) return null;

  const file = await getLegacyBlob(legacyKey);
  if (!file) return null;

  const row: BlobRow = {
    projectId,
    hash,
    opfsKey: legacyKey,
    size: file.size,
    refCount: 1,
    legacy: true,
    createdAt: Date.now(),
  };
  await idbPut(db, "blobs", row);
  return row;
}

/**
 * Files known to hold exactly the bytes of a blob this project already stores: a File made from that blob (a bucket download, handed on to the library step). Storing one again
 * takes another reference to the blob instead of reading, hashing and writing it a second time, which for a 2 GiB download doubled the time and, for a moment, the disk it needed.
 * Keyed by the File object itself, so a copy (a structured clone) is simply stored the normal way.
 */
const storedFiles = new WeakMap<Blob, { projectId: string; hash: ContentHash }>();
export function markStoredFile<T extends Blob>(file: T, projectId: string, hash: ContentHash): T {
  storedFiles.set(file, { projectId, hash });
  return file;
}

/** Anything that can hand over its bytes as a stream — a File/Blob, or a fetch Response body
 *  wrapped as `{ stream: () => res.body }`, which lands in OPFS without ever being buffered. */
export type BlobSource = File | Blob | { stream(): ReadableStream<Uint8Array> };

export async function putBlob(
  projectId: string,
  source: BlobSource,
  opts?: { onProgress?: (bytes: number) => void; signal?: AbortSignal },
): Promise<StoredBlob> {
  const known = source instanceof Blob ? storedFiles.get(source) : undefined;
  if (source instanceof Blob && known?.projectId === projectId) {
    opts?.signal?.throwIfAborted();
    const row = await resolveRow(projectId, known.hash);
    if (row && row.size === source.size) {
      await idbPut(await openStudioDb(), "blobs", { ...row, refCount: row.refCount + 1 });
      opts?.onProgress?.(row.size);
      return { hash: known.hash, opfsKey: row.opfsKey, size: row.size, deduped: true };
    }
  }

  const opfsKey = newOpfsKey();
  const blobsDir = await getBlobsDir(projectId, true);
  const handle = await blobsDir.getFileHandle(opfsKey, { create: true });
  let writable: FileSystemWritableFileStream;
  try {
    writable = await handle.createWritable();
  } catch (err) {
    await blobsDir.removeEntry(opfsKey).catch(() => {});
    throw asStorageFullError(err);
  }

  const hasher = createChunkedHasher();
  let bytes = 0;
  const tap = new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      await hasher.update(chunk);
      bytes += chunk.byteLength;
      opts?.onProgress?.(bytes);
      controller.enqueue(chunk);
    },
  });

  try {
    await source.stream().pipeThrough(tap).pipeTo(writable, { signal: opts?.signal });
  } catch (err) {
    await blobsDir.removeEntry(opfsKey).catch(() => {});
    throw asStorageFullError(err);
  }

  const hash = await hasher.digest();
  const db = await openStudioDb();
  const existing = await idbGet<BlobRow>(db, "blobs", [projectId, hash]);

  if (existing) {
    // The same bytes are stored already, unless their file is gone while the row stayed: the browser cleared this
    // site's files but not its database, or on the desktop the project folder was deleted while the app kept its
    // records. Then the file just written takes the row's place, so importing the dataset again mends it.
    const present =
      existing.legacy || (await blobsDir.getFileHandle(existing.opfsKey).then(() => true, () => false));
    if (present) {
      await blobsDir.removeEntry(opfsKey).catch(() => {});
      await idbPut(db, "blobs", { ...existing, refCount: existing.refCount + 1 });
      return { hash, opfsKey: existing.opfsKey, size: existing.size, deduped: true };
    }
    await idbPut(db, "blobs", { ...existing, opfsKey, size: bytes, refCount: existing.refCount + 1 });
    return { hash, opfsKey, size: bytes, deduped: false };
  }

  const row: BlobRow = { projectId, hash, opfsKey, size: bytes, refCount: 1, createdAt: Date.now() };
  await idbPut(db, "blobs", row);
  return { hash, opfsKey, size: bytes, deduped: false };
}

/** Resolves a content hash to its actual bytes — transparently routes a legacy-adopted blob to
 *  the old flat dlway-datasets/ root, a real blob to this project's own blobs/ dir. */
export async function getBlobByHash(projectId: string, hash: ContentHash): Promise<File | null> {
  const row = await resolveRow(projectId, hash);
  if (!row) return null;
  if (row.legacy) return getLegacyBlob(row.opfsKey);
  try {
    const blobsDir = await getBlobsDir(projectId, false);
    const handle = await blobsDir.getFileHandle(row.opfsKey);
    return await handle.getFile();
  } catch {
    return null;
  }
}

/** Same resolution as getBlobByHash, but returns the handle rather than materializing a File —
 *  for DuckDB's BROWSER_FILEREADER registration (chunk 5), which wants the handle itself. */
export async function getBlobHandle(projectId: string, hash: ContentHash): Promise<FileSystemFileHandle | null> {
  const row = await resolveRow(projectId, hash);
  if (!row) return null;
  try {
    const dir = row.legacy ? await getLegacyRootDir() : await getBlobsDir(projectId, false);
    return await dir.getFileHandle(row.opfsKey);
  } catch {
    return null;
  }
}

export async function retainBlob(projectId: string, hash: ContentHash): Promise<void> {
  const row = await resolveRow(projectId, hash);
  if (!row) return;
  const db = await openStudioDb();
  await idbPut(db, "blobs", { ...row, refCount: row.refCount + 1 });
}

/**
 * Decrements the reference count only — never deletes OPFS bytes or the IDB row directly, even
 * at refCount 0. Actual reclamation is gcProject()'s job alone, so a bug that releases a blob
 * still in use elsewhere loses a count, not data; it's only removed once the sweep confirms
 * nothing references it.
 */
/** Drops every reference to a blob so the next gcProject deletes it — for archive-to-disk, which
 *  has already established (from the trees) that no other dataset uses it. */
export async function clearBlobReferences(projectId: string, hash: ContentHash): Promise<void> {
  const row = await resolveRow(projectId, hash);
  if (!row) return;
  const db = await openStudioDb();
  await idbPut(db, "blobs", { ...row, refCount: 0 });
}

export async function releaseBlob(projectId: string, hash: ContentHash): Promise<void> {
  const row = await resolveRow(projectId, hash);
  if (!row) return;
  const db = await openStudioDb();
  await idbPut(db, "blobs", { ...row, refCount: Math.max(0, row.refCount - 1) });
}

/**
 * Two-layer GC, scoped to this project's own blobs/ dir (the shared legacy dlway-datasets/
 * root has its own sweep — project-store.ts's sweepOrphanedBlobs — left untouched by this):
 *  1. Rows already at refCount 0 (from retainBlob/releaseBlob bookkeeping) — the fast,
 *     prospective path. A zero-ref *legacy* row only drops its tracking row here; the shared
 *     bytes themselves are sweepOrphanedBlobs' responsibility, never this function's.
 *  2. A reconciliation sweep: enumerate every file actually in blobs/ and delete anything with
 *     no tracking row at all. This is the layer that actually matters — it survives any bug
 *     that drops a reference without ever recording a zero-refcount row (e.g. a crash between
 *     the OPFS write and the IDB put in putBlob's dedup-delete branch).
 */
export async function gcProject(projectId: string): Promise<OrphanedBlobsResult> {
  const deletedKeys: string[] = [];
  const failedKeys: string[] = [];
  let freedBytes = 0;
  if (!canUseOpfs()) return { deletedKeys, freedBytes, failedKeys };

  const db = await openStudioDb();
  let blobsDir: FileSystemDirectoryHandle | null = null;
  try {
    blobsDir = await getBlobsDir(projectId, false);
  } catch {
    // No blobs/ dir yet for this project — nothing to collect.
  }

  const zeroRefRows = await getAllByIndex<BlobRow>(db, "blobs", "by_refcount", IDBKeyRange.only([projectId, 0]));
  for (const row of zeroRefRows) {
    if (row.legacy) {
      await idbDel(db, "blobs", [projectId, row.hash]);
      continue;
    }
    try {
      if (blobsDir) await blobsDir.removeEntry(row.opfsKey);
      await idbDel(db, "blobs", [projectId, row.hash]);
      deletedKeys.push(row.opfsKey);
      freedBytes += row.size;
    } catch {
      failedKeys.push(row.opfsKey);
    }
  }

  if (blobsDir) {
    const allProjectRows = await idbGetAll<BlobRow>(
      db,
      "blobs",
      IDBKeyRange.bound([projectId, ""], [projectId, "￿"]),
    );
    const trackedOpfsKeys = new Set(allProjectRows.filter((r) => !r.legacy).map((r) => r.opfsKey));

    for await (const [name, handle] of blobsDir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (handle.kind !== "file" || trackedOpfsKeys.has(name)) continue;
      try {
        const file = await (handle as FileSystemFileHandle).getFile();
        await blobsDir.removeEntry(name);
        deletedKeys.push(name);
        freedBytes += file.size;
      } catch {
        failedKeys.push(name);
      }
    }
  }

  return { deletedKeys, freedBytes, failedKeys };
}

export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean }> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
    return { usage: 0, quota: 0, persisted: false };
  }
  const [estimate, persisted] = await Promise.all([
    navigator.storage.estimate(),
    navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve(false),
  ]);
  return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0, persisted };
}

/** Deletes a project's entire blobs/ + scratch/ tree in one call — the per-project namespacing
 *  payoff: no key-by-key scan needed the way the old flat root required. Does not touch this
 *  project's IDB `blobs` rows (caller's responsibility, matching datasetStore.removeDataset's
 *  convention of leaving row cleanup to the caller that knows the full picture). */
export async function deleteProjectBlobs(projectId: string): Promise<void> {
  if (!canUseOpfs()) return;
  try {
    const root = await getOpfsRoot();
    const projectsDir = await root.getDirectoryHandle("projects", { create: false });
    await projectsDir.removeEntry(projectId, { recursive: true });
  } catch {
    // Nothing to delete — fine.
  }
}
