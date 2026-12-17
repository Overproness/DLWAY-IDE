// Taking a run out of a project as a capsule file, and putting one into a project (M4, §5.5). The file's own checks are in capsuleArchive.ts; this is what needs the project: the run's
// record, the script's blob, the model, the rows of the dataset version and the new records an import makes.

import { readBrowserModelArtifact, registerBrowserModel } from "@/lib/ml/browserModels";
import { getAsset, getProjectAssets, upsertAsset } from "@/lib/project-store";
import { projectBlobs } from "../capsule/blobs";
import { rowMatrix } from "../capsule/capture";
import { capsuleOfRun } from "../capsule/read";
import type { Capsule } from "../capsule/schema";
import { capsuleCard } from "../card";
import { methodsOf } from "../methods";
import { currentDataHash, currentDataRowsHashed } from "../verify/data";
import { verificationsOf } from "../verify/record";
import { archiveName, capsuleZipBlob, packCapsule, readCapsuleZip, unpackCapsule, type CapsuleBundle } from "./capsuleArchive";

export type ExportResult = { ok: true; blob: Blob; name: string; leftOut: { path: string; reason: string }[] } | { ok: false; reason: string };

/** A run as a capsule file. `includeData` carries the rows the run read, when they are still the rows it read. */
export async function exportRunCapsule(projectId: string, runAssetId: string, options: { includeData: boolean; includeModel: boolean }): Promise<ExportResult> {
  const asset = getAsset(runAssetId, projectId);
  if (!asset) return { ok: false, reason: "That run is not in this project." };
  const read = await capsuleOfRun(asset, projectId);
  if (!read) return { ok: false, reason: "That is not a run of the Model Builder." };
  const { capsule } = read;
  const design = (asset.metadata?.design ?? null) as CapsuleBundle["design"];
  const code = capsule.code ? await projectBlobs(projectId).get(capsule.code.blob) : null;

  let rows: CapsuleBundle["rows"] = null;
  if (options.includeData && capsule.data?.datasetId && capsule.data.versionId) {
    const now = await currentDataRowsHashed(projectId, capsule.data.datasetId, capsule.data.versionId);
    // Only the rows the run read go in: a version that changed since would make a capsule that says one thing and carries another.
    if (now.ok && (!capsule.data.contentHash || now.contentHash === capsule.data.contentHash)) rows = { columns: now.headers, rows: rowMatrix(now.headers, now.records) };
  }

  const modelPath = capsule.artifacts.model?.path ?? null;
  const model = options.includeModel && modelPath ? await readBrowserModelArtifact(projectId, modelPath) : null;

  const methodsDesign = design ? { nodes: design.nodes as { id?: unknown; type?: unknown; config?: Record<string, unknown> }[], training: design.training } : null;
  const name = typeof asset.metadata?.modelName === "string" && asset.metadata.modelName ? asset.metadata.modelName : asset.name;
  const packed = await packCapsule(
    { capsule, code, design, rows, model, methods: methodsOf(capsule, methodsDesign), card: capsuleCard(capsule, methodsDesign, { name, verifications: verificationsOf(asset.metadata) }) },
    { includeData: options.includeData, includeModel: options.includeModel },
  );
  return { ok: true, blob: await capsuleZipBlob(packed), name: archiveName(name, capsule.run.finishedAt ?? Date.now()), leftOut: packed.leftOut };
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
export const toCsv = (columns: string[], rows: unknown[][]) => `${[columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\n")}\n`;

/** Puts the rows of a capsule into the Data Hub as a dataset of their own. The data comes back the way the Data Hub reads a CSV, which can type a value differently from what the run
 *  read; the caller compares the hash and says so when it does. */
async function createDataset(projectId: string, name: string, columns: string[], rows: unknown[][]): Promise<{ datasetId: string; versionId: string; versionNumber: number } | null> {
  try {
    const { useDatasetStore } = await import("@/lib/dataHub/store/datasetStore");
    const { putBlob } = await import("@/lib/dataHub/storage/opfs");
    const store = useDatasetStore.getState();
    if (store.projectId !== projectId) await store.load(projectId);
    const dataset = await useDatasetStore.getState().addDataset({ name, kind: "tabular", origin: "data_hub" });
    const csv = toCsv(columns, rows);
    const stored = await putBlob(projectId, new File([csv], "data.csv", { type: "text/csv" }));
    const version = await useDatasetStore.getState().addVersion(dataset.id, {
      createdBy: "import",
      assets: [{ treeId: "", path: "data.csv", parentPath: "", name: "data.csv", nameLower: "data.csv", kind: "file", role: "primary", formatId: "csv", blob: { hash: stored.hash, size: stored.size, contentType: "text/csv" }, addedAt: Date.now() }],
      primaryAssetPath: "data.csv",
      stats: { fileCount: 1, totalBytes: stored.size, rowCount: rows.length, columnCount: columns.length },
      label: "from a capsule",
    });
    return { datasetId: dataset.id, versionId: version.id, versionNumber: version.versionNumber };
  } catch {
    return null;
  }
}

export type ImportResult =
  | { ok: true; runAssetId: string; modelPath: string | null; alreadyThere: boolean; data: "imported-same" | "imported-different" | "not-imported" | "not-in-capsule"; notes: string[] }
  | { ok: false; reason: string };

/** Reads a capsule file and adds its run to the project: the design as a model design, the rows as a dataset, the model, and the run with its capsule, ready to verify. */
export async function importCapsuleFile(projectId: string, file: Blob): Promise<ImportResult> {
  const read = await readCapsuleZip(file);
  if (!read.ok) return read;
  const unpacked = await unpackCapsule(read.files);
  if (!unpacked.ok) return unpacked;
  const { bundle } = unpacked;
  const { capsule } = bundle;
  const notes: string[] = [];

  const existing = getProjectAssets(projectId).find((asset) => asset.type === "trainingRun" && (asset.metadata?.importedFromCapsule as { hash?: string } | undefined)?.hash === capsule.hash);
  if (existing) return { ok: true, runAssetId: existing.id, modelPath: typeof existing.metadata.modelPath === "string" ? existing.metadata.modelPath : null, alreadyThere: true, data: "not-in-capsule", notes: ["This capsule was imported before; it is the run you already have."] };

  if (capsule.code && bundle.code !== null) {
    const stored = await projectBlobs(projectId).put(bundle.code);
    if (stored !== capsule.code.hash) return { ok: false, reason: "The script could not be kept in this project." };
  } else notes.push("The capsule has no script, so it can only be verified with today's code.");

  // The rows, as a dataset of their own.
  let dataset: { datasetId: string; versionId: string; versionNumber: number } | null = null;
  let data: Extract<ImportResult, { ok: true }>["data"] = "not-in-capsule";
  if (bundle.rows && capsule.data) {
    dataset = await createDataset(projectId, `${capsule.data.name} (from a capsule)`, bundle.rows.columns, bundle.rows.rows);
    if (!dataset) {
      data = "not-imported";
      notes.push("The rows could not be added to the Data Hub, so the run cannot be repeated here.");
    } else {
      const now = await currentDataHash(projectId, dataset.datasetId, dataset.versionId);
      data = now.ok && now.contentHash === capsule.data.contentHash ? "imported-same" : "imported-different";
      if (data === "imported-different") notes.push("The Data Hub read the rows back a little differently (a value was typed another way), so Verify will say the data changed.");
    }
  } else if (capsule.data) notes.push("The capsule has no rows: add the data the run read, or Verify cannot run.");

  const modelName = typeof bundle.design?.training.modelName === "string" ? bundle.design.training.modelName : (bundle.model?.modelName ?? "imported model");
  const graph = bundle.design
    ? upsertAsset({ type: "modelGraph", name: `${modelName} (from a capsule)`, status: "ready", module: "modelBuilder", inputs: [], metadata: { graph: { nodes: bundle.design.nodes, connections: bundle.design.connections, training: bundle.design.training }, fromCapsule: capsule.hash } }, projectId)
    : null;

  // The run's own record comes first, so the model can name it.
  const rewritten: Capsule = {
    ...capsule,
    run: { ...capsule.run, projectId },
    design: capsule.design ? { ...capsule.design, modelGraphId: graph?.id ?? null } : null,
    data: capsule.data ? { ...capsule.data, datasetId: dataset?.datasetId ?? null, versionId: dataset?.versionId ?? null, versionNumber: dataset?.versionNumber ?? capsule.data.versionNumber } : null,
  };
  const run = upsertAsset(
    {
      type: "trainingRun",
      name: `${modelName}, training`,
      status: "ready",
      module: "modelBuilder",
      inputs: [graph?.id].filter((id): id is string => !!id),
      metadata: {
        engine: "tfjs",
        kind: "train",
        method: "from-scratch",
        modelGraphId: graph?.id,
        datasetAssetId: dataset?.datasetId,
        ...(dataset ? { dataVersionId: dataset.versionId, datasetVersionNumber: dataset.versionNumber } : null),
        ...(bundle.design ? { design: bundle.design } : null),
        modelName,
        hyperparams: Object.fromEntries(["epochs", "batchSize", "shuffle", "seed", "runSeed"].filter((key) => capsule.training.settings[key] !== undefined).map((key) => [key, capsule.training.settings[key]])),
        epochsCompleted: capsule.results.history[capsule.results.history.length - 1]?.epoch ?? 0,
        metrics: capsule.results.metrics,
        history: capsule.results.history,
        durationMs: capsule.run.startedAt !== null && capsule.run.finishedAt !== null ? capsule.run.finishedAt - capsule.run.startedAt : undefined,
        ranAt: capsule.run.finishedAt ?? Date.now(),
        capsule: rewritten,
        importedFromCapsule: { hash: capsule.hash, at: Date.now() },
      },
    },
    projectId,
  )!;

  let modelPath: string | null = null;
  if (bundle.model) {
    const registered = await registerBrowserModel(projectId, bundle.model, { module: "modelBuilder", inputs: [run.id], metadata: { source: "capsule", trainingRunId: run.id, ...(graph ? { modelGraphId: graph.id } : null), taskType: bundle.model.heads?.[0]?.taskType ?? (bundle.model.modality.output === "regression" ? "regression" : "classification") } });
    if (registered) {
      modelPath = `browser:${registered.asset.id}`;
      upsertAsset({ ...(getAsset(run.id, projectId) ?? run), metadata: { modelPath, modelAssetId: registered.asset.id, capsule: { ...rewritten, artifacts: { model: { ...(rewritten.artifacts.model ?? { weightsHash: null }), assetId: registered.asset.id, path: modelPath } } } } }, projectId);
    }
  } else notes.push("The capsule has no model; verifying it makes one.");

  return { ok: true, runAssetId: run.id, modelPath, alreadyThere: false, data, notes };
}
