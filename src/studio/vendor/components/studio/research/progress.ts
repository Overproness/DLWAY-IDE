// How far the current generated project has climbed. Each rung is true or false on its own —
// generated, smoke-checked, fully run, published — and is read from saved records, so the stage
// rail and the ladder beside Generate & run always say the same thing.

import type { FigurePublication } from "@/lib/research/figures/coordinator";
import type { VerificationRecord } from "@/lib/repro/verify/verdict";
import { paperRows, paperVerdictLabel } from "@/lib/research/paper/compare";
import type { PaperFacts } from "@/lib/research/types";
import type { GenerationManifest, ResearchRun, ResearchSpec } from "@/lib/research/types";

export interface ProjectProgress {
  /** Source conflicts still waiting for a decision. */
  openDecisions: number;
  /** The committed generation was built from the current specification revision. */
  current: boolean;
  /** A completed smoke check of this generation. */
  smoke: boolean;
  /** Completed full runs of this generation. */
  fullRuns: number;
  /** Completed runs of this generation whose figures reached the Dashboard. */
  publishedRuns: number;
  /** Figures those publications marked ready. */
  figures: number;
  /** Completed full runs of this generation that were done again and came out the same. */
  verifiedRuns: number;
  /** Runs of this generation whose last repeat did not come out the same. */
  failedVerifications: number;
  /** The paper's confirmed numbers against these runs: how many were compared, and how many could not be. */
  compared: number;
  incomparable: number;
  verdicts: string[];
}

export function projectProgress(
  spec: ResearchSpec,
  generation: GenerationManifest | null,
  runs: ResearchRun[],
  publications: Record<string, FigurePublication>,
  verifications: Record<string, VerificationRecord[]> = {},
  paper: PaperFacts | null = null,
): ProjectProgress {
  const rows = paper && generation ? spec.experiments.flatMap((experiment) => paperRows(spec, paper, runs, generation, experiment.id)).filter((row) => row.comparison.ours.n > 0) : [];
  // A repeat made to verify a run is not another run of its own: it counts through the verdict it left on the original.
  const own = generation ? runs.filter((run) => run.generationId === generation.id && run.status === "completed" && !run.environment.verifyOf) : [];
  const last = own.filter((run) => run.mode === "full").map((run) => verifications[run.id]?.at(-1)?.verdict);
  const published = own.filter((run) => publications[run.id]?.status === "completed");
  return {
    openDecisions: spec.conflicts.filter((conflict) => !conflict.resolvedAt).length,
    current: !!generation && generation.specHash === spec.hash,
    smoke: own.some((run) => run.mode === "smoke") || generation?.validation === "smoke_passed",
    fullRuns: own.filter((run) => run.mode === "full").length,
    publishedRuns: published.length,
    figures: published.reduce((count, run) => count + (publications[run.id].statuses?.filter((status) => status.status === "ready").length ?? 0), 0),
    verifiedRuns: last.filter((verdict) => verdict === "identical" || verdict === "reproduced").length,
    failedVerifications: last.filter((verdict) => verdict === "not-reproduced").length,
    compared: rows.filter((row) => row.comparison.verdict).length,
    incomparable: rows.filter((row) => !row.comparison.verdict).length,
    verdicts: rows.flatMap((row) => (row.comparison.verdict ? [paperVerdictLabel(row.comparison)] : [])),
  };
}
