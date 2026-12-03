// The capsule a run has: the one it recorded, else one built from what it kept (capsuleVersion 0).

import { capsuleIsIntact } from "./hash";
import { legacyCapsule, type RunAssetLike } from "./legacy";
import { capsuleSchema, type Capsule } from "./schema";

export interface ReadCapsule {
  capsule: Capsule;
  /** The run recorded this itself (capsuleVersion 1), as opposed to one built afterwards from what it kept. */
  recorded: boolean;
  /** The capsule's hash is the hash of what it holds. False for one edited or damaged after it was written. */
  intact: boolean;
}

/** The capsule of a `trainingRun` asset. Null for an asset that has none and is not a run of the Builder (a Fine-Tune run records its own, or none). */
export async function capsuleOfRun(asset: RunAssetLike, projectId: string): Promise<ReadCapsule | null> {
  const meta = asset.metadata ?? {};
  const stored = capsuleSchema.safeParse(meta.capsule);
  if (stored.success) return { capsule: stored.data, recorded: stored.data.capsuleVersion === 1, intact: await capsuleIsIntact(stored.data) };
  if (meta.kind === "fineTune" || (meta.kind !== "train" && meta.engine !== "tfjs")) return null;
  const capsule = await legacyCapsule(asset, projectId);
  return { capsule, recorded: false, intact: true };
}
