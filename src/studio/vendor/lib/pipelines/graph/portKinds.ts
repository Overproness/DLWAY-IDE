// Which output port may feed which input port. Kinds must match, except that a `DatasetPartitions`
// or `PredictionDataset` output IS a dataset (a version whose rows carry a split column, or the
// input rows plus predictions), so it may feed a plain `Dataset` input. The reverse never holds:
// a plain dataset has no partitions to train on.
//
// "Any" belongs to control-flow steps (branch, merge): what comes out of one is whatever went in, so
// its real kind is found by following the wire back (see createKindResolver). An "Any" that can't be
// resolved yet (nothing connected) fits anywhere; the run checks the real artifact when it arrives.

import { getOperationAdapter, portsOf } from "../adapters/registry";
import type { ArtifactKind, PortKind } from "../types";

const SUBTYPES: Partial<Record<ArtifactKind, ArtifactKind[]>> = {
  Dataset: ["DatasetPartitions", "PredictionDataset"],
};

export function portKindsCompatible(source: PortKind, target: PortKind): boolean {
  if (source === "Any" || target === "Any") return true;
  return source === target || (SUBTYPES[target]?.includes(source) ?? false);
}

interface KindNode {
  id: string;
  operationId: string;
  /** The step's settings — for a step whose ports depend on them. */
  config?: unknown;
}
interface KindEdge {
  sourceNodeId: string;
  sourcePort: string;
  targetNodeId: string;
  targetPort: string;
}

/** The kind each node's output port really carries: a plain port's own kind, and for an "Any" port the kind
 *  of what is wired into the step's pass-through inputs. */
export function createKindResolver(nodes: KindNode[], edges: KindEdge[]): (nodeId: string, port: string) => PortKind | undefined {
  const operationOf = new Map(nodes.map((n) => [n.id, n.operationId]));
  const configOf = new Map(nodes.map((n) => [n.id, n.config]));
  const memo = new Map<string, PortKind | undefined>();

  const resolve = (nodeId: string, port: string, visiting: Set<string>): PortKind | undefined => {
    const key = `${nodeId}\u0000${port}`;
    if (memo.has(key)) return memo.get(key);
    const adapter = getOperationAdapter(operationOf.get(nodeId) ?? "");
    const declared = portsOf(operationOf.get(nodeId) ?? "", configOf.get(nodeId))?.outputs.find((p) => p.name === port)?.kind;
    if (declared === undefined) return undefined;
    if (declared !== "Any") return declared;
    if (visiting.has(key)) return "Any"; // a loop is reported by the cycle check; don't recurse forever
    visiting.add(key);
    let kind: PortKind = "Any";
    for (const inputName of adapter?.control?.passThrough ?? adapter?.passThrough ?? []) {
      const incoming = edges.find((e) => e.targetNodeId === nodeId && e.targetPort === inputName);
      const upstream = incoming ? resolve(incoming.sourceNodeId, incoming.sourcePort, visiting) : undefined;
      if (upstream && upstream !== "Any") {
        kind = upstream;
        break;
      }
    }
    visiting.delete(key);
    memo.set(key, kind);
    return kind;
  };

  return (nodeId, port) => resolve(nodeId, port, new Set());
}
