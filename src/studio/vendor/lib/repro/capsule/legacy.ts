// A capsule for a run that was made before runs recorded their own: built from what the run kept (its settings, its epochs, the design it started from), with `capsuleVersion: 0`
// and a list of what it lacks (the script that ran, the data's hash, the environment). It is shown and it can be exported, but it is never stored as if the run had recorded it, and a
// verification of it can only say whether a new run came out similar.

import { asSeed } from "../seed";
import { plain, sealCapsule } from "./hash";
import { graphHash } from "./capture";
import { APP_VERSION } from "./environment";
import type { Capsule, CapsuleEpoch } from "./schema";

/** The parts of a `trainingRun` asset a legacy capsule is read from. */
export interface RunAssetLike {
  id: string;
  createdAt?: number;
  metadata?: Record<string, unknown>;
}

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

function epochsOf(value: unknown): CapsuleEpoch[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const e = entry as Record<string, unknown>;
    return num(e?.epoch) === null ? [] : [{ epoch: e.epoch as number, ...(num(e.loss) !== null ? { loss: e.loss as number } : null), ...(num(e.accuracy) !== null ? { accuracy: e.accuracy as number } : null), ...(num(e.valLoss) !== null ? { valLoss: e.valLoss as number } : null), ...(num(e.valAccuracy) !== null ? { valAccuracy: e.valAccuracy as number } : null) }];
  });
}

export async function legacyCapsule(asset: RunAssetLike, projectId: string): Promise<Capsule> {
  const meta = asset.metadata ?? {};
  const design = (meta.design ?? null) as { nodes?: unknown[]; connections?: unknown[]; training?: Record<string, unknown> } | null;
  const settings = (meta.hyperparams ?? design?.training ?? {}) as Record<string, unknown>;
  const history = epochsOf(meta.history);
  const metrics = Object.fromEntries(Object.entries((meta.metrics ?? {}) as Record<string, unknown>).filter(([, v]) => num(v) !== null)) as Record<string, number>;
  const seed = asSeed(settings.runSeed) ?? asSeed(settings.seed) ?? null;
  const ranAt = num(meta.ranAt) ?? asset.createdAt ?? null;
  const duration = num(meta.durationMs);
  const reason = "this run was made before runs recorded a capsule";

  const base: Capsule = {
    capsuleVersion: 0,
    run: { id: asset.id, kind: "builder-tfjs", projectId, startedAt: ranAt !== null && duration !== null ? ranAt - duration : null, finishedAt: ranAt, status: "completed", verifyOf: null },
    design: design?.nodes ? { modelGraphId: str(meta.modelGraphId), graphHash: await graphHash(design.nodes, design.connections ?? []), layers: design.nodes.filter((n) => !["input", "output", "comment", "group_box"].includes(String((n as { type?: unknown })?.type))).length, parameters: null } : null,
    code: null,
    data: str(meta.datasetAssetId) || str(meta.dataVersionId)
      ? { datasetId: str(meta.datasetAssetId), name: str(meta.datasetName) ?? "", versionId: str(meta.dataVersionId), versionNumber: num(meta.datasetVersionNumber), treeId: null, contentHash: null, rows: 0, columns: [], features: [], target: null, classes: null, split: { method: "none", seed: null, fraction: null } }
      : null,
    training: { settings: plain(settings), seed, seeded: false, effective: null, recoveries: null },
    environment: { dlway: { version: APP_VERSION.version, commit: null, buildTime: null }, runtime: "browser", browser: null, tfjs: null, gpu: null, python: null },
    project: { git: null },
    results: { history, metrics, predictions: null },
    artifacts: { model: str(meta.modelPath) ? { assetId: str(meta.modelAssetId), path: str(meta.modelPath), weightsHash: null } : null },
    notRecorded: [
      { field: "code", reason: `the script that ran was not kept: ${reason}` },
      { field: "data.contentHash", reason: `the rows the run read were not hashed: ${reason}` },
      { field: "environment", reason: `the app version, TensorFlow.js version, backend and GPU were not recorded: ${reason}` },
      { field: "training.seed", reason: seed === null ? `the run was not seeded: ${reason}` : "the run says which seed it was given, but not that it was applied" },
      { field: "artifacts.model.weightsHash", reason: `the weights were not hashed: ${reason}` },
      { field: "project.git", reason: "the project's git state is not recorded" },
    ],
    hash: `sha256:${"0".repeat(64)}`,
  };
  return sealCapsule(base);
}
