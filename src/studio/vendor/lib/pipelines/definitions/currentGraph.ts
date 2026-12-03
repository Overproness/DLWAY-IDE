// The graph a person sees when they open a pipeline: its saved draft, else its published revision.

import type { PipelineDefinition, PipelineEdge, PipelineNode, PipelineParameter } from "../types";
import { getRevision } from "./revisionStore";

export interface CurrentGraph {
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameters: PipelineParameter[];
  layout: Record<string, { x: number; y: number }>;
  source: "draft" | "published";
  /** The published revision's number, when the graph came from one. */
  revisionNumber?: number;
}

export async function currentGraph(definition: PipelineDefinition): Promise<CurrentGraph | null> {
  if (definition.draft) {
    return { nodes: definition.draft.nodes, edges: definition.draft.edges, parameters: definition.draft.parameters ?? [], layout: definition.draft.layout, source: "draft" };
  }
  if (definition.publishedRevisionId) {
    const revision = await getRevision(definition.publishedRevisionId);
    if (revision) return { nodes: revision.nodes, edges: revision.edges, parameters: revision.parameterSchema ?? [], layout: {}, source: "published", revisionNumber: revision.revisionNumber };
  }
  return null;
}
