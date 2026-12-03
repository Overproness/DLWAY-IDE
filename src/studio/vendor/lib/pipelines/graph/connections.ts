// Wiring steps together without drawing: for one input of a step, which outputs of other steps could feed it, and the edge list after
// choosing one (or none). The rules are the ones the canvas enforces while dragging a wire — compatible kinds, never a step to itself,
// one wire into an input — plus one the canvas can't show at a glance: a wire that would close a loop is not offered.

import { portsOf } from "../adapters/registry";
import { createKindResolver, portKindsCompatible } from "./portKinds";
import type { PortKind } from "../types";

export interface WireNode {
  id: string;
  operationId: string;
  config: unknown;
}

/** A wire as the editor holds it (React Flow's edge, reduced to what matters here). */
export interface WireEdge {
  id?: string;
  source: string;
  sourceHandle?: string | null;
  target: string;
  targetHandle?: string | null;
}

export interface WireChoice {
  nodeId: string;
  port: string;
  kind: PortKind;
}

const targetPortOf = (e: WireEdge) => e.targetHandle ?? "primary";
const sourcePortOf = (e: WireEdge) => e.sourceHandle ?? "output";

/** Everything downstream of `from` — the steps a new wire from them back into `from` would loop through. */
function downstreamOf(from: string, edges: WireEdge[]): Set<string> {
  const next = new Map<string, string[]>();
  for (const e of edges) next.set(e.source, [...(next.get(e.source) ?? []), e.target]);
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length > 0) {
    for (const id of next.get(queue.shift()!) ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }
  return seen;
}

/** The outputs that may be wired into `targetNodeId`'s `targetPort`. Empty when the step or port is unknown. */
export function wireChoices(nodes: WireNode[], edges: WireEdge[], targetNodeId: string, targetPort: string): WireChoice[] {
  const target = nodes.find((n) => n.id === targetNodeId);
  const wanted = target ? portsOf(target.operationId, target.config)?.inputs.find((p) => p.name === targetPort)?.kind : undefined;
  if (!target || !wanted) return [];
  // What comes out of a control step (Branch, Merge) is whatever went in, so a wire's real kind is found by following it back.
  const kindOf = createKindResolver(
    nodes.map((n) => ({ id: n.id, operationId: n.operationId, config: n.config })),
    edges.map((e) => ({ sourceNodeId: e.source, sourcePort: sourcePortOf(e), targetNodeId: e.target, targetPort: targetPortOf(e) })),
  );
  const loops = downstreamOf(targetNodeId, edges);
  const choices: WireChoice[] = [];
  for (const node of nodes) {
    if (node.id === targetNodeId || loops.has(node.id)) continue;
    for (const out of portsOf(node.operationId, node.config)?.outputs ?? []) {
      const kind = kindOf(node.id, out.name) ?? out.kind;
      if (portKindsCompatible(kind, wanted)) choices.push({ nodeId: node.id, port: out.name, kind });
    }
  }
  return choices;
}

/** Where `targetPort` of `targetNodeId` is fed from now, if anywhere. */
export function currentWire(edges: WireEdge[], targetNodeId: string, targetPort: string): WireEdge | undefined {
  return edges.find((e) => e.target === targetNodeId && targetPortOf(e) === targetPort);
}

let counter = 0;

/** The edges after wiring `source` into `targetNodeId`'s `targetPort` (replacing what fed it), or after leaving it unconnected when `source` is null. */
export function withWire(edges: WireEdge[], targetNodeId: string, targetPort: string, source: { nodeId: string; port: string } | null): WireEdge[] {
  const rest = edges.filter((e) => !(e.target === targetNodeId && targetPortOf(e) === targetPort));
  if (!source) return rest;
  return [...rest, { id: `e-${Date.now().toString(36)}-${++counter}`, source: source.nodeId, sourceHandle: source.port, target: targetNodeId, targetHandle: targetPort }];
}
