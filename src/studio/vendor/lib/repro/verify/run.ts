// Doing a run again (M4, §5.3, steps 1 and 2): what the dialog shows before anything runs (`prepareVerification`), and the entry that goes into the training queue (`startVerification`).
// The entry is built from the run's capsule, not from the design as it is now: the script it kept, the dataset version it read, the seed it was given.

import { getAsset } from "@/lib/project-store";
import { enqueueTraining, type QueuedTraining } from "@/lib/studio/trainingQueue";
import { projectBlobs } from "../capsule/blobs";
import { capsuleOfRun, type ReadCapsule } from "../capsule/read";
import { currentDataHash } from "./data";
import { checkPreconditions, type Check, type Preconditions } from "./preconditions";

export interface VerificationPlan {
  runAssetId: string;
  read: ReadCapsule;
  code: string | null;
  design: { nodes: unknown[]; connections: unknown[]; training: Record<string, unknown> } | null;
  preconditions: Preconditions;
}

/** What is known before a verification runs. Null when the asset is not a run the capsule can describe. */
export async function prepareVerification(projectId: string, runAssetId: string): Promise<VerificationPlan | null> {
  const asset = getAsset(runAssetId, projectId);
  if (!asset) return null;
  const read = await capsuleOfRun(asset, projectId);
  if (!read) return null;
  const { capsule } = read;
  const design = (asset.metadata?.design ?? null) as VerificationPlan["design"];
  const code = capsule.code ? await projectBlobs(projectId).get(capsule.code.blob) : null;
  let currentData: Parameters<typeof checkPreconditions>[0]["currentData"] = null;
  if (capsule.data?.contentHash && capsule.data.datasetId && capsule.data.versionId) {
    const now = await currentDataHash(projectId, capsule.data.datasetId, capsule.data.versionId);
    currentData = now.ok ? { contentHash: now.contentHash } : "unreadable";
  } else if (capsule.data?.datasetId && capsule.data.versionId) {
    // A run that never hashed its rows: only whether the version can still be read can be said.
    const now = await currentDataHash(projectId, capsule.data.datasetId, capsule.data.versionId);
    currentData = now.ok ? null : "unreadable";
  }
  const preconditions = checkPreconditions({ capsule, code, currentData, designKept: Array.isArray(design?.nodes) && Array.isArray(design?.connections) });
  return { runAssetId, read, code, design, preconditions };
}

/** The columns a design's Output layers predict. */
const targetsOf = (nodes: unknown[]) => (nodes as { type?: string; config?: { targetColumn?: unknown } }[]).filter((node) => node.type === "output").map((node) => String(node.config?.targetColumn ?? "")).filter(Boolean);

export type StartResult = { ok: true; entry: QueuedTraining; script: "stored" | "today" } | { ok: false; reason: string; checks: Check[] };

/** Puts a verification of the run in the training queue. It starts when the runner is free, like any queued run, and its model is kept apart from the models the person made. */
export function startVerification(projectId: string, plan: VerificationPlan, options: { allowToday?: boolean } = {}): StartResult {
  const { preconditions, read, design } = plan;
  if (!preconditions.canRun) return { ok: false, reason: preconditions.checks.find((check) => check.state === "fail")?.detail ?? "A run cannot be done again from this record.", checks: preconditions.checks };
  if (preconditions.script === "today" && !options.allowToday) return { ok: false, reason: "This run did not keep its script. Run today's code instead, to see whether the result is similar.", checks: preconditions.checks };
  const { capsule } = read;
  const data = capsule.data;
  if (!data?.datasetId || !data.versionId || !design) return { ok: false, reason: "The run does not say which data it read.", checks: preconditions.checks };
  const modelName = String(design.training.modelName ?? "verification");
  const entry = enqueueTraining({
    projectId,
    label: `Verify ${modelName}`,
    modelName,
    modelGraphId: capsule.design?.modelGraphId ?? null,
    design: structuredClone(design) as never,
    datasetId: data.datasetId,
    datasetName: data.name,
    versionId: data.versionId,
    versionNumber: data.versionNumber,
    currentVersionNumber: data.versionNumber,
    verify: { of: plan.runAssetId, ...(preconditions.script === "stored" && plan.code ? { code: plan.code } : null), ...(capsule.run.kind === "pipeline-step" ? { dropRowsWithout: targetsOf(design.nodes) } : null) },
  });
  return { ok: true, entry, script: preconditions.script };
}
