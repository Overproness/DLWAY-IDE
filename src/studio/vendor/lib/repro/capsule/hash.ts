// Hashing for capsules. One function in each place a capsule is written or read, so a hash means the same everywhere (lib/portable/hash.ts holds the canonical JSON that
// TypeScript and Python agree on).

import { canonicalJson, sha256 } from "@/lib/portable/hash";
import { capsuleSchema, type Capsule } from "./schema";

/** "sha256:" and the 64 hex digits of the SHA-256 of some text or bytes. */
export async function hashOf(value: string | Uint8Array): Promise<string> {
  return `sha256:${await sha256(value)}`;
}

/** A value as JSON writes it (an `undefined` field is dropped, NaN becomes null): what a hash has to be taken of, since that is what is stored and read back. */
export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The hash of anything JSON can hold, over its canonical form. */
export async function hashJson(value: unknown): Promise<string> {
  return hashOf(canonicalJson(plain(value)));
}

/** What a capsule's own hash is taken over: all of it, except what a run and the run that repeats it do not share (their ids, when they ran, which run this one repeats, the
 *  assets the model was kept as) and the hash itself. Two runs that did the same thing, in the same place, have the same hash. */
export function hashedPart(capsule: Capsule): unknown {
  const copy = plain(capsule) as Partial<Capsule> & Record<string, unknown>;
  delete copy.hash;
  const run = copy.run as unknown as Record<string, unknown>;
  for (const key of ["id", "projectId", "startedAt", "finishedAt", "verifyOf"]) delete run[key];
  if (copy.design) delete (copy.design as unknown as Record<string, unknown>).modelGraphId;
  if (copy.data) for (const key of ["datasetId", "versionId", "versionNumber"]) delete (copy.data as unknown as Record<string, unknown>)[key];
  if (copy.artifacts?.model) {
    delete (copy.artifacts.model as unknown as Record<string, unknown>).assetId;
    delete (copy.artifacts.model as unknown as Record<string, unknown>).path;
  }
  return copy;
}

export async function capsuleHash(capsule: Capsule): Promise<string> {
  return hashJson(hashedPart(capsule));
}

/** A capsule as it will be stored: parsed (what the schema does not name is dropped), and hashed after that, so the hash is of what is kept and reads back the same. */
export async function sealCapsule(draft: Capsule): Promise<Capsule> {
  const parsed = capsuleSchema.parse(plain(draft));
  return { ...parsed, hash: await capsuleHash(parsed) };
}

/** Whether a capsule's `hash` is the hash of what it holds: false for one that was edited after it was written. */
export async function capsuleIsIntact(capsule: Capsule): Promise<boolean> {
  return (await capsuleHash(capsule)) === capsule.hash;
}
