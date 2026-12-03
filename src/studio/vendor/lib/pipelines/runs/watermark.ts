// Where an incremental step got to. There is no separate state to keep in step with the runs: the position a step reached is
// recorded on its own node record, and it only counts when the RUN it belongs to completed. A run that failed, was cancelled or
// was gated after the step read its rows left the step exactly where it was, so the next run reads those rows again (at least
// once — never lost). Runs that hold a position are protected from history clean-up (see store.ts `watermarkHolders`).

import type { Watermark } from "../types";
import { getNodeRuns, queryRunsByProject } from "./store";

export async function lastCommittedWatermark(projectId: string, definitionId: string, nodeId: string, excludeRunId?: string): Promise<Watermark | undefined> {
  const runs = (await queryRunsByProject(projectId))
    .filter((r) => r.definitionId === definitionId && r.id !== excludeRunId && (r.status === "succeeded" || r.status === "succeeded_with_warnings") && r.watermarkNodeIds?.includes(nodeId))
    .sort((a, b) => b.createdAt - a.createdAt);
  for (const run of runs) {
    const nodeRun = (await getNodeRuns(run.id)).find((n) => n.nodeId === nodeId);
    if (nodeRun?.status === "succeeded" && nodeRun.watermark) return nodeRun.watermark;
  }
  return undefined;
}
