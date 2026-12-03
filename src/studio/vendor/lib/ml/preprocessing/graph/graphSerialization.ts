// The P0 "verify PrepFlow persistence strategy" spike. Proves that a full multi-source PrepFlow
// graph — including a join/union fed by two source nodes — round-trips through plain JSON and
// then re-executes correctly via the real, unmodified graphRunner.ts, without flattening it into
// the legacy linear pipeline format (which flatten.ts hard-rejects for any multiInput node — see
// its own throw at "combines two datasets and can't be saved for Model Builder yet").
//
// P0 spike only — no strict-mode required-output validation, no fitted-state capture (both
// explicitly P2 scope per plan §7.4: "Add strict execution mode with required-output checks...
// Capture fitted states from fit/transform execution"). This does not persist anywhere; callers
// decide storage (P1 adds the actual definition/revision store).
//
// Field allowlist grounded directly in @xyflow/system's NodeBase/EdgeBase declarations
// (node_modules/@xyflow/system/dist/esm/types/{nodes,edges}.d.ts) — keeps every structural field a
// headless re-run needs, drops every transient/UI-only field a fresh load of the editor recomputes
// anyway (selected, dragging, measured, width/height, zIndex, style, handles, ...). targetHandle is
// load-bearing: graphUtils.ts's incomingEdgesOrdered sorts by it, which is exactly what makes a
// join's "left"/"right" ports deterministic — dropping it would silently swap join sides on reload.

import type { Edge } from "@xyflow/react";
import type { PrepFlowNode, PrepFlowNodeData } from "./types";

interface SerializedNode {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: PrepFlowNodeData;
}

interface SerializedEdge {
  id: string;
  type?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  data?: Record<string, unknown>;
}

export interface SerializedGraph {
  formatVersion: 1;
  nodes: SerializedNode[];
  edges: SerializedEdge[];
}

export function serializeGraph(nodes: PrepFlowNode[], edges: Edge[]): SerializedGraph {
  return {
    formatVersion: 1,
    nodes: nodes.map((n) => ({ id: n.id, type: n.type, position: { x: n.position.x, y: n.position.y }, data: n.data })),
    edges: edges.map((e) => ({
      id: e.id,
      type: e.type,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
      data: e.data,
    })),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns null (never throws) for malformed top-level input — the same "fall back gracefully"
 *  contract this codebase's other deserializers use (e.g. loadDatasetSource.ts). Does not deep-
 *  validate every node/edge field; that's more than a persistence-strategy spike needs to prove. */
export function deserializeGraph(json: unknown): { nodes: PrepFlowNode[]; edges: Edge[] } | null {
  if (!isPlainObject(json)) return null;
  if (json.formatVersion !== 1) return null;
  if (!Array.isArray(json.nodes) || !Array.isArray(json.edges)) return null;

  const serializedNodes = json.nodes as SerializedNode[];
  const serializedEdges = json.edges as SerializedEdge[];

  const nodes: PrepFlowNode[] = serializedNodes.map(
    (n): PrepFlowNode => ({ id: n.id, type: n.type, position: n.position, data: n.data }),
  );
  const edges: Edge[] = serializedEdges.map(
    (e): Edge => ({
      id: e.id,
      type: e.type,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
      data: e.data,
    }),
  );

  return { nodes, edges };
}
