// Reading a table for TRAINING without holding it: what the training step needs to know about the table up front (the classes each target has, how many rows each partition
// has, whether the feature columns are numbers), worked out by the engine; and the table itself, a page of one partition at a time, as the typed arrays a TF.js worker turns into
// tensors. The worker asks for each page (dlway.pull); only the page is ever in memory, on this side or that.
//
// The encoding is the generated training code's own (components/studio/builder/tfCodeGenerator.ts): a feature is `Number(value) || 0`, a classification target is the index of its
// text in the sorted class list, a regression target is `Number(value) || 0`; a row with no value for some target is not trained on. Here the engine does the same conversions.

import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import type { EngineHandle } from "@/lib/dataHub/engine/types";

export const PAGE_ROWS = 20_000;
/** The most rows a table can have to be trained on a page at a time (the Split step writes at most this many). */
export const PAGED_TRAIN_MAX_ROWS = 10_000_000;
/** A classification target with more distinct values than this is an identifier, not a class. */
const MAX_CLASSES = 1000;

export interface PagedHead {
  name: string;
  targetColumn: string;
  taskType: "classification" | "binary" | "regression";
}

export interface PagedFacts {
  /** Sorted class labels of each classification or binary target, by target column. */
  labelValues: Record<string, string[]>;
  counts: { train: number; val: number; test: number; other: number };
  /** Rows that have a value for every target (the rows training can use), across all partitions. */
  usableRows: number;
  totalRows: number;
  warnings: string[];
}

/** A row's target has a value: not empty, and not a number that is not one. */
function hasTarget(column: string): string {
  const id = quoteIdent(column);
  return `(${id} IS NOT NULL AND CAST(${id} AS VARCHAR) <> '' AND NOT COALESCE(isnan(TRY_CAST(${id} AS DOUBLE)), false))`;
}
const usableWhere = (heads: PagedHead[]) => (heads.length > 0 ? heads.map((h) => hasTarget(h.targetColumn)).join(" AND ") : "true");

/** What the generated code does with a feature value: `Number(value) || 0`. */
export const featureExpression = (column: string) => `COALESCE(TRY_CAST(${quoteIdent(column)} AS DOUBLE), 0)`;

/** What it does with a target: the class index (-1 for an unknown label, as indexOf gives), or the number. */
export function targetExpression(head: PagedHead, labels: string[]): string {
  const id = quoteIdent(head.targetColumn);
  if (head.taskType === "regression") return `COALESCE(TRY_CAST(${id} AS DOUBLE), 0)`;
  return `CAST(COALESCE(list_position([${labels.map(quoteLiteral).join(", ")}], CAST(${id} AS VARCHAR)), 0) - 1 AS DOUBLE)`;
}

export async function gatherPagedFacts(input: { engine: EngineHandle; tableSql: string; heads: PagedHead[]; featureNames: string[] }): Promise<{ ok: true; facts: PagedFacts } | { ok: false; message: string }> {
  const { engine, tableSql, heads, featureNames } = input;
  const one = async (sql: string) => Number((await engine.query(sql)).rows[0]?.[0] ?? 0);
  const warnings: string[] = [];

  const totalRows = await one(`SELECT count(*) FROM ${tableSql}`);
  const countsResult = await engine.query(`SELECT CAST("split" AS VARCHAR), count(*) FROM ${tableSql} WHERE ${usableWhere(heads)} GROUP BY 1`);
  const counts = { train: 0, val: 0, test: 0, other: 0 };
  for (const row of countsResult.rows) {
    const name = String(row[0]);
    if (name === "train" || name === "val" || name === "test") counts[name] = Number(row[1]);
    else counts.other += Number(row[1]);
  }
  const usableRows = counts.train + counts.val + counts.test + counts.other;

  // A feature must be a number everywhere it has a value: text would train as a column of zeros. Blanks are trained as 0 (said so).
  for (const name of featureNames) {
    const id = quoteIdent(name);
    const row = (await engine.query(`SELECT count(*) FILTER (WHERE ${id} IS NOT NULL AND CAST(${id} AS VARCHAR) <> '' AND TRY_CAST(${id} AS DOUBLE) IS NULL), count(*) FILTER (WHERE ${id} IS NULL OR CAST(${id} AS VARCHAR) = '') FROM ${tableSql} WHERE ${usableWhere(heads)}`)).rows[0];
    if (Number(row[0]) > 0) {
      const example = (await engine.query(`SELECT CAST(${id} AS VARCHAR) FROM ${tableSql} WHERE ${id} IS NOT NULL AND CAST(${id} AS VARCHAR) <> '' AND TRY_CAST(${id} AS DOUBLE) IS NULL LIMIT 1`)).rows[0]?.[0];
      return { ok: false, message: `Feature column "${name}" isn't numeric (it contains "${String(example)}"). Encode it in a PrepFlow step first, or set its role to ignore in the Schema Editor.` };
    }
    if (Number(row[1]) > 0) warnings.push(`Feature column "${name}" has ${Number(row[1]).toLocaleString()} blank value(s), which are trained as 0.`);
  }

  const labelValues: Record<string, string[]> = {};
  for (const head of heads) {
    const id = quoteIdent(head.targetColumn);
    if (head.taskType === "regression") {
      const bad = (await engine.query(`SELECT CAST(${id} AS VARCHAR) FROM ${tableSql} WHERE ${hasTarget(head.targetColumn)} AND TRY_CAST(${id} AS DOUBLE) IS NULL LIMIT 1`)).rows[0]?.[0];
      if (bad !== undefined) return { ok: false, message: `The regression target "${head.targetColumn}" isn't numeric (it contains "${String(bad)}"). Set the Output node to classification, or encode the column first.` };
      continue;
    }
    const distinct = await engine.query(`SELECT DISTINCT CAST(${id} AS VARCHAR) FROM ${tableSql} WHERE ${hasTarget(head.targetColumn)} LIMIT ${MAX_CLASSES + 1}`);
    const labels = distinct.rows.map((r) => String(r[0])).sort();
    if (labels.length > MAX_CLASSES) return { ok: false, message: `The target "${head.targetColumn}" has more than ${MAX_CLASSES} distinct values, it looks like an identifier rather than a class.` };
    if (head.taskType === "classification" && labels.length < 2) return { ok: false, message: `The target "${head.targetColumn}" has ${labels.length} distinct value(s); classification needs at least 2.` };
    if (head.taskType === "binary" && labels.length !== 2) return { ok: false, message: `The target "${head.targetColumn}" is set to binary but has ${labels.length} distinct values.` };
    labelValues[head.targetColumn] = labels;
  }
  return { ok: true, facts: { labelValues, counts, usableRows, totalRows, warnings } };
}

export interface TrainingPage {
  rows: number;
  width: number;
  /** `rows` vectors of `width` numbers, row after row. */
  features: Float32Array;
  /** One array per head, in the order of `heads`: the class index (classification, binary) or the value (regression), per row. */
  targets: Float32Array[];
}

/** One page of a partition ("train", "val" or "test") of the usable rows, in table order. */
export async function readTrainingPage(input: { engine: EngineHandle; tableSql: string; heads: PagedHead[]; labelValues: Record<string, string[]>; featureNames: string[]; split: string; offset: number; limit: number }): Promise<TrainingPage> {
  const { engine, heads, featureNames } = input;
  const select = [...featureNames.map(featureExpression), ...heads.map((h) => targetExpression(h, input.labelValues[h.targetColumn] ?? []))].join(", ");
  const result = await engine.query(`SELECT ${select} FROM ${input.tableSql} WHERE CAST("split" AS VARCHAR) = ${quoteLiteral(input.split)} AND ${usableWhere(heads)} LIMIT ${input.limit} OFFSET ${input.offset}`);
  const rows = result.rows.length;
  const width = featureNames.length;
  const features = new Float32Array(rows * width);
  const targets = heads.map(() => new Float32Array(rows));
  result.rows.forEach((row, r) => {
    for (let c = 0; c < width; c++) features[r * width + c] = Number(row[c]) || 0;
    for (let h = 0; h < heads.length; h++) targets[h][r] = Number(row[width + h]);
  });
  return { rows, width, features, targets };
}
