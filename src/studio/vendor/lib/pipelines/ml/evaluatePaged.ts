// Scoring one partition (train, val or test) of a table too big to hold as rows: the rows are read a page at a time through the engine, each page goes to the model in one TF.js
// worker (streamPredictions.ts), and what is kept is only what the metrics need — each row's actual class or value and the model's answer — not the rows themselves. The metrics are the
// evaluation step's own (lib/ml/metrics.ts, lib/ml/scoreMetrics.ts), so a score from a big table means the same as one from a small one.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import { classificationMetrics, regressionMetrics } from "@/lib/ml/metrics";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { decodeClassification, decodeRegression } from "@/lib/ml/predictions";
import { scoreSummary, type ScoreSummary } from "@/lib/ml/scoreMetrics";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { featureExpression, PAGE_ROWS, targetExpression, type PagedHead } from "./pagedRows";
import { streamPredictions } from "./streamPredictions";
import { isTransientTfjsFailure, TfjsRunCancelled } from "./tfjsRun";

/** Above this many scored rows the ROC curve (which needs every class probability of every row) is left out; accuracy and the confusion matrix are still exact. */
export const MAX_ROWS_FOR_SCORES = 1_000_000;

export interface PagedScore {
  rows: { scored: number; excludedMissingTarget: number; excludedUnknownLabel: number };
  metrics: ReturnType<typeof classificationMetrics> | ReturnType<typeof regressionMetrics>;
  scores?: ScoreSummary;
  scoresLeftOut?: boolean;
}

export type PagedScoreResult = { ok: true; value: PagedScore } | { ok: false; reason: string; transient?: boolean; empty?: boolean };

export interface ScorePartitionPagedInput {
  engine: EngineHandle;
  tableSql: string;
  partition: string;
  artifact: ModelArtifactFile;
  headIndex: number;
  featureNames: string[];
  targetColumn: string;
  taskType: "classification" | "binary" | "regression";
  classNames: string[];
  batchSize?: number;
  signal?: AbortSignal;
  workerFactory?: () => TfjsWorkerLike;
  label?: string;
  onWaiting?: (message: string) => void;
  onProgress?: (done: number, total: number) => void;
  onOutput?: (text: string, level?: string) => void;
}

export async function scorePartitionPaged(input: ScorePartitionPagedInput): Promise<PagedScoreResult> {
  const { engine, tableSql, partition, targetColumn, classNames } = input;
  const isRegression = input.taskType === "regression";
  const target = quoteIdent(targetColumn);
  const head: PagedHead = { name: "output", targetColumn, taskType: input.taskType };
  const inPartition = `CAST("split" AS VARCHAR) = ${quoteLiteral(partition)}`;
  const present = `(${target} IS NOT NULL AND CAST(${target} AS VARCHAR) <> '' AND NOT COALESCE(isnan(TRY_CAST(${target} AS DOUBLE)), false))`;
  // A row whose target is not one the model knows (a class it never saw, or text where a number belongs) cannot be scored.
  const known = isRegression ? `TRY_CAST(${target} AS DOUBLE) IS NOT NULL` : `COALESCE(list_position([${classNames.map(quoteLiteral).join(", ")}], CAST(${target} AS VARCHAR)), 0) > 0`;
  const usable = `${inPartition} AND ${present} AND ${known}`;

  const one = async (sql: string) => Number((await engine.query(sql)).rows[0]?.[0] ?? 0);
  const inPartitionRows = await one(`SELECT count(*) FROM ${tableSql} WHERE ${inPartition}`);
  const missing = await one(`SELECT count(*) FROM ${tableSql} WHERE ${inPartition} AND NOT ${present}`);
  const usableRows = await one(`SELECT count(*) FROM ${tableSql} WHERE ${usable}`);
  const unknown = inPartitionRows - missing - usableRows;
  if (usableRows === 0) {
    return { ok: false, empty: true, reason: `The data has no usable "${partition}" rows to evaluate on${missing + unknown > 0 ? ` (${(missing + unknown).toLocaleString()} were excluded for a missing or unseen target)` : ""}.` };
  }

  const select = [...input.featureNames.map(featureExpression), targetExpression(head, classNames)].join(", ");
  const width = input.featureNames.length;
  const actual: number[] = [];
  const predictedIndex: number[] = [];
  const predictedValue: number[] = [];
  const probabilities: number[][] = [];
  const keepScores = !isRegression && usableRows <= MAX_ROWS_FOR_SCORES;
  let offset = 0;
  let done = 0;

  try {
    await streamPredictions<{ actual: Float32Array }>({
      artifact: input.artifact,
      headIndex: input.headIndex,
      batchSize: input.batchSize,
      signal: input.signal,
      workerFactory: input.workerFactory,
      label: input.label,
      onWaiting: input.onWaiting,
      onOutput: input.onOutput,
      nextPage: async () => {
        if (offset >= usableRows) return null;
        const result = await engine.query(`SELECT ${select} FROM ${tableSql} WHERE ${usable} LIMIT ${PAGE_ROWS} OFFSET ${offset}`);
        offset += PAGE_ROWS;
        const rows = result.rows.length;
        const features = new Float32Array(rows * width);
        const actualPage = new Float32Array(rows);
        result.rows.forEach((row, r) => {
          for (let c = 0; c < width; c++) features[r * width + c] = Number(row[c]) || 0;
          actualPage[r] = Number(row[width]);
        });
        return { rows, width, features, meta: { actual: actualPage } };
      },
      onPredictions: async (page, predictions, outputWidth) => {
        for (let r = 0; r < page.rows; r++) {
          const row = Array.from(predictions.subarray(r * outputWidth, (r + 1) * outputWidth));
          actual.push(page.meta!.actual[r]);
          if (isRegression) predictedValue.push(decodeRegression(row));
          else {
            const decoded = decodeClassification(row, classNames);
            predictedIndex.push(decoded.index);
            if (keepScores) probabilities.push(decoded.probabilities);
          }
        }
        done += page.rows;
        input.onProgress?.(done, usableRows);
      },
    });
  } catch (err) {
    if (err instanceof TfjsRunCancelled) return { ok: false, reason: "Cancelled." };
    return { ok: false, reason: `Prediction failed: ${err instanceof Error ? err.message : String(err)}`, transient: isTransientTfjsFailure(err) };
  }

  const rows = { scored: actual.length, excludedMissingTarget: missing, excludedUnknownLabel: unknown };
  if (isRegression) return { ok: true, value: { rows, metrics: regressionMetrics(actual, predictedValue) } };
  return {
    ok: true,
    value: {
      rows,
      metrics: classificationMetrics(actual, predictedIndex, classNames),
      ...(keepScores ? { scores: scoreSummary(probabilities, actual, classNames) } : { scoresLeftOut: true }),
    },
  };
}
