// Where a capsule keeps its larger parts (the script's text, the model's answers on held-out rows): in the project's blob store, under the hash of their bytes, so the capsule holds
// a hash and not the text. A capsule can be read without them (it then says what it lacks); it cannot be repeated without the script.

import { hashOf } from "./hash";

export interface CapsuleBlobs {
  /** Keeps some text and returns its hash ("sha256:…"). The same text is kept once. */
  put(text: string): Promise<string>;
  /** The text kept under a hash, or null when it is not there (or is not what the hash says). */
  get(hash: string): Promise<string | null>;
}

/** A store in memory: for a test, and for a run in a browser without OPFS. */
export function memoryBlobs(): CapsuleBlobs & { size: number } {
  const kept = new Map<string, string>();
  return {
    get size() {
      return kept.size;
    },
    async put(text) {
      const hash = await hashOf(text);
      kept.set(hash, text);
      return hash;
    },
    async get(hash) {
      return kept.get(hash) ?? null;
    },
  };
}

/** The project's own store (OPFS, lib/dataHub/storage/opfs.ts). A blob this small is hashed as a plain SHA-256 there ("sha256-<hex>"), the capsule's hash with a hyphen. */
export function projectBlobs(projectId: string): CapsuleBlobs {
  const toStore = (hash: string) => hash.replace(/^sha256:/, "sha256-");
  return {
    async put(text) {
      const expected = await hashOf(text);
      const { putBlob } = await import("@/lib/dataHub/storage/opfs");
      const stored = await putBlob(projectId, new Blob([text], { type: "text/plain" }));
      if (stored.hash !== toStore(expected)) throw new Error("The blob store hashed the script differently from the capsule.");
      return expected;
    },
    async get(hash) {
      try {
        const { getBlobByHash } = await import("@/lib/dataHub/storage/opfs");
        const file = await getBlobByHash(projectId, toStore(hash));
        if (!file) return null;
        const text = await file.text();
        return (await hashOf(text)) === hash ? text : null;
      } catch {
        return null;
      }
    },
  };
}
