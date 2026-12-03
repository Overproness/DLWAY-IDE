// A kept run's X-ray (M10, §4.1): its frames as a file in the project's blob store, named by hash on the run's record with how many findings they gave, so the Runs tab can show
// them again after the run console has moved on. Nothing here may fail the keeping of a run.

import { getAsset, upsertAsset } from "@/lib/project-store";
import { projectBlobs, type CapsuleBlobs } from "@/lib/repro/capsule/blobs";
import type { BuilderNodeData, Connection } from "@/components/studio/builder/types";
import type { EpochPoint, XrayFrame } from "./rules";
import { xrayFindings } from "./view";

export interface StoredXray {
  /** The frames, as JSON, by hash. */
  blob: string;
  probes: number;
  errors: number;
  warnings: number;
}

export interface KeepXrayInput {
  frames: readonly Record<string, unknown>[];
  epochs: readonly EpochPoint[];
  nodes: readonly BuilderNodeData[];
  connections: readonly Connection[];
  batchSize: number;
  rows: number | null;
  blobs?: CapsuleBlobs;
}

export async function describeXray(input: KeepXrayInput, blobs: CapsuleBlobs): Promise<StoredXray> {
  const found = xrayFindings({ frames: [...input.frames], epochs: [...input.epochs], nodes: [...input.nodes], connections: [...input.connections], batchSize: input.batchSize, rows: input.rows, running: false });
  return {
    blob: await blobs.put(JSON.stringify(input.frames)),
    probes: input.frames.length,
    errors: found.filter((f) => f.severity === "error").length,
    warnings: found.filter((f) => f.severity === "warning").length,
  };
}

export async function keepXray(runId: string, projectId: string, input: KeepXrayInput): Promise<void> {
  if (!input.frames.length) return;
  try {
    const xray = await describeXray(input, input.blobs ?? projectBlobs(projectId));
    const run = getAsset(runId, projectId);
    if (run) upsertAsset({ ...run, metadata: { xray } }, projectId);
  } catch {
    // The run is kept without its X-ray.
  }
}

export async function readXrayFrames(projectId: string, stored: StoredXray, blobs: CapsuleBlobs = projectBlobs(projectId)): Promise<XrayFrame[] | null> {
  const text = await blobs.get(stored.blob);
  return text ? (JSON.parse(text) as XrayFrame[]) : null;
}

export const storedXrayOf = (metadata: Record<string, unknown> | undefined): StoredXray | null => {
  const xray = metadata?.xray as StoredXray | undefined;
  return xray && typeof xray.blob === "string" && typeof xray.probes === "number" ? xray : null;
};
