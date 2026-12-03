// Each step's own validation (plan §9.1 step 3): config shape and whatever an adapter can check
// without executing anything. Shared by run admission and by anything that wants to tell a person
// (or the Copilot) what is wrong with a graph before it runs. Data-dependent checks (columns, row
// counts) stay in the adapter's execute().

import { getOperationAdapter } from "../adapters/registry";
import { operationLabel } from "../operations/operationInfo";
import type { PipelineEdge, PipelineNode, ValidateIssue } from "../types";

/** The most times a step can be tried. */
export const MAX_ATTEMPTS_LIMIT = 5;

/** The longest time limit a step can be given. */
export const MAX_TIME_LIMIT_MS = 24 * 60 * 60 * 1000;

export interface NodeIssue extends ValidateIssue {
  nodeId: string;
}

/** Error-level findings of every node's adapter. Nodes whose operation isn't registered are skipped —
 *  validatePipelineGraph reports those. */
export async function validateNodeConfigs(nodes: PipelineNode[], edges: PipelineEdge[]): Promise<NodeIssue[]> {
  const connectedPortsByNode = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.kind !== "data") continue;
    const ports = connectedPortsByNode.get(edge.targetNodeId) ?? new Set<string>();
    ports.add(edge.targetPort);
    connectedPortsByNode.set(edge.targetNodeId, ports);
  }

  const issues: NodeIssue[] = [];
  for (const node of nodes) {
    const adapter = getOperationAdapter(node.operationId);
    if (!adapter) continue;
    if (node.timeoutMs !== undefined) {
      if (!Number.isInteger(node.timeoutMs) || node.timeoutMs < 1 || node.timeoutMs > MAX_TIME_LIMIT_MS) {
        issues.push({ severity: "error", nodeId: node.id, message: `Node "${node.id}": the time limit must be between 1 millisecond and 24 hours.` });
      } else if (!adapter.capabilities.cancellation) {
        issues.push({ severity: "error", nodeId: node.id, message: `Node "${node.id}": ${operationLabel(node.operationId)} can't be interrupted, so it can't have a time limit.` });
      }
    }
    if (node.retryPolicy !== undefined) {
      const { maxAttempts, baseDelayMs } = node.retryPolicy;
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS_LIMIT) {
        issues.push({ severity: "error", nodeId: node.id, message: `Node "${node.id}": a step can be tried between 1 and ${MAX_ATTEMPTS_LIMIT} times.` });
      } else if (baseDelayMs !== undefined && (!Number.isInteger(baseDelayMs) || baseDelayMs < 0 || baseDelayMs > 60_000)) {
        issues.push({ severity: "error", nodeId: node.id, message: `Node "${node.id}": the wait before trying again must be between 0 and 60 seconds.` });
      } else if (!adapter.capabilities.retries) {
        issues.push({ severity: "error", nodeId: node.id, message: `Node "${node.id}": ${operationLabel(node.operationId)} is never retried, so it can't have a retry setting.` });
      }
    }
    try {
      const result = await adapter.validate(node.config, { connectedInputPorts: [...(connectedPortsByNode.get(node.id) ?? [])] });
      for (const issue of result.issues) {
        if (issue.severity === "error") issues.push({ ...issue, nodeId: node.id, message: `Node "${node.id}": ${issue.message}` });
      }
      if (!result.ok && !result.issues.some((i) => i.severity === "error")) {
        issues.push({ severity: "error", nodeId: node.id, message: `Node "${node.id}" failed validation.` });
      }
    } catch (err) {
      issues.push({ severity: "error", nodeId: node.id, message: `Node "${node.id}": validation failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  return issues;
}
