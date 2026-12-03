// AutoML: try several algorithms on the same rows, tune each a little, and rank them on a leaderboard. Every algorithm is tuned by the search the Tune page runs (random, Bayesian, hill climbing …) with the
// same validation rows and metric, so the scores are comparable, and the best settings of each are scored once on the test rows that no search saw. Nothing here is a different way of training a model:
// the algorithms and their scripts are the ones Model Builder already has.

import type { BuilderNodeData } from "@/components/studio/builder/types";
import { prepareTestFit, prepareTrialData } from "./data";
import { ClassicalPool, webWorkerFactory } from "./classicalWorker";
import { evaluateClassicalTrial, scoreOnTest } from "./classicalTrial";
import { metricInfo, type TuneMetric } from "./metrics";
import { checkClassicalTune, runClassicalTune, scoreSettingsOnTest, type ClassicalTuneJob } from "./run";
import type { Direction, TuneMethod } from "./types";

export interface AutoMlAlgorithm {
  type: string;
  label: string;
  /** The node settings the algorithm starts from (before the search changes them). */
  config: (task: "classification" | "regression") => Record<string, string | number>;
  /** Why it cannot be tried on these data, or null. */
  refuses?: (task: "classification" | "regression", classCount: number) => string | null;
}

export const AUTOML_ALGORITHMS: AutoMlAlgorithm[] = [
  { type: "logistic_regression", label: "Logistic regression", config: () => ({}), refuses: (task) => (task === "regression" ? "predicts classes, not a number" : null) },
  { type: "linear_regression", label: "Linear regression", config: () => ({}), refuses: (task) => (task === "classification" ? "predicts a number, not classes" : null) },
  { type: "decision_tree", label: "Decision tree", config: () => ({ algorithm: "c45" }), refuses: (task) => (task === "regression" ? "predicts classes, not a number" : null) },
  { type: "random_forest", label: "Random forest", config: (task) => ({ taskType: task }) },
  { type: "gradient_boosting", label: "Gradient boosting", config: (task) => ({ taskType: task }) },
  { type: "adaboost", label: "AdaBoost", config: () => ({}), refuses: (task, classes) => (task === "regression" ? "predicts classes, not a number" : classes !== 2 ? "works with exactly two classes" : null) },
  { type: "naive_bayes", label: "Naive Bayes", config: () => ({ variant: "gaussian" }), refuses: (task) => (task === "regression" ? "predicts classes, not a number" : null) },
  { type: "knn", label: "k-nearest neighbours", config: () => ({}), refuses: (task) => (task === "regression" ? "predicts classes, not a number" : null) },
];

export interface AutoMlJob {
  projectId: string;
  target: string;
  dataset: ClassicalTuneJob["dataset"];
  metric: TuneMetric;
  plan: ClassicalTuneJob["plan"];
  seed: number;
  /** Node types to try; every algorithm that suits the target when omitted. */
  algorithms?: string[];
  /** Settings tried for each algorithm (default 8); one is the algorithm as it comes. */
  trialsPerAlgorithm?: number;
  /** How each algorithm's settings are searched (default "random"). */
  method?: TuneMethod;
  /** The most time to give each algorithm. */
  timeBudgetMsPerAlgorithm?: number;
  concurrency?: number;
  workerFactory?: ClassicalTuneJob["workerFactory"];
  mlSchema?: ClassicalTuneJob["mlSchema"];
  signal?: AbortSignal;
  /** Told as each algorithm finishes. */
  onRow?: (row: AutoMlRow, done: number, total: number) => void;
}

export interface AutoMlRow {
  algorithm: string;
  label: string;
  status: "done" | "failed" | "skipped";
  /** The best validation score found. */
  score: number | null;
  /** The score of the algorithm as it comes, before any search. */
  baseline: number | null;
  /** The best settings scored once on the test rows. */
  testScore: number | null;
  settings: Record<string, string | number> | null;
  trials: number;
  seconds: number;
  /** Why it was skipped or failed. */
  note?: string;
}

export interface AutoMlResult {
  /** Best first (skipped and failed ones last). */
  leaderboard: AutoMlRow[];
  best: AutoMlRow | null;
  metric: TuneMetric;
  direction: Direction;
  task: "classification" | "regression";
}

const present = (v: unknown): boolean => v !== null && v !== undefined && String(v).trim() !== "";

export async function runAutoMl(job: AutoMlJob): Promise<AutoMlResult> {
  const info = metricInfo(job.metric);
  const task: "classification" | "regression" = info.task === "regression" ? "regression" : "classification";
  const classCount = task === "classification" ? new Set(job.dataset.records.map((r) => r[job.target]).filter(present).map(String)).size : 0;
  const wanted = job.algorithms ? AUTOML_ALGORITHMS.filter((a) => job.algorithms!.includes(a.type)) : AUTOML_ALGORITHMS;
  const rows: AutoMlRow[] = [];
  let done = 0;
  for (const algorithm of wanted) {
    const started = Date.now();
    const finish = (row: Omit<AutoMlRow, "algorithm" | "label" | "seconds">): void => {
      const full: AutoMlRow = { algorithm: algorithm.type, label: algorithm.label, seconds: (Date.now() - started) / 1000, ...row };
      rows.push(full);
      job.onRow?.(full, ++done, wanted.length);
    };
    const why = algorithm.refuses?.(task, classCount);
    if (why) {
      finish({ status: "skipped", score: null, baseline: null, testScore: null, settings: null, trials: 0, note: `Not tried: it ${why}.` });
      continue;
    }
    if (job.signal?.aborted) break;
    const nodes: BuilderNodeData[] = [{ id: algorithm.type, type: algorithm.type, x: 0, y: 0, config: algorithm.config(task) }];
    try {
      if (checkClassicalTune(nodes).ok) {
        const study = await runClassicalTune({
          projectId: job.projectId,
          nodes,
          target: job.target,
          dataset: job.dataset,
          method: job.method ?? "random",
          metric: job.metric,
          maxTrials: job.trialsPerAlgorithm ?? 8,
          timeBudgetMs: job.timeBudgetMsPerAlgorithm,
          plan: job.plan,
          seed: job.seed,
          concurrency: job.concurrency,
          workerFactory: job.workerFactory,
          mlSchema: job.mlSchema,
          signal: job.signal,
          keep: false,
        });
        if (!study.best) throw new Error(study.message ?? "No setting could be scored.");
        // The algorithm as it comes is one of the candidates: if no setting tried beat it, it is the result.
        const baseline = study.baseline;
        const baselineWins = !!baseline && (info.direction === "maximize" ? baseline.value > study.best.value : baseline.value < study.best.value);
        if (baseline && baselineWins) {
          const testScore = await scoreSettingsOnTest({ nodes, target: job.target, dataset: job.dataset, metric: job.metric, seed: job.seed, plan: job.plan, mlSchema: job.mlSchema, workerFactory: job.workerFactory, signal: job.signal }, algorithm.type, {});
          finish({ status: "done", score: baseline.value, baseline: baseline.value, testScore, settings: algorithm.config(task), trials: study.trials.length, note: "None of the settings tried beat the algorithm as it comes." });
        } else {
          finish({ status: "done", score: study.best.value, baseline: baseline?.value ?? null, testScore: study.testScore?.value ?? null, settings: Object.fromEntries(Object.entries(study.best.params).map(([k, v]) => [k, typeof v === "boolean" ? String(v) : v])), trials: study.trials.length, note: study.testNote });
        }
      } else {
        // An algorithm with no setting to search (Gaussian naive Bayes) is scored as it is.
        const regression = task === "regression";
        const data = prepareTrialData({ records: job.dataset.records, headers: job.dataset.headers, target: job.target, regression, seed: job.seed, plan: job.plan });
        const pool = new ClassicalPool(1, job.workerFactory ?? webWorkerFactory);
        try {
          const setup = { nodes, nodeId: algorithm.type, target: job.target, metric: job.metric, seed: job.seed, data, pool, name: algorithm.type, mlSchema: job.mlSchema, regression };
          const score = await evaluateClassicalTrial(setup, {}, job.signal);
          const testFit = prepareTestFit({ records: job.dataset.records, headers: job.dataset.headers, target: job.target, regression });
          const testScore = testFit ? await scoreOnTest(setup, testFit, {}, job.signal) : null;
          finish({ status: "done", score, baseline: score, testScore, settings: algorithm.config(task), trials: 1, note: "Nothing to search: scored as it is." });
        } finally {
          pool.terminate();
        }
      }
    } catch (err) {
      if (job.signal?.aborted) break;
      finish({ status: "failed", score: null, baseline: null, testScore: null, settings: null, trials: 0, note: err instanceof Error ? err.message : String(err) });
    }
  }
  const sign = info.direction === "maximize" ? -1 : 1;
  const rank = (r: AutoMlRow): number => (r.status === "done" && r.score !== null ? 0 : r.status === "failed" ? 1 : 2);
  const leaderboard = [...rows].sort((a, b) => rank(a) - rank(b) || (a.score !== null && b.score !== null ? sign * (a.score - b.score) : 0));
  const best = leaderboard[0] && leaderboard[0].status === "done" ? leaderboard[0] : null;
  return { leaderboard, best, metric: job.metric, direction: info.direction, task };
}
