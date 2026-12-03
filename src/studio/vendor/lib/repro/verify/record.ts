// Keeping the verdict: when a run that repeats another ends, its capsule is judged against the original's and the verdict is written on the original run's record, where the Runs tab
// reads it back. (The plan keeps these as an asset of their own; they live on the run they are about, which needs no new kind of asset and goes where the run goes.)

import { getAsset, upsertAsset } from "@/lib/project-store";
import { capsuleOfRun } from "../capsule/read";
import { projectBlobs } from "../capsule/blobs";
import { plain } from "../capsule/hash";
import type { Capsule } from "../capsule/schema";
import { judge, type VerificationRecord } from "./verdict";

const KEPT = 20;

/** The verifications a run has had, oldest first. */
export function verificationsOf(metadata: Record<string, unknown> | undefined): VerificationRecord[] {
  const kept = metadata?.verifications;
  return Array.isArray(kept) ? (kept as VerificationRecord[]) : [];
}

/** The share of held-out rows the two runs answered the same way, when both kept their answers and they are for as many rows. */
async function heldOutAgreement(projectId: string, original: Capsule, repeated: Capsule): Promise<{ rows: number; agreement: number } | null> {
  const a = original.results.predictions, b = repeated.results.predictions;
  if (!a || !b || a.rows !== b.rows || a.rows === 0) return null;
  if (a.hash === b.hash) return { rows: a.rows, agreement: 1 };
  const blobs = projectBlobs(projectId);
  const [first, second] = await Promise.all([blobs.get(a.blob), blobs.get(b.blob)]);
  if (!first || !second) return null;
  const x = JSON.parse(first) as unknown[], y = JSON.parse(second) as unknown[];
  return { rows: a.rows, agreement: x.filter((value, i) => value === y[i]).length / x.length };
}

/** Judges `repeated` (the capsule of a run that repeated another) against the run it names, and records the verdict on that run. Null when it names none that is here. */
export async function recordVerification(projectId: string, repeated: Capsule): Promise<VerificationRecord | null> {
  const originalId = repeated.run.verifyOf;
  if (!originalId) return null;
  const asset = getAsset(originalId, projectId);
  if (!asset) return null;
  const read = await capsuleOfRun(asset, projectId);
  if (!read) return null;
  const sameCode = !!read.capsule.code && read.capsule.code.hash === repeated.code?.hash;
  const predictions = await heldOutAgreement(projectId, read.capsule, repeated);
  const result = judge(read.capsule, repeated, { sameCode, ...(predictions ? { predictions } : {}) });
  const record: VerificationRecord = { ...result, id: `verification-${Date.now().toString(36)}`, at: Date.now(), repeatedRunId: repeated.run.id, originalHash: read.capsule.hash, repeatedHash: repeated.hash };
  upsertAsset({ ...asset, metadata: { verifications: [...verificationsOf(asset.metadata), plain(record)].slice(-KEPT) } }, projectId);
  return record;
}
