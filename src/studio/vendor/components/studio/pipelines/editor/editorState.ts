// What the pipeline editor holds, and how to tell whether two states mean the same thing.

import type { Edge, Node } from "@xyflow/react";
import { stableStringify } from "@/lib/stableStringify";
import { normalizeParameters } from "@/lib/pipelines/parameters";
import { normalizeDescription, normalizeTags } from "@/lib/pipelines/definitions/revisionStore";
import type { PipelineParameter } from "@/lib/pipelines/types";
import { normalizeCanvas, type CanvasObjects } from "@/lib/pipelines/canvasObjects";
import type { OperationNodeData } from "./graphMapping";

export interface EditorState {
  name: string;
  description: string;
  tags: string[];
  nodes: Node<OperationNodeData>[];
  edges: Edge[];
  parameters: PipelineParameter[];
  /** Annotations and groups of steps on the canvas. */
  canvas: CanvasObjects;
}

/**
 * Everything a save would write, as one comparable string — selection and measurement noise from the canvas never enters it, so
 * "unsaved changes" (and an undo step) means something the person actually did.
 */
export function snapshotOf(state: EditorState): string {
  return stableStringify({
    name: state.name,
    description: normalizeDescription(state.description) ?? "",
    tags: normalizeTags(state.tags) ?? [],
    parameters: normalizeParameters(state.parameters) ?? [],
    canvas: normalizeCanvas(state.canvas, state.nodes.map((n) => n.id)),
    nodes: [...state.nodes]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((n) => ({
        id: n.id,
        operationId: n.data.operationId,
        operationVersion: n.data.operationVersion,
        config: n.data.config,
        binding: n.data.binding,
        parameterBindings: n.data.parameterBindings,
        timeoutMs: n.data.timeoutMs,
        retryPolicy: n.data.retryPolicy,
        runAfter: n.data.runAfter,
        onFailure: n.data.onFailure,
        breakpoint: n.data.breakpoint,
        comment: n.data.comment,
        x: Math.round(n.position.x),
        y: Math.round(n.position.y),
      })),
    edges: state.edges.map((e) => [e.source, e.sourceHandle ?? null, e.target, e.targetHandle ?? null]).sort(),
  });
}
