// The capsule of a Fine-Tune run in the browser (M4): the script the worker ran, a hash of the rows it was given, the settings, the epochs and the weights it made. The scripts are
// not seeded, so a repeat can only come out similar. Nothing here may fail the keeping of a run.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { canonicalJson } from "@/lib/portable/hash";
import { projectBlobs, type CapsuleBlobs } from "./blobs";
import { weightsHashOf, parameterCount } from "./capture";
import { APP_VERSION, readBrowserFacts } from "./environment";
import { readProjectGit } from "./git";
import { hashOf, plain, sealCapsule } from "./hash";
import { CAPSULE_VERSION, type Capsule, type CapsuleEpoch } from "./schema";

export interface FineTuneCapsuleInput {
  runId: string;
  projectId: string;
  script: string;
  datasetAssetId: string | null;
  dataName: string;
  /** The rows the worker was given, as given. */
  rows: { train: unknown[]; val: unknown[] };
  target: string | null;
  classes: string[] | null;
  split: "given" | "held-out";
  settings: Record<string, unknown>;
  epochs: { epoch: number; loss?: number; accuracy?: number; valLoss?: number; valAccuracy?: number }[];
  status: "completed" | "stopped" | "failed";
  artifact: ModelArtifactFile | null;
  modelAssetId: string | null;
  startedAt: number | null;
  blobs?: CapsuleBlobs;
}

export async function fineTuneCapsule(input: FineTuneCapsuleInput): Promise<Capsule> {
  const blobs = input.blobs ?? projectBlobs(input.projectId);
  const script = await blobs.put(input.script);
  const history: CapsuleEpoch[] = input.epochs.map(({ epoch, loss, accuracy, valLoss, valAccuracy }) => ({ epoch, ...(loss !== undefined ? { loss } : {}), ...(accuracy !== undefined ? { accuracy } : {}), ...(valLoss !== undefined ? { valLoss } : {}), ...(valAccuracy !== undefined ? { valAccuracy } : {}) }));
  const last = history.at(-1);
  const metrics: Record<string, number> = {};
  if (last) for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"] as const) if (Number.isFinite(last[key])) metrics[key] = last[key]!;
  const browser = await readBrowserFacts().catch(() => null);
  const git = await readProjectGit();
  const notRecorded: Capsule["notRecorded"] = [
    { field: "training.seed", reason: "the fine-tuning scripts are not seeded, so a repeat can only come out similar" },
    { field: "environment.tfjs", reason: "the fine-tune did not record which TensorFlow.js backend it ran on" },
    ...(git ? [] : [{ field: "project.git", reason: "the project has no git repository, or none that could be read" }]),
    ...(input.artifact ? [] : [{ field: "artifacts.model.weightsHash", reason: "the run made no model" }]),
  ];
  return sealCapsule({
    capsuleVersion: CAPSULE_VERSION,
    run: { id: input.runId, kind: "finetune-browser", projectId: input.projectId, startedAt: input.startedAt, finishedAt: Date.now(), status: input.status, verifyOf: null },
    design: null,
    code: { filename: "finetune.js", blob: script, hash: script, generator: `finetune@${APP_VERSION.version}` },
    data: {
      datasetId: input.datasetAssetId,
      name: input.dataName,
      versionId: null,
      versionNumber: null,
      treeId: null,
      contentHash: await hashOf(canonicalJson(plain(input.rows))),
      rows: input.rows.train.length + input.rows.val.length,
      columns: [],
      features: [],
      target: input.target,
      classes: input.classes,
      split: { method: input.split === "given" ? "column" : "held-out", seed: null, fraction: null },
    },
    training: { settings: plain(input.settings), seed: null, seeded: false, effective: null, recoveries: null },
    environment: {
      dlway: APP_VERSION,
      runtime: "browser",
      browser: browser ? { brands: browser.brands, platform: browser.platform, deviceMemoryGB: browser.deviceMemoryGB, cores: browser.cores } : null,
      tfjs: null,
      gpu: browser?.gpu ?? null,
      python: null,
    },
    project: { git },
    results: { history, metrics, predictions: null },
    artifacts: { model: input.artifact ? { assetId: input.modelAssetId, path: null, weightsHash: await weightsHashOf(input.artifact), } : null },
    notRecorded,
    hash: `sha256:${"0".repeat(64)}`,
  });
}
