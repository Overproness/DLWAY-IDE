// Pure, synchronous DAG validator — plan §9.1 step 3 and §6.1's "Compiler/validator" layer.
// Deliberately does not execute anything (validation must never run user code or mutate state,
// per §9.1) and does no I/O — it only needs a PipelineRevision and the adapter registry, both
// already in memory. A new, small Kahn's-algorithm implementation, not a shared import from
// lib/ml/preprocessing/graph/graphUtils.ts: that module's topologicalSort operates on PrepFlow's
// unrelated Node<PrepFlowNodeData>/Edge (@xyflow/react) types, not this module's PipelineNode/Edge.

import { getOperationAdapter, portsOf } from "../adapters/registry";
import { createKindResolver, portKindsCompatible } from "./portKinds";
import { variableProblems } from "../variables";
import type { OperationAdapter, PipelineNode, PipelineRevision, ValidateIssue } from "../types";

export interface ValidateGraphResult {
  ok: boolean;
  issues: ValidateIssue[];
  /** Node ids in topological order (over "data" edges only) — present only when ok, so the
   *  coordinator never has to recompute or trust an unvalidated order. */
  topoOrder?: string[];
}

export function validatePipelineGraph(revision: PipelineRevision): ValidateGraphResult {
  const { nodes, edges } = revision;
  const issues: ValidateIssue[] = [];

  const nodeIds = new Set<string>();
  const nodeById = new Map<string, PipelineNode>();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) {
      issues.push({ severity: "error", message: `Duplicate node id "${node.id}".` });
      continue;
    }
    nodeIds.add(node.id);
    nodeById.set(node.id, node);
  }

  const adapterByNodeId = new Map<string, OperationAdapter>();
  for (const node of nodes) {
    const adapter = getOperationAdapter(node.operationId);
    if (!adapter) {
      issues.push({ severity: "error", message: `Node "${node.id}" references unknown operation "${node.operationId}".` });
      continue;
    }
    if (adapter.operationVersion !== node.operationVersion) {
      issues.push({
        severity: "error",
        message: `Node "${node.id}" expects "${node.operationId}" v${node.operationVersion}, but the registered adapter is v${adapter.operationVersion}.`,
      });
      continue;
    }
    adapterByNodeId.set(node.id, adapter);
  }

  for (const edge of edges) {
    if (!nodeById.has(edge.sourceNodeId)) issues.push({ severity: "error", message: `Edge references unknown source node "${edge.sourceNodeId}".` });
    if (!nodeById.has(edge.targetNodeId)) issues.push({ severity: "error", message: `Edge references unknown target node "${edge.targetNodeId}".` });
  }

  // Port existence + ArtifactKind compatibility — only checkable once both endpoints' adapters
  // resolved (a missing/mismatched operation is already reported above; don't double-report).
  // A control step's "Any" output carries whatever was wired into it, so the source's kind is resolved.
  const kindOf = createKindResolver(nodes, edges);
  for (const edge of edges) {
    const sourceAdapter = adapterByNodeId.get(edge.sourceNodeId);
    const targetAdapter = adapterByNodeId.get(edge.targetNodeId);
    if (!sourceAdapter || !targetAdapter) continue;

    const sourceNode = nodeById.get(edge.sourceNodeId)!;
    const targetNode = nodeById.get(edge.targetNodeId)!;
    const sourcePort = portsOf(sourceNode.operationId, sourceNode.config)?.outputs.find((p) => p.name === edge.sourcePort);
    const targetPort = portsOf(targetNode.operationId, targetNode.config)?.inputs.find((p) => p.name === edge.targetPort);
    if (!sourcePort) {
      issues.push({ severity: "error", message: `Node "${edge.sourceNodeId}" has no output port "${edge.sourcePort}".`, portName: edge.sourcePort });
      continue;
    }
    if (!targetPort) {
      issues.push({ severity: "error", message: `Node "${edge.targetNodeId}" has no input port "${edge.targetPort}".`, portName: edge.targetPort });
      continue;
    }
    const sourceKind = kindOf(edge.sourceNodeId, edge.sourcePort) ?? sourcePort.kind;
    if (!portKindsCompatible(sourceKind, targetPort.kind)) {
      issues.push({
        severity: "error",
        message: `Edge "${edge.sourceNodeId}.${edge.sourcePort}" (${sourceKind}) -> "${edge.targetNodeId}.${edge.targetPort}" (${targetPort.kind}) has mismatched artifact kinds.`,
      });
    }
  }

  // A merge picks one of its inputs, so they must all carry the same kind of artifact.
  for (const node of nodes) {
    const passThrough = adapterByNodeId.get(node.id)?.control?.role === "merge" ? (adapterByNodeId.get(node.id)?.control?.passThrough ?? []) : [];
    const kinds = edges
      .filter((e) => e.targetNodeId === node.id && passThrough.includes(e.targetPort))
      .map((e) => kindOf(e.sourceNodeId, e.sourcePort))
      .filter((k): k is NonNullable<typeof k> => !!k && k !== "Any");
    if (new Set(kinds).size > 1) {
      issues.push({ severity: "error", message: `Node "${node.id}" merges inputs of different kinds (${[...new Set(kinds)].join(" and ")}); a merge needs them all to carry the same kind of artifact.` });
    }
  }

  // Cycle detection (Kahn's algorithm) over "data" edges only — a "control" edge (e.g. a future
  // conditional-branch marker) gets referential-integrity checks above but doesn't feed ordering;
  // no branch/merge node type exists yet, so this is a deliberate P1 simplification, not an
  // oversight.
  // "Run after" puts one step behind another without a wire between them, so it orders like one.
  for (const node of nodes) {
    for (const after of node.runAfter ?? []) {
      if (after === node.id) issues.push({ severity: "error", message: `Step "${node.id}" is set to run after itself.` });
      else if (!nodeById.has(after)) issues.push({ severity: "error", message: `Step "${node.id}" is set to run after "${after}", which isn't in the pipeline.` });
    }
  }
  const dataEdges: { sourceNodeId: string; targetNodeId: string }[] = [
    ...edges.filter((e) => e.kind === "data" && nodeById.has(e.sourceNodeId) && nodeById.has(e.targetNodeId)),
    ...nodes.flatMap((n) => (n.runAfter ?? []).filter((after) => after !== n.id && nodeById.has(after)).map((after) => ({ sourceNodeId: after, targetNodeId: n.id }))),
  ];
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const id of nodeIds) {
    inDegree.set(id, 0);
    adjacency.set(id, []);
  }
  for (const edge of dataEdges) {
    adjacency.get(edge.sourceNodeId)!.push(edge.targetNodeId);
    inDegree.set(edge.targetNodeId, (inDegree.get(edge.targetNodeId) ?? 0) + 1);
  }
  const queue = [...nodeIds].filter((id) => (inDegree.get(id) ?? 0) === 0);
  const topoOrder: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    topoOrder.push(id);
    for (const next of adjacency.get(id) ?? []) {
      inDegree.set(next, (inDegree.get(next) ?? 0) - 1);
      if (inDegree.get(next) === 0) queue.push(next);
    }
  }
  if (topoOrder.length !== nodeIds.size) {
    issues.push({ severity: "error", message: "Cycle detected among the graph's data edges." });
  }

  // Variables set by one step and used by another: the name must be free, set once, and the setter must come first.
  for (const message of variableProblems(nodes, edges, revision.parameterSchema)) issues.push({ severity: "error", message });

  // Required-input-port coverage — a coarse heuristic (satisfied by an incoming data edge OR the
  // node declaring its own binding). A fully general version needs per-adapter knowledge of which
  // ports a binding can satisfy, not buildable yet with only one real adapter to validate against.
  for (const node of nodes) {
    const adapter = adapterByNodeId.get(node.id);
    if (!adapter) continue;
    const incomingTargetPorts = new Set(edges.filter((e) => e.targetNodeId === node.id && e.kind === "data").map((e) => e.targetPort));
    for (const port of portsOf(node.operationId, node.config)?.inputs ?? adapter.inputPorts) {
      if (!port.required || incomingTargetPorts.has(port.name) || node.binding) continue;
      issues.push({ severity: "error", message: `Node "${node.id}" is missing a required input for port "${port.name}".`, portName: port.name });
    }
  }

  const ok = issues.every((issue) => issue.severity !== "error");
  return { ok, issues, topoOrder: ok ? topoOrder : undefined };
}
