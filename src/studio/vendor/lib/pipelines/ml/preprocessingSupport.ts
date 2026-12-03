// Shared plumbing for the fit-on-train / apply-fitted preprocessing steps.
//
// Self-registers the transform registry so a run never depends on which panels were opened.
import "@/lib/ml/preprocessing/transforms/index";

import { getAsset } from "@/lib/project-store";
import { getTransform } from "@/lib/ml/preprocessing/registry";
import { flattenGraphToPipeline } from "@/lib/ml/preprocessing/graph/flatten";
import { deserializeGraph, type SerializedGraph } from "@/lib/ml/preprocessing/graph/graphSerialization";
import type { Column, DataFrame, PreprocessingPipeline } from "@/lib/ml/preprocessing/types";

/** What PrepFlowPanel's save stores at a `prepFlow` asset's `metadata.graph`. */
interface SavedPrepFlowGraph extends SerializedGraph {
  outputNodeId?: string;
  targetColumns?: string[];
}

export type LinearPipelineResult =
  | { ok: true; pipeline: PreprocessingPipeline; assetName: string; targetColumn?: string; sourceDatasetId: string }
  | { ok: false; message: string };

/** A saved PrepFlow workflow as the linear chain of steps that leads to its output node. Only a chain
 *  can be fitted once and replayed elsewhere: a join or union needs a second dataset every time, so
 *  it is refused with the reason rather than silently flattened away. */
export function loadLinearPipeline(projectId: string, prepFlowAssetId: string, pinned?: Record<string, unknown>): LinearPipelineResult {
  const asset = getAsset(prepFlowAssetId, projectId);
  const raw = (pinned?.[prepFlowAssetId] ?? asset?.metadata?.graph) as SavedPrepFlowGraph | undefined;
  if (!asset || asset.type !== "prepFlow") return { ok: false, message: `PrepFlow workflow "${prepFlowAssetId}" no longer exists in this project.` };
  if (!raw) return { ok: false, message: `PrepFlow workflow "${asset.name}" has no saved graph, open it in PrepFlow and save it again.` };
  if (!raw.outputNodeId) return { ok: false, message: `PrepFlow workflow "${asset.name}" has no designated output node.` };
  const graph = deserializeGraph(raw);
  if (!graph) return { ok: false, message: `PrepFlow workflow "${asset.name}"'s saved graph is invalid.` };

  try {
    const flattened = flattenGraphToPipeline(
      { id: asset.id, name: asset.name, nodes: graph.nodes, edges: graph.edges, version: 1, createdAt: asset.createdAt, updatedAt: asset.updatedAt, targetColumns: raw.targetColumns },
      raw.outputNodeId,
      asset.name,
    );
    const unknown = flattened.pipeline.steps.find((s) => s.enabled && !getTransform(s.transformId));
    if (unknown) return { ok: false, message: `PrepFlow workflow "${asset.name}" uses an unknown step "${unknown.transformId}".` };
    if (!flattened.pipeline.steps.some((s) => s.enabled)) return { ok: false, message: `PrepFlow workflow "${asset.name}" has no enabled steps to fit.` };
    const targetColumn = raw.targetColumns?.[0];
    // Target-aware steps (target encoding, SMOTE, …) read the target through an internal param, exactly
    // as PrepFlow's own graph runner supplies it.
    const pipeline: PreprocessingPipeline = {
      ...flattened.pipeline,
      steps: flattened.pipeline.steps.map((s) => ({ ...s, params: { ...s.params, _targetColumn: targetColumn } })),
    };
    return { ok: true, pipeline, assetName: asset.name, targetColumn, sourceDatasetId: flattened.inputDatasetId };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/** The rows at `indexes`, in that order, without the excluded columns. */
export function selectRows(df: DataFrame, indexes: number[], excludeColumns: string[] = []): DataFrame {
  const columns: Column[] = df.columns
    .filter((c) => !excludeColumns.includes(c.name))
    .map((c) => ({ name: c.name, type: c.type, values: indexes.map((i) => c.values[i]) }));
  return { columns, rowCount: indexes.length };
}

/** Stacks frames that must have identical columns (same names, same order). */
export function concatFrames(frames: DataFrame[]): { ok: true; df: DataFrame } | { ok: false; message: string } {
  const [first, ...rest] = frames;
  const names = first.columns.map((c) => c.name);
  for (const frame of rest) {
    const other = frame.columns.map((c) => c.name);
    if (other.length !== names.length || other.some((n, i) => n !== names[i])) {
      return { ok: false, message: `The steps produced different columns for different partitions (${names.join(", ")} vs ${other.join(", ")}), so they can't be stacked.` };
    }
  }
  const columns: Column[] = first.columns.map((c, i) => ({ name: c.name, type: c.type, values: frames.flatMap((f) => f.columns[i].values) }));
  return { ok: true, df: { columns, rowCount: frames.reduce((sum, f) => sum + f.rowCount, 0) } };
}
