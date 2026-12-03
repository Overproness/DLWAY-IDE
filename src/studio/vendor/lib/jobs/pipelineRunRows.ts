// A pipeline's steps run as jobs, one per step attempt. Listed as they are, a five-step pipeline is five unrelated
// "Pipeline step" rows that each say nothing about the run they belong to, and a Cancel or Retry on one of them would
// bypass the coordinator. This folds the step jobs of one run into a single summary row for Job Centre: one state,
// one progress, one Cancel (which the coordinator handles). Pure — it reads the job list and never changes a job.

import type { Job, JobState } from "./types";

/** Id prefix of a summary row, so the list can tell it from a real job. */
export const RUN_ROW_PREFIX = "pipelinerun-row:";

export interface RunRowInput {
  pipelineRunId: string;
  definitionId?: string;
  /** The real jobs this row stands for — removing the row removes these. */
  childJobIds: string[];
}

export function isRunRow(job: Job): boolean {
  return job.id.startsWith(RUN_ROW_PREFIX);
}

export function runRowInput(job: Job): RunRowInput | null {
  return isRunRow(job) ? (job.input as RunRowInput) : null;
}

interface StepInput {
  pipelineRunId?: unknown;
  definitionId?: unknown;
  nodeId?: unknown;
  operationId?: unknown;
}

const stepInput = (job: Job): StepInput => (job.input && typeof job.input === "object" ? (job.input as StepInput) : {});

/**
 * Replaces each run's step jobs with one row. Jobs that aren't pipeline steps pass through untouched, in order; a run's row
 * takes the place of its first job. Only a step's LATEST attempt counts, so a step that failed and then passed on its retry
 * doesn't make the run look failed.
 */
export function groupPipelineRuns(jobs: Job[], nameOf: (definitionId: string | undefined) => string | undefined = () => undefined): Job[] {
  const byRun = new Map<string, Job[]>();
  for (const job of jobs) {
    const runId = job.kind === "pipelineStep" ? stepInput(job).pipelineRunId : undefined;
    if (typeof runId !== "string") continue;
    byRun.set(runId, [...(byRun.get(runId) ?? []), job]);
  }
  const out: Job[] = [];
  const placed = new Set<string>();
  for (const job of jobs) {
    const runId = job.kind === "pipelineStep" ? stepInput(job).pipelineRunId : undefined;
    if (typeof runId !== "string") {
      out.push(job);
      continue;
    }
    if (placed.has(runId)) continue;
    placed.add(runId);
    out.push(summarizeRun(runId, byRun.get(runId)!, nameOf));
  }
  return out;
}

function summarizeRun(runId: string, jobs: Job[], nameOf: (definitionId: string | undefined) => string | undefined): Job {
  // The latest attempt of each step.
  const latest = new Map<string, Job>();
  for (const job of [...jobs].sort((a, b) => a.createdAt - b.createdAt)) {
    const nodeId = typeof stepInput(job).nodeId === "string" ? (stepInput(job).nodeId as string) : job.id;
    latest.set(nodeId, job);
  }
  const steps = [...latest.values()];
  const running = steps.find((j) => j.state === "running");
  const failed = steps.find((j) => j.state === "failed");
  const count = (state: JobState) => steps.filter((j) => j.state === state).length;
  const state: JobState = running ? "running" : count("queued") > 0 ? "queued" : failed ? "failed" : count("cancelled") === steps.length ? "cancelled" : "done";
  const finished = steps.filter((j) => j.state === "done" || j.state === "failed" || j.state === "cancelled").length;
  const definitionId = typeof stepInput(steps[0]).definitionId === "string" ? (stepInput(steps[0]).definitionId as string) : undefined;
  const name = nameOf(definitionId);
  const operation = running ? stepInput(running).operationId : undefined;

  return {
    id: `${RUN_ROW_PREFIX}${runId}`,
    projectId: steps[0].projectId,
    kind: "pipelineStep",
    title: name ?? "Pipeline run",
    state,
    priority: Math.max(...steps.map((j) => j.priority)),
    progress: {
      unit: "steps",
      done: finished,
      stage: running ? (running.progress.stage ?? (typeof operation === "string" ? `Running ${operation}` : "Running a step")) : undefined,
      // The step in flight reports its own percentage (training epochs); a pipeline of unknown length has no honest total.
      ...(running?.progress.pct !== undefined ? { pct: running.progress.pct } : {}),
    },
    ...(failed?.error ? { error: { message: failed.error.message, retryable: false } } : {}),
    attempts: 1,
    logs: [],
    input: { pipelineRunId: runId, ...(definitionId ? { definitionId } : {}), childJobIds: jobs.map((j) => j.id) } satisfies RunRowInput,
    createdAt: Math.min(...jobs.map((j) => j.createdAt)),
    updatedAt: Math.max(...jobs.map((j) => j.updatedAt)),
  };
}
