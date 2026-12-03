// Error analysis made on its own after an evaluation (M13, §3.3 "Automatic"): the light analysis of the held-out parts runs as a job in the job centre, so the run can say what is
// worth a look ("2 failure slices") before anyone opens it. The held-out parts are analysed; the training part only when it is all there is.

import { enqueueLiveJob } from "@/lib/jobs/liveWork";
import { getAsset } from "@/lib/project-store";
import { analyseEvaluation } from "./job";
import { predictionsHashOf } from "./store";

/** Rows past this are analysed only when someone opens the evaluation. */
const AUTO_ROWS = 200_000;

/** Which evaluations are worth analysing at once: those that kept their predictions and have no analysis for them yet, held-out parts first. */
export function worthAnalysing(projectId: string, evaluationIds: readonly string[]): string[] {
  const found = evaluationIds
    .map((id) => getAsset(id, projectId))
    .filter((asset): asset is NonNullable<typeof asset> => !!asset && asset.type === "evaluationRun" && predictionsHashOf(asset.metadata) !== null)
    .filter((asset) => asset.metadata.errorAnalysisFor !== predictionsHashOf(asset.metadata) && Number((asset.metadata.rows as { scored?: unknown } | undefined)?.scored ?? 0) <= AUTO_ROWS);
  const heldOut = found.filter((asset) => asset.metadata.partition !== "train");
  return (heldOut.length ? heldOut : found).map((asset) => asset.id);
}

/** Queues the analyses. A little later, so the caller (a pipeline step) has kept its records first; in a place without a page (a test), nothing. */
export function analyseInBackground(projectId: string, evaluationIds: readonly string[], delayMs = 1500): void {
  if (typeof window === "undefined") return;
  setTimeout(() => {
    for (const id of worthAnalysing(projectId, evaluationIds)) {
      enqueueLiveJob({
        projectId,
        kind: "error-analysis",
        title: `Errors · ${getAsset(id, projectId)!.name}`,
        input: { evaluationId: id },
        run: async (ctx) => {
          ctx.report({ unit: "rows", done: 0, stage: "Getting the rows ready…" });
          const { datasetOfEvaluation } = await import("./sources");
          const { dataset } = await datasetOfEvaluation(projectId, id);
          const out = await analyseEvaluation({ projectId, evaluationId: id, dataset, onStage: (message) => ctx.report({ unit: "rows", done: 0, stage: message }) });
          return { evaluationId: id, fromCache: out.fromCache };
        },
      });
    }
  }, delayMs);
}
