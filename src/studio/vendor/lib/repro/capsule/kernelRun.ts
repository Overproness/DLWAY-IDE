// The capsule of a Fine-Tune run on a kernel (M4, D7: recorded now; running it again to check it is for later). The script, the rows and the settings are fixed when the run is sent,
// the kernel's Python and GPU come from the look taken at it before, and the epochs and the adapter come back from the run. Nothing here may fail a run: callers treat a
// missing capsule as a run that did not record one.

import { getAsset, upsertAsset } from "@/lib/project-store";
import { projectBlobs } from "./blobs";
import { readProjectGit } from "./git";
import { classesOf, rowsHash } from "./capture";
import { APP_VERSION } from "./environment";
import { hashOf, plain, sealCapsule } from "./hash";
import { CAPSULE_VERSION, type Capsule, type CapsuleEpoch } from "./schema";

/** The Python script's own filename in the run's folder (lib/fineTune/kernel/job.ts). */
const SCRIPT_NAME = "finetune.py";
/** The adapter's weights, as PEFT writes them. */
const WEIGHTS_NAME = /^adapter_model\.(safetensors|bin)$/;

export interface KernelLook {
  python: string | null;
  platform: string | null;
  packages: Record<string, string | null>;
  gpu: string | null;
  gpuMemoryGB: number | null;
}

export interface KernelCapsuleInput {
  projectId: string;
  script: string;
  datasetAssetId: string | null;
  data: { name: string; headers: string[]; records: Record<string, unknown>[]; textColumn: string; labelColumn: string | null; splitColumn: string | null };
  settings: Record<string, unknown>;
  look: KernelLook | null;
}

/** What is kept on the run's record from the moment it is sent. */
export interface KernelCapsuleStart {
  scriptHash: string;
  data: NonNullable<Capsule["data"]>;
  settings: Record<string, unknown>;
  look: KernelLook | null;
}

/** Records what a run is made of, before it is sent. */
export async function startKernelCapsule(input: KernelCapsuleInput): Promise<KernelCapsuleStart> {
  const { data } = input;
  const scriptHash = await projectBlobs(input.projectId).put(input.script);
  let version: { id: string; versionNumber: number; treeId: string | null } | null = null;
  if (input.datasetAssetId) {
    const { useDatasetStore } = await import("@/lib/dataHub/store/datasetStore");
    const store = useDatasetStore.getState();
    const current = store.datasets[input.datasetAssetId]?.currentVersionId;
    const found = current ? store.versions[current] : null;
    if (found) version = { id: found.id, versionNumber: found.versionNumber, treeId: found.treeId ?? null };
  }
  return {
    scriptHash,
    data: {
      datasetId: input.datasetAssetId,
      name: data.name,
      versionId: version?.id ?? null,
      versionNumber: version?.versionNumber ?? null,
      treeId: version?.treeId ?? null,
      contentHash: await rowsHash(data.headers, data.records),
      rows: data.records.length,
      columns: data.headers,
      features: [data.textColumn],
      target: data.labelColumn,
      classes: classesOf(data.records, data.labelColumn),
      // The script holds out a tenth with seed 42 unless the data says which rows are which (hfFineTuneCodeGenerator.ts).
      split: data.splitColumn ? { method: "column", seed: null, fraction: null } : { method: "held-out", seed: 42, fraction: 0.1 },
    },
    settings: plain(input.settings),
    look: input.look,
  };
}

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function epochsOf(raw: unknown): CapsuleEpoch[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const e = entry as Record<string, unknown>;
    const epoch = num(e?.epoch);
    if (epoch === undefined) return [];
    const row: CapsuleEpoch = { epoch };
    for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"] as const) if (num(e[key]) !== undefined) row[key] = e[key] as number;
    return [row];
  });
}

/** Writes the capsule of a run that ended onto its record, from the record itself. Called again when the adapter is brought back later, which adds its weights' hash. */
export async function sealKernelCapsule(runAssetId: string, projectId: string): Promise<Capsule | null> {
  const asset = getAsset(runAssetId, projectId);
  const m = asset?.metadata ?? {};
  const start = m.capsuleStart as KernelCapsuleStart | undefined;
  if (!asset || !start || asset.status === "running") return null;

  const notRecorded: Capsule["notRecorded"] = [
    { field: "training.seed", reason: "the held-out rows are drawn with seed 42, but the new layers are made before the Trainer sets a seed, so a repeat does not start from the same weights" },
  ];
  const git = await readProjectGit();
  if (!git) notRecorded.push({ field: "project.git", reason: "the project has no git repository, or none that could be read" });
  const look = start.look;
  if (!look) notRecorded.push({ field: "environment.python", reason: "the kernel was not looked at before the run was sent" });
  if (!start.data.versionId) notRecorded.push({ field: "data.versionId", reason: "the data had no version in the Data Hub" });

  const bundle = typeof m.adapterBundleAssetId === "string" ? getAsset(m.adapterBundleAssetId, projectId) : null;
  const files = (bundle?.metadata?.files ?? []) as { name: string; hash: string }[];
  const weights = files.find((file) => WEIGHTS_NAME.test(file.name));
  if (!weights) notRecorded.push({ field: "artifacts.model.weightsHash", reason: "the adapter was not brought back into the project" });

  const history = epochsOf(m.history);
  const last = history[history.length - 1];
  const metrics: Record<string, number> = {};
  if (last) for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"] as const) if (last[key] !== undefined) metrics[key] = last[key]!;

  const status = asset.status === "failed" ? "failed" : m.stoppedByUser ? "stopped" : "completed";
  const code = { filename: SCRIPT_NAME, blob: start.scriptHash, hash: start.scriptHash, generator: `hfFineTuneCodeGenerator@${APP_VERSION.version}` };
  const recoveries = Array.isArray(m.recoveries) && m.recoveries.length > 0 ? (m.recoveries as Record<string, unknown>[]) : null;
  const capsule = await sealCapsule({
    capsuleVersion: CAPSULE_VERSION,
    run: { id: runAssetId, kind: "finetune-kernel", projectId, startedAt: num(m.startedAt) ?? null, finishedAt: num(m.finishedAt) ?? null, status, verifyOf: null },
    design: null,
    code,
    data: start.data,
    training: { settings: start.settings, seed: null, seeded: false, effective: (m.finalSettings as Record<string, unknown> | undefined) ?? null, recoveries },
    environment: {
      dlway: { version: APP_VERSION.version, commit: APP_VERSION.commit, buildTime: APP_VERSION.buildTime },
      runtime: "kernel",
      browser: null,
      tfjs: null,
      gpu: look?.gpu ? { vendor: null, architecture: null, description: look.gpu, kind: null } : null,
      python: look
        ? { version: look.python, packages: Object.fromEntries(Object.entries(look.packages).filter((entry): entry is [string, string] => typeof entry[1] === "string")), cuda: null, device: look.gpu ?? "cpu", deterministicAlgorithms: null }
        : null,
    },
    project: { git },
    results: { history, metrics, predictions: null },
    artifacts: { model: bundle ? { assetId: bundle.id, path: null, weightsHash: weights ? `sha256:${weights.hash.replace(/^sha256[-:]/, "")}` : null } : null },
    notRecorded,
    hash: await hashOf(""),
  });
  upsertAsset({ ...asset, metadata: { capsule } }, projectId);
  return capsule;
}
