// The arithmetic of the storage manager, with no reading or deleting in it: from the items the providers found and the files
// the project's blob store holds, who names what, what each item holds and what deleting it gives back. Pure, so it is tested
// on its own; scan.ts does the reading.

import type { ModuleUsage, ProvidedItem, StorageItem, StorageModule } from "./types";
import { STORAGE_MODULE_INFO, STORAGE_MODULE_ORDER } from "./types";

export interface BlobInfo {
  size: number;
}

/** Content hashes this app writes (`sha256-…` for a file, `mrkl-…` for a large one). */
const HASH = /(?:sha256|mrkl)-[0-9a-f]{64}/g;
/** A run's capsule names its files by hash with a colon (lib/repro): `"blob":"sha256:…"` is the same file as `sha256-…` in the store. */
const CAPSULE_BLOB = /"blob"s*:s*"sha256:([0-9a-f]{64})"/g;
/** The old flat store's keys, named by an asset's metadata; the blob store tracks each as `legacy-<key>`. */
const LEGACY_KEY = /"(?:blobKey|rowIndexKey|inlineSpillKey)"\s*:\s*"([^"]+)"/g;

/** Every file a piece of JSON text names. An id this unique means that finding it anywhere is a reference, which keeps the
 *  count right for writers nobody remembers. */
export function blobHashesIn(text: string): string[] {
  const found = new Set<string>(text.match(HASH) ?? []);
  for (const match of text.matchAll(CAPSULE_BLOB)) found.add(`sha256-${match[1]}`);
  for (const match of text.matchAll(LEGACY_KEY)) found.add(`legacy-${match[1]}`);
  return [...found];
}

/** The size of a record as JSON text: an estimate of what IndexedDB holds for it, and so reported as "about". */
export function jsonBytes(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? 0 : text.length;
  } catch {
    return 0;
  }
}

export interface ProviderItem extends ProvidedItem {
  providerId: string;
  /** The provider's module, unless the item names its own. */
  module: StorageModule;
}

export interface UsageResult {
  items: StorageItem[];
  modules: ModuleUsage[];
  /** The project's files, each once. */
  fileBytes: number;
  /** Files plus records. */
  totalBytes: number;
}

export const UNUSED_FILES_ID = "unused:files";

export function computeUsage(provided: ProviderItem[], blobs: Map<string, BlobInfo>): UsageResult {
  const hashesOf = new Map<string, string[]>();
  const owners = new Map<string, string[]>();
  for (const item of provided) {
    const hashes = [...new Set(item.hashes)];
    hashesOf.set(item.id, hashes);
    for (const hash of hashes) {
      if (!blobs.has(hash)) continue;
      const list = owners.get(hash);
      if (list) list.push(item.id);
      else owners.set(hash, [item.id]);
    }
  }
  const byId = new Map(provided.map((item) => [item.id, item]));

  const items: StorageItem[] = provided.map((item) => {
    const hashes = hashesOf.get(item.id)!;
    let bytes = item.ownBytes;
    let frees = item.ownBytes;
    let missingFiles = 0;
    const shares = new Set<string>();
    for (const hash of hashes) {
      const blob = blobs.get(hash);
      if (!blob) {
        missingFiles++;
        continue;
      }
      bytes += blob.size;
      const others = owners.get(hash)!.filter((id) => id !== item.id);
      if (others.length === 0) frees += blob.size;
      else for (const id of others) shares.add(id);
    }
    return {
      id: item.id,
      providerId: item.providerId,
      module: item.module,
      kind: item.kind,
      title: item.title,
      subtitle: item.subtitle,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      bytes,
      frees,
      records: item.records ?? 0,
      sharesWith: [...shares].map((id) => ({ id, title: byId.get(id)?.title ?? id })),
      missingFiles,
      target: item.target,
      actions: item.actions,
      viewOnly: item.viewOnly,
      ref: item.ref,
      hashes,
    };
  });

  // Files nothing names: reclaimable as a group.
  const unused = [...blobs].filter(([hash]) => !owners.has(hash));
  const unusedBytes = unused.reduce((sum, [, blob]) => sum + blob.size, 0);
  if (unused.length > 0) {
    items.push({
      id: UNUSED_FILES_ID,
      providerId: "builtin:unused",
      module: "other",
      kind: "unusedFiles",
      title: "Unused files",
      subtitle: `${unused.length} file${unused.length === 1 ? "" : "s"} that no dataset, model or record in this project names`,
      bytes: unusedBytes,
      frees: unusedBytes,
      records: 0,
      sharesWith: [],
      missingFiles: 0,
      actions: ["delete"],
      hashes: unused.map(([hash]) => hash),
    });
  }

  // A module's total: its items' own records, and each file once, given to the first module (in the fixed order) among those
  // whose items name it, so the modules add up to the project's total.
  const rank = new Map(STORAGE_MODULE_ORDER.map((module, index) => [module, index]));
  const perModule = new Map<StorageModule, { bytes: number; items: number }>();
  const bump = (module: StorageModule, bytes: number, count = 0) => {
    const entry = perModule.get(module) ?? { bytes: 0, items: 0 };
    entry.bytes += bytes;
    entry.items += count;
    perModule.set(module, entry);
  };
  for (const item of provided) bump(item.module, item.ownBytes, 1);
  let fileBytes = 0;
  for (const [hash, blob] of blobs) {
    fileBytes += blob.size;
    const holders = owners.get(hash);
    if (!holders) {
      bump("other", blob.size);
      continue;
    }
    const first = holders.map((id) => byId.get(id)!.module).sort((a, b) => rank.get(a)! - rank.get(b)!)[0];
    bump(first, blob.size);
  }
  if (unused.length > 0) bump("other", 0, 1);

  const modules: ModuleUsage[] = [...perModule]
    .filter(([, entry]) => entry.bytes > 0 || entry.items > 0)
    .map(([module, entry]) => ({ module, label: STORAGE_MODULE_INFO[module].label, bytes: entry.bytes, items: entry.items }))
    .sort((a, b) => b.bytes - a.bytes);
  items.sort((a, b) => b.bytes - a.bytes);
  const totalBytes = modules.reduce((sum, m) => sum + m.bytes, 0);
  return { items, modules, fileBytes, totalBytes };
}
