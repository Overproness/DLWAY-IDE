// How a module tells the storage manager what it keeps, and how to delete one of those things safely.
//
// A provider scans one project and returns what it found as items: the files each item names and the bytes it holds outside the
// blob store. The manager does the arithmetic (who shares what, what deleting frees), so a provider never has to know about the
// others. To delete, the manager calls the provider's own safe function, then lets go of the files nothing names any more.
//
// Deployment registers its own provider (lib/deploy/storage.ts) and the manager never touches a bundle's files directly.

import type { DeletionPlan, ProvidedItem, StorageActionId, StorageItem, StorageModule } from "./types";

export interface ScanContext {
  projectId: string;
  db: IDBDatabase;
  signal?: AbortSignal;
  /** Project assets an earlier provider took as part of its items; the generic assets provider leaves them out. */
  claimedAssetIds: Set<string>;
  /** Gives the UI a turn: call it between batches of reading. Throws when the scan was aborted. */
  tick(): Promise<void>;
}

export interface StorageProvider {
  id: string;
  /** The module its items belong to, unless an item names its own. */
  module: StorageModule;
  /** Providers run lowest first. The generic assets provider is last so it can skip what the others claimed. Default 100. */
  order?: number;
  scan(ctx: ScanContext): Promise<ProvidedItem[]>;
  /** What else to tell the person before a delete: a refusal (something is running), what refers to the item, and what it leaves alone. */
  describeDelete?(projectId: string, item: StorageItem, action: StorageActionId): Promise<Partial<Pick<DeletionPlan, "refusal" | "usedBy" | "frees" | "note">>>;
  /** Deletes through the module's own safe function. Throws, with a reason a person can read, when it cannot. */
  deleteItem(projectId: string, item: StorageItem, action: StorageActionId): Promise<void>;
}

const providers = new Map<string, StorageProvider>();

/** Registers (or replaces, by id) a provider. */
export function registerStorageProvider(provider: StorageProvider): () => void {
  providers.set(provider.id, provider);
  return () => {
    if (providers.get(provider.id) === provider) providers.delete(provider.id);
  };
}

export function getStorageProvider(id: string): StorageProvider | undefined {
  return providers.get(id);
}

export function listStorageProviders(): StorageProvider[] {
  return [...providers.values()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

/** Test-only: forgets every provider, including the built-in ones. */
export function clearStorageProviders(): void {
  providers.clear();
}
