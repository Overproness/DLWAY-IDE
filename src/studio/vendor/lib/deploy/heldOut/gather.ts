// Finding the held-out rows to score a bundle on, and the score the Evaluate step recorded for them. The rows are read from the dataset version the preprocessing was fitted on (when visitors
// enter the data's own values) or from the version the model was evaluated on (when the model reads prepared numbers), through the Data Hub's query engine, and are the ones the data's
// "split" column marks as test (or validation, when there is no test). Nothing is written, and a model nobody evaluated, or data nobody split, is a reason and not an error.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import { partOf } from "@/lib/dataHub/integrity/context";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { frameToRecords } from "@/lib/pipelines/assets/loadVersionFrame";
import { registerDatasetVersionTable } from "@/lib/pipelines/assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "@/lib/pipelines/assets/resolveDatasetVersion";
import { getAsset, getAssetsByType, type ProjectAsset } from "@/lib/project-store";
import { trainedOn } from "../lineage";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import type { ModelSignature } from "../signature/types";
import type { HeldOutInput, HeldOutRow, RecordedScore } from "./score";

/** Rows scored at most: a held-out set can be tens of thousands of rows, and each is run through the model one at a time, as a visitor's is. */
export const HELD_OUT_LIMIT = 1000;
/** A dataset version larger than this is not read into the tab to score a few rows of it. */
const READ_LIMIT = 200_000;

export type Gathered = { ok: true; input: HeldOutInput } | { ok: false; reason: string; /** Nothing to say: the model is not one this check is about. */ quiet?: boolean };

/** The score the Evaluate step (or Model Builder) recorded for a model on its held-out rows, test rows first. */
export function recordedScore(projectId: string, modelAssetId: string): { score: RecordedScore; record: ProjectAsset } | null {
  const records = getAssetsByType("evaluationRun", projectId).filter((a) => a.status !== "archived" && a.metadata?.modelAssetId === modelAssetId && !a.metadata?.head && (a.metadata?.partition === "test" || a.metadata?.partition === "val"));
  // Newest first already; the test rows are the honest ones, so they win over validation rows however old.
  const ordered = [...records.filter((r) => r.metadata.partition === "test"), ...records.filter((r) => r.metadata.partition === "val")];
  for (const record of ordered) {
    const metrics = record.metadata.metrics as { kind?: string; accuracy?: number | null; r2?: number | null } | undefined;
    const rows = (record.metadata.rows as { scored?: number } | undefined)?.scored ?? (metrics as { total?: number } | undefined)?.total ?? 0;
    const partition = record.metadata.partition as "test" | "val";
    if (metrics?.kind === "classification" && typeof metrics.accuracy === "number") return { record, score: { metric: "accuracy", value: metrics.accuracy, rows, label: record.name, partition } };
    if (metrics?.kind === "regression" && typeof metrics.r2 === "number") return { record, score: { metric: "r2", value: metrics.r2, rows, label: record.name, partition } };
  }
  return null;
}

/** Every `step`th row, so that a sample of a held-out set is spread over all of it and is the same sample each time. */
export function evenSample<T>(rows: T[], limit: number): T[] {
  if (rows.length <= limit) return rows;
  const out: T[] = [];
  for (let i = 0; i < limit; i++) out.push(rows[Math.floor((i * rows.length) / limit)]);
  return out;
}

export interface GatherInput {
  projectId: string;
  modelAssetId: string;
  artifact: ModelArtifactFile;
  signature: ModelSignature;
  /** The dataset version the preprocessing was fitted on, when visitors enter the data's own values. Absent: the model reads prepared numbers. */
  rawVersionId?: string;
  /** Targets the preparation changed for good (see `Lowered.changedTargets`): the data's own values of them are not what the model predicts. */
  changedTargets?: string[];
  /** The query engine, or how to start one. Without it the Data Hub's own is started for the read and let go after. */
  engine?: EngineHandle | (() => Promise<EngineHandle>);
  limit?: number;
}

const targetOf = (record: ProjectAsset, model: ProjectAsset | undefined): string | null => {
  const named = record.metadata.targetColumn ?? model?.metadata?.targetColumn;
  return typeof named === "string" && named ? named : null;
};

/** What was read for a model already, so that a page being edited (which rebuilds the bundle at each change) does not read the data again for each. Bounded; keyed by what the read depends on. */
const readBefore = new Map<string, HeldOutInput>();
const REMEMBERED = 8;

/** The held-out rows of a model's data and the score recorded for them, or why there are none. */
export async function gatherHeldOut(input: GatherInput): Promise<Gathered> {
  const { projectId, modelAssetId, artifact, signature } = input;
  if (artifact.modality.input !== "tabular" || signature.input.kind !== "tabular") return { ok: false, reason: "", quiet: true };
  if (signature.outputs.length !== 1 || (artifact.heads?.length ?? 0) > 1) return { ok: false, reason: "", quiet: true };
  const model = getAsset(modelAssetId, projectId);
  if (!model) return { ok: false, reason: "", quiet: true };

  const recorded = recordedScore(projectId, modelAssetId);
  if (!recorded) return { ok: false, reason: "No evaluation of this model on held-out rows is recorded in the project (run an Evaluate step on its test rows), so there is no score to compare the bundle with." };
  const target = targetOf(recorded.record, model);
  if (!target) return { ok: false, reason: "The recorded evaluation does not say which column is the target, so the held-out rows cannot be scored." };

  const raw = signature.input.prep !== undefined;
  if (raw && !input.rawVersionId) return { ok: false, reason: "The page takes the data's own columns, but the data the preprocessing was fitted on is not recorded (the model carries its preparation with it), so there are no rows to enter them from." };
  if (raw && input.changedTargets?.includes(target)) return { ok: false, reason: `The preparation changes "${target}" in a way that cannot be undone, so the model's answers are not in the data's own values and cannot be scored against them.` };
  const trained = trainedOn(projectId, modelAssetId);
  const versionId = raw ? input.rawVersionId : (recorded.record.metadata.dataVersionId ?? trained.versionId);
  if (typeof versionId !== "string") return { ok: false, reason: "The data the model was evaluated on is not recorded, so the held-out rows cannot be found." };
  const datasetId = getAsset(versionId, projectId)?.metadata?.datasetId ?? trained.datasetId;
  if (typeof datasetId !== "string") return { ok: false, reason: "The dataset the held-out rows belong to is no longer in the project." };

  const resolved = await resolveDatasetVersion(projectId, datasetId, { policy: "pinned", versionId });
  if (!resolved.ok) return { ok: false, reason: `The data the held-out rows are in could not be opened: ${resolved.message}` };
  const rowCount = resolved.version.stats?.rowCount;
  if (typeof rowCount === "number" && rowCount > READ_LIMIT) return { ok: false, reason: `The data has ${rowCount.toLocaleString()} rows, more than can be read here to score a sample of them.` };

  const key = [projectId, modelAssetId, versionId, raw, recorded.record.id, recorded.record.updatedAt, input.limit ?? HELD_OUT_LIMIT].join("|");
  const remembered = readBefore.get(key);
  if (remembered) return { ok: true, input: remembered };

  let handle: EngineHandle | null = null;
  let started = false;
  const table = `held-out-${modelAssetId.slice(0, 12)}-${Date.now().toString(36)}`;
  try {
    if (typeof input.engine === "function") handle = await input.engine();
    else if (input.engine) handle = input.engine;
    else {
      const { createEngine } = await import("@/lib/dataHub/engine");
      handle = await createEngine();
      started = true;
    }
    const source = await registerDatasetVersionTable(projectId, resolved.version, handle, table);
    const partition = recorded.score.partition;
    const noSplit = { ok: false as const, reason: `The data has no "split" column marking which rows are held out, so the bundle cannot be scored on them.` };
    const probe = await handle.query(`SELECT * FROM ${source} LIMIT 0`);
    // The column marked as the split in the Schema Editor comes first (M8, D3), whatever it calls the parts; then a column named split.
    const marked = useDatasetStore.getState().datasets[datasetId]?.mlSchema?.roles.find((r) => r.role === "split" && probe.columns.some((c) => c.name === r.name))?.name;
    const column = marked && marked !== "split" ? marked : "split";
    if (!probe.columns.some((c) => c.name === column)) return noSplit;
    const frame = engineResultToDataFrame(await handle.query(column === "split" ? `SELECT * FROM ${source} WHERE "split" = '${partition}'` : `SELECT * FROM ${source}`));
    const isPart = (value: unknown) => (column === "split" ? value === partition : (partOf(value) === "validation" ? "val" : partOf(value)) === partition);
    const all: HeldOutRow[] = frameToRecords(frame).filter((r) => isPart(r[column]));
    if (all.length === 0) return { ok: false, reason: `The data marks no rows as ${partition === "test" ? "test" : "validation"} rows.` };
    if (!frame.columns.some((c) => c.name === target)) {
      return { ok: false, reason: `The data has no "${target}" column (the target the model was evaluated on)${raw ? ", so the held-out rows cannot be scored; a step of the preparation renamed it" : ""}.` };
    }
    const read: HeldOutInput = { recorded: recorded.score, sample: { rows: evenSample(all, input.limit ?? HELD_OUT_LIMIT), target, partition, partitionRows: all.length, form: raw ? "raw" : "features" } };
    readBefore.set(key, read);
    for (const old of [...readBefore.keys()].slice(0, Math.max(0, readBefore.size - REMEMBERED))) readBefore.delete(old);
    return { ok: true, input: read };
  } catch (error) {
    return { ok: false, reason: `The held-out rows could not be read: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    if (handle) {
      await handle.dropFile(table).catch(() => {});
      if (started) await handle.close().catch(() => {});
    }
  }
}
