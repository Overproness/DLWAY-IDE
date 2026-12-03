// Where "retry the failed work" starts: the first step, in the order they run, that did not finish.

import type { NodeRun, NodeRunStatus } from "../types";

/** Statuses of a step that did not do its work: it failed, was cut off, was cancelled, or never ran because something before it didn't. */
const UNFINISHED_STEP = new Set<NodeRunStatus>(["failed", "interrupted", "needs_reconciliation", "cancelled", "blocked"]);

/** The first step in `order` (execution order) that did not finish, or undefined when every step did (or was deliberately skipped). */
export function firstUnfinishedStep(order: string[], nodeRuns: NodeRun[]): string | undefined {
  const byNode = new Map(nodeRuns.map((n) => [n.nodeId, n]));
  return order.find((id) => {
    const status = byNode.get(id)?.status;
    return status !== undefined && UNFINISHED_STEP.has(status);
  });
}
