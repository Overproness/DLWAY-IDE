// The capsule of a Model Builder run, from the pieces the Builder has when it asks for a run (`startFor`) and when the run ends and its model is kept (`finishFor`).

import { collectOutputHeads, resolveFeatureHeaders, type BoundDataset } from "@/components/studio/builder/tfCodeGenerator";
import { isClassicalGraph } from "@/components/studio/builder/classicalCodeGenerator";
import type { BuilderNodeData } from "@/components/studio/builder/types";
import { asSeed } from "../seed";
import { projectBlobs, type CapsuleBlobs } from "./blobs";
import { readProjectGit } from "./git";
import { captureStart, finishCapsule, parameterCount, weightsHashOf, type BrowserFacts } from "./capture";
import { APP_VERSION } from "./environment";
import type { Capsule, CapsuleEpoch, CapsuleStart } from "./schema";

export interface BuilderStartInput {
  code: string;
  filename: string;
  modelGraphId: string | null;
  nodes: unknown[];
  connections: unknown[];
  /** The training settings the run was asked for, with the seed it draws from as `runSeed`. */
  training: Record<string, unknown>;
  dataset: { datasetId: string | null; versionId: string | null; versionNumber: number | null; treeId?: string | null; name: string; headers: string[]; records: Record<string, unknown>[] } | null;
  verifyOf?: string | null;
}

const FALLBACK_VALIDATION_SPLIT = 0.2;

/** What a Builder run is made of, fixed when it is asked for. */
export async function startFor(input: BuilderStartInput): Promise<CapsuleStart> {
  const nodes = input.nodes as BuilderNodeData[];
  const heads = collectOutputHeads(nodes);
  const bound = input.dataset ? ({ name: input.dataset.name, headers: input.dataset.headers, rows: [], records: input.dataset.records } as unknown as BoundDataset) : null;
  const seed = asSeed(input.training.runSeed) ?? asSeed(input.training.seed) ?? null;
  return captureStart({
    kind: isClassicalGraph(nodes) ? "builder-classical" : "builder-tfjs",
    filename: input.filename,
    code: input.code,
    appVersion: APP_VERSION.version,
    design: { modelGraphId: input.modelGraphId, nodes: input.nodes, connections: input.connections },
    data: input.dataset
      ? {
          ...input.dataset,
          features: resolveFeatureHeaders(bound, heads),
          target: heads[0]?.targetColumn ?? input.dataset.headers[input.dataset.headers.length - 1] ?? null,
          holdOut: { seed: asSeed(input.training.splitSeed) ?? seed ?? 42, fraction: FALLBACK_VALIDATION_SPLIT },
        }
      : null,
    settings: input.training,
    seed,
    verifyOf: input.verifyOf ?? null,
  });
}

export interface BuilderFinishInput {
  start: CapsuleStart;
  runId: string;
  projectId: string;
  startedAt: number | null;
  finishedAt: number | null;
  epochs: CapsuleEpoch[];
  runInfo: Record<string, unknown> | null;
  browser: BrowserFacts | null;
  /** The model the run made: the file TensorFlow.js wrote, or only its place when the worker wrote it to the project folder. */
  model: { assetId: string | null; path: string | null; artifact?: { weightDataBase64?: unknown; weightSpecs?: unknown } | null; /** The hash of what was saved, for a model that is not TensorFlow.js weights. */ weightsHash?: string | null } | null;
  metrics?: Record<string, number>;
  blobs?: CapsuleBlobs;
}

/** The capsule of a Builder run that ended. */
export async function finishFor(input: BuilderFinishInput): Promise<Capsule> {
  const artifact = input.model?.artifact ?? null;
  const stored = input.model?.weightsHash?.replace(/^sha256-/, "sha256:") ?? null;
  const saved = stored && /^sha256:[0-9a-f]{64}$/.test(stored) ? stored : null;
  return finishCapsule({
    start: input.start,
    run: { id: input.runId, projectId: input.projectId, startedAt: input.startedAt, finishedAt: input.finishedAt, status: "completed" },
    epochs: input.epochs,
    runInfo: input.runInfo,
    browser: input.browser,
    appVersion: APP_VERSION,
    model: input.model ? { assetId: input.model.assetId, path: input.model.path, weightsHash: artifact ? await weightsHashOf(artifact) : saved, parameters: artifact ? parameterCount(artifact.weightSpecs) : null } : null,
    ...(input.metrics ? { metrics: input.metrics } : {}),
    blobs: input.blobs ?? projectBlobs(input.projectId),
    git: await readProjectGit(),
  });
}
