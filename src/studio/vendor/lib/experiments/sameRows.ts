// The rows two sides of a comparison both answered (M5 §4.5, analysis 2). Each run's answers are the ones an evaluation kept for its model (or a Research run's own predictions). Only rows every
// run on both sides was scored on are used, and only when the runs read the same data. A side of several runs answers a row by the majority of its runs (the mean, for a number).

import { loadRowPredictions, predictionsHashOf } from "@/lib/ml/errors/store";
import { researchPredictions, versionOfEvaluation } from "@/lib/ml/errors/sources";
import type { RowPredictions } from "@/lib/ml/errors/types";
import { getProjectAssets, type ProjectAsset } from "@/lib/project-store";
import { listRuns } from "@/lib/research/repository";
import type { RowAnswers } from "./compare";
import type { RunRow } from "./index";

/** One run's answers, and what identifies the data they are about. */
export interface Answers {
  data: { version: string | null; shape: string | null };
  predictions: RowPredictions;
}

export type SameRows = { rows: RowAnswers; note: string } | { rows: null; note: string };

export type Part = "test" | "val" | "train";

/** The rows a figure of this name was measured on: "testAccuracy" and "test.accuracy" the test rows, "valAccuracy" the validation rows, a name without a prefix the training rows. */
export const partOfMetric = (metric: string): Part => (/^test/i.test(metric) ? "test" : /^val/i.test(metric) ? "val" : "train");

/** The head of a multi-head model a figure's name ends with, if any. */
export const headOfMetric = (metric: string): string | null => /^(?:test|val|validation|train)?[A-Za-z0-9]+\.(.+)$/.exec(metric.replace(/^(test|validation|train)\./, ""))?.[1] ?? null;

const PART_WORDS: Record<Part, string> = { test: "test", val: "validation", train: "training" };

function sameData(a: Answers["data"], b: Answers["data"]): boolean {
  if (a.version && b.version) return a.version === b.version;
  return !!a.shape && a.shape === b.shape;
}

/** The two sides' answers on the rows all of their runs were scored on. */
export function combineSides(a: readonly Answers[], b: readonly Answers[], part: Part = "test"): SameRows {
  const none = (note: string): SameRows => ({ rows: null, note: `On the same rows: ${note}` });
  const all = [...a, ...b];
  if (a.length === 0 || b.length === 0) return none("a side has no kept answers.");
  const first = all[0];
  const task = first.predictions.task;
  if (all.some((x) => x.predictions.task !== task)) return none("the two sides do different tasks.");
  if (all.some((x) => x.predictions.keyKind !== first.predictions.keyKind)) return none("the runs name their rows in different ways.");
  if (all.some((x) => !sameData(first.data, x.data))) return none("the runs were scored on different data, so their rows are not the same rows.");

  const maps = all.map((x) => new Map(x.predictions.keys.map((key, i) => [String(key), i])));
  const common = [...maps[0].keys()].filter((key) => maps.every((map) => map.has(key)));
  if (common.length < 10) return none(`only ${common.length} of the ${PART_WORDS[part]} rows were held out by every run on both sides (10 are needed). Runs that hold out different rows share few of them: give the data a split column, then train again.`);

  const classification = task === "classification";
  const label = (x: Answers, index: number, value: number) => (classification ? x.predictions.classes[value] : value);
  for (const key of common) {
    const i = maps[0].get(key)!;
    const truth = label(first, i, first.predictions.actual[i]);
    for (let n = 1; n < all.length; n++) {
      const j = maps[n].get(key)!;
      const other = label(all[n], j, all[n].predictions.actual[j]);
      const agree = classification ? other === truth : Math.abs((other as number) - (truth as number)) <= 1e-9 * Math.max(1, Math.abs(truth as number));
      if (!agree) return none("the runs give different true values for the same row numbers, so they are not the same rows.");
    }
  }

  const classes = classification ? [...new Set(all.flatMap((x) => x.predictions.classes))] : [];
  const answerOf = (side: readonly Answers[], offset: number, key: string): number => {
    if (!classification) return side.reduce((sum, x, n) => sum + x.predictions.predicted[maps[offset + n].get(key)!], 0) / side.length;
    const votes = new Map<string, number>();
    for (let n = 0; n < side.length; n++) {
      const name = side[n].predictions.classes[side[n].predictions.predicted[maps[offset + n].get(key)!]];
      votes.set(name, (votes.get(name) ?? 0) + 1);
    }
    // A tie goes to the class the first run of the side gave.
    let best = "";
    for (const [name, count] of votes) if (!best || count > votes.get(best)!) best = name;
    return classes.indexOf(best);
  };
  const actual = common.map((key) => {
    const i = maps[0].get(key)!;
    return classification ? classes.indexOf(first.predictions.classes[first.predictions.actual[i]]) : first.predictions.actual[i];
  });
  const several = [a.length > 1 ? `A's ${a.length} runs` : "", b.length > 1 ? `B's ${b.length} runs` : ""].filter(Boolean);
  return {
    rows: { task, actual, a: common.map((key) => answerOf(a, 0, key)), b: common.map((key) => answerOf(b, a.length, key)) },
    note: `Same rows: ${common.length.toLocaleString("en-US")} ${PART_WORDS[part]} rows that every run on both sides answered${several.length ? `; ${several.join(" and ")} answer each row by ${classification ? "majority" : "their mean"}` : ""}.`,
  };
}

export interface RowSources {
  assets: readonly ProjectAsset[];
  load: (metadata: Record<string, unknown>) => Promise<RowPredictions | null>;
  versionOf: (evaluationId: string) => string | null;
  /** A Research run's own predictions and the hash of its data. */
  research: (runId: string) => Promise<Answers | null>;
}

const defaultSources = (projectId: string): RowSources => {
  let runs: Awaited<ReturnType<typeof listRuns>> | null = null;
  return {
    assets: getProjectAssets(projectId),
    load: (metadata) => loadRowPredictions(projectId, metadata),
    versionOf: (id) => versionOfEvaluation(projectId, id),
    research: async (runId) => {
      runs ??= await listRuns(projectId);
      const run = runs.find((item) => item.id === runId);
      const predictions = run ? researchPredictions(run) : null;
      return run && predictions ? { data: { version: `research:${run.dataHash}`, shape: null }, predictions } : null;
    },
  };
};

/** The kept answers of one run on one part of its data; null when it kept none. */
async function answersOfRun(row: RunRow, part: Part, head: string | null, sources: RowSources): Promise<Answers | null> {
  if (row.kind === "research") return sources.research(row.id);
  if (!row.modelAssetId) return null;
  const record = sources.assets
    .filter((a) => a.type === "evaluationRun" && a.status !== "archived" && a.metadata?.modelAssetId === row.modelAssetId && a.metadata?.partition === part && predictionsHashOf(a.metadata) !== null)
    .filter((a) => (head ? String(a.metadata.head ?? "").replace(/\s+/g, "_") === head : true))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
  if (!record) return null;
  const predictions = await sources.load(record.metadata);
  if (!predictions) return null;
  const rows = record.metadata.datasetRows;
  return { data: { version: sources.versionOf(record.id), shape: typeof rows === "number" ? `${rows}|${String(record.metadata.targetColumn ?? "")}` : null }, predictions };
}

/** The two sides' answers on the same rows, for the figure being compared, or why there are none. */
export async function sameRowsOf(projectId: string, a: readonly RunRow[], b: readonly RunRow[], metric: string, given?: RowSources): Promise<SameRows> {
  const sources = given ?? defaultSources(projectId);
  const part = partOfMetric(metric);
  const head = headOfMetric(metric);
  const read = (rows: readonly RunRow[]) => Promise.all(rows.map((row) => answersOfRun(row, part, head, sources)));
  const [left, right] = await Promise.all([read(a), read(b)]);
  const missing = [...left, ...right].filter((x) => x === null).length;
  if (missing > 0) return { rows: null, note: `On the same rows: ${missing} of the ${left.length + right.length} runs kept no answers for the ${PART_WORDS[part]} rows (a model trained again, or an Evaluate step, keeps them).` };
  return combineSides(left as Answers[], right as Answers[], part);
}
