// Library-requested profiling shares the view's bounded JS/SQL source resolution and saves the
// complete analysis. The immutable version snapshot keeps queued work pinned to its inputs.

import { registerJobHandler } from "../runner";
import { profileDataset } from "@/lib/dataHub/profile";
import { openProfileSession } from "@/lib/dataHub/profile/session";
import { ANALYSIS_REVISION, detectQualityIssues } from "@/lib/dataHub/profile/qualityIssues";
import { computeCorrelations } from "@/lib/dataHub/profile/correlations";
import { putCachedProfile } from "@/lib/dataHub/profile/profileStore";
import type { JobContext } from "../types";

/** Job.input shape for kind "profile" — a snapshot of the specific version/asset to profile,
 *  not just a datasetId, so a job already queued keeps profiling the version it was asked to
 *  even if the dataset moves to a newer one before the job runs. */
export interface ProfileJobInput {
  datasetId: string;
  versionId: string;
  treeId: string;
  assetPath: string;
}

let registered = false;

export function registerProfileJobHandler(): void {
  if (registered) return;
  registered = true;
  registerJobHandler("profile", async (ctx: JobContext) => {
    const input = ctx.job.input as ProfileJobInput;
    ctx.report({ unit: "steps", done: 0, total: 4, stage: "Preparing dataset…" });
    const session = await openProfileSession(ctx.job.projectId, { id: input.versionId, treeId: input.treeId, primaryAssetPath: input.assetPath }, true, ctx.signal);
    try {
      if (!session.source) throw new Error("The full dataset could not be resolved.");
      ctx.signal.throwIfAborted();
      ctx.report({ done: 1, stage: "Computing column statistics…" });
      const profiles = await profileDataset(session.source);
      ctx.signal.throwIfAborted();
      ctx.report({ done: 2, stage: "Checking data quality…" });
      const qualityIssues = await detectQualityIssues(session.source, profiles);
      ctx.signal.throwIfAborted();
      ctx.report({ done: 3, stage: "Computing correlations…" });
      const correlations = await computeCorrelations(session.source, profiles);
      ctx.signal.throwIfAborted();
      const preview = session.sampleDf.columns.length * session.sampleDf.rowCount <= 50_000 ? session.sampleDf : undefined;
      await putCachedProfile(input.versionId, input.assetPath, profiles, { analysis: { qualityIssues, correlations, revision: ANALYSIS_REVISION }, preview });
      ctx.report({ done: 4, stage: "Done" });
      return { columnCount: profiles.length };
    } finally {
      await session.close();
    }
  });
}
