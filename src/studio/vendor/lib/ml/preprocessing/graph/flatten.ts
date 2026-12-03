import type { PreprocessingGraph } from "./types";
import type { PipelineStep, PreprocessingPipeline } from "../types";
import { getTransform } from "../registry";

export interface FlattenResult {
  pipeline: PreprocessingPipeline;
  inputDatasetId: string;
  inputDatasetName: string;
}

/** Flattens the graph's chain ending at `endNodeId` back into a legacy linear PipelineStep[] for
 *  Model Builder's inference-replay path (inferencePipelineAdapter.ts), which only understands
 *  single-input pipelines. Walks backward through each node's FIRST input edge only — a join or
 *  union along the way can't be represented (the old runner has no concept of a second live
 *  input), so this throws in that case rather than silently emitting a wrong pipeline; extending
 *  inferencePipelineAdapter.ts to replay multiInput steps against a snapshotted secondary branch
 *  is tracked as follow-up work, not attempted here. */
export function flattenGraphToPipeline(graph: PreprocessingGraph, endNodeId: string, pipelineName: string): FlattenResult {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const steps: PipelineStep[] = [];
  let cursor = byId.get(endNodeId);
  let inputDatasetId: string | undefined;
  let inputDatasetName: string | undefined;

  while (cursor) {
    if (cursor.data.kind === "source") {
      inputDatasetId = cursor.data.datasetId;
      inputDatasetName = cursor.data.datasetName;
      break;
    }
    if (cursor.data.kind === "output") {
      const inEdge = graph.edges.find((e) => e.target === cursor!.id);
      cursor = inEdge ? byId.get(inEdge.source) : undefined;
      continue;
    }
    const transform = getTransform(cursor.data.transformId);
    if (transform?.multiInput) {
      throw new Error(
        `"${transform.name}" combines two datasets and can't be saved for Model Builder yet, remove it from this chain or materialize its output as a new dataset first.`,
      );
    }
    steps.unshift({
      id: cursor.id,
      transformId: cursor.data.transformId,
      params: cursor.data.params,
      enabled: cursor.data.enabled,
      label: cursor.data.label,
    });
    const inEdge = graph.edges.find((e) => e.target === cursor!.id);
    cursor = inEdge ? byId.get(inEdge.source) : undefined;
  }

  if (!inputDatasetId || !inputDatasetName) {
    throw new Error("Couldn't trace this node's chain back to a source dataset.");
  }

  const now = Date.now();
  const pipeline: PreprocessingPipeline = {
    id: graph.id,
    name: pipelineName,
    steps,
    fittedStates: {},
    version: graph.version,
    createdAt: graph.createdAt,
    updatedAt: now,
    inputDatasetId,
    targetColumns: graph.targetColumns,
  };
  return { pipeline, inputDatasetId, inputDatasetName };
}
