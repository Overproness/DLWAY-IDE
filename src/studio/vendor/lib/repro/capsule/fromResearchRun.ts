// A Research run read as a capsule (M4, §2.1): the run already records the hashes of its spec, its configuration, its code and its data, the environment it ran in and its results, and
// is frozen when it ends. This reads those into the capsule's shape, so the same views and the same comparison serve both; nothing is added that the run did not record, and a fact it did
// not record is listed as such.

import type { z } from "zod";
import type { runSchema } from "@/lib/research/schemas";
import { plain, sealCapsule } from "./hash";
import { APP_VERSION } from "./environment";
import type { Capsule, CapsuleEpoch } from "./schema";

export type ResearchRun = z.infer<typeof runSchema>;

const HASH = /^sha256:[0-9a-f]{64}$/;
const asHash = (value: string) => (HASH.test(value) ? value : `sha256:${value.replace(/^sha256[:-]/, "").padStart(64, "0").slice(0, 64)}`);

/** The epochs of a run's observations: the training loss and accuracy and the validation loss and accuracy, by epoch. */
function historyOf(run: ResearchRun): CapsuleEpoch[] {
  const byEpoch = new Map<number, CapsuleEpoch>();
  for (const observation of run.history) {
    const name = observation.metric.toLowerCase();
    const kind = name.includes("loss") ? "loss" : name.includes("acc") ? "accuracy" : null;
    if (!kind) continue;
    const key = observation.split === "validation" ? (kind === "loss" ? "valLoss" : "valAccuracy") : observation.split === "train" ? kind : null;
    if (!key) continue;
    const entry = byEpoch.get(observation.epoch) ?? { epoch: observation.epoch };
    entry[key] = observation.value;
    byEpoch.set(observation.epoch, entry);
  }
  return [...byEpoch.values()].sort((a, b) => a.epoch - b.epoch);
}

export async function capsuleOfResearchRun(run: ResearchRun): Promise<Capsule> {
  const history = historyOf(run);
  const last = history[history.length - 1];
  const metrics: Record<string, number> = {};
  if (last) for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"] as const) if (last[key] !== undefined) metrics[key] = last[key]!;
  for (const entry of run.metrics) if (Number.isFinite(entry.value) && metrics[entry.metric.name] === undefined) metrics[entry.metric.name] = entry.value;
  const seed = typeof run.config.seed === "number" && Number.isInteger(run.config.seed) && run.config.seed >= 0 ? run.config.seed : null;
  const env = run.environment;
  // The browser worker and the generated Node program both name TensorFlow.js; the Python runtimes call themselves native (or say Python, PyTorch or scikit-learn).
  const native = !/tensorflow\.js|tfjs|browser/i.test(run.runtime);
  const status: Capsule["run"]["status"] = run.status === "completed" ? "completed" : run.status === "failed" ? "failed" : "stopped";
  // Only a file that is the numbers themselves can stand for the weights. A torch or joblib file carries an identity of its own, so two saves of the same weights are not the same bytes.
  const weights = run.artifacts.find((artifact) => /weights|checkpoint|model/i.test(artifact.kind) && !/\.(pt|pth|joblib|pkl)$/i.test(artifact.path));

  const base: Capsule = {
    capsuleVersion: 1,
    run: { id: run.id, kind: "research", projectId: run.projectId, startedAt: run.startedAt, finishedAt: run.finishedAt, status, verifyOf: env.verifyOf ?? null },
    design: { modelGraphId: null, graphHash: asHash(run.specHash), layers: 0, parameters: null },
    code: { filename: `generation ${run.generationId}`, blob: asHash(run.codeHash), hash: asHash(run.codeHash), generator: "research" },
    data: { datasetId: null, name: "the data the paper's experiment reads", versionId: null, versionNumber: null, treeId: null, contentHash: asHash(run.dataHash), rows: run.predictions.length, columns: [], features: [], target: null, classes: run.classes.length ? run.classes : null, split: { method: "none", seed: null, fraction: null } },
    training: { settings: plain(run.config), seed, seeded: seed !== null, effective: run.finalTraining ? plain(run.finalTraining) : null, recoveries: run.recoveries && run.recoveries.length > 0 ? plain(run.recoveries) : null },
    environment: {
      // A run that recorded which DLWAY it ran in keeps that; an older one is read as the Studio that reads it.
      dlway: env.dlway ? { version: env.dlway, commit: null, buildTime: null } : { version: APP_VERSION.version, commit: APP_VERSION.commit, buildTime: APP_VERSION.buildTime },
      runtime: native ? "native" : "browser",
      browser: null,
      tfjs: native ? null : { version: env.tfjs ?? null, backend: env.backend ?? null, flags: {} },
      gpu: env.gpu ? { vendor: null, architecture: null, description: env.gpu, kind: null } : null,
      python: native ? { version: env.python ?? null, packages: Object.fromEntries(Object.entries(env).filter(([key]) => ["torch", "numpy", "sklearn"].includes(key))), cuda: env.cuda ?? null, device: env.device ?? null, deterministicAlgorithms: env.deterministic ? env.deterministic === "true" : null } : null,
    },
    project: { git: null },
    results: { history, metrics, predictions: null },
    artifacts: { model: weights ? { assetId: null, path: weights.path, weightsHash: asHash(weights.hash) } : null },
    notRecorded: [
      ...(env.gpu ? [] : [{ field: "environment.gpu", reason: "this run did not record a GPU's name" }]),
      { field: "project.git", reason: "the project's git state is not recorded" },
      ...(seed === null ? [{ field: "training.seed", reason: "the run's configuration has no seed" }] : []),
    ],
    hash: `sha256:${"0".repeat(64)}`,
  };
  return sealCapsule(base);
}
