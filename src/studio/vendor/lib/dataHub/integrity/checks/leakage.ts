// Target leakage (M8, §4.2 T1 to T4): a feature that is the answer, or nearly. Each feature is scored on its own against the target, on the training rows, and confirmed on held-out rows, so a
// feature that is only "perfect" by memorisation (an id, a value that occurs once) is not flagged: a stump that learned it in training has nothing to say about rows it has not seen.

import { isMissing, keyOf, rowsOf, type ScanContext } from "../context";
import { auc, binOf, pearson, plural, quantileEdges, sampleOf, share } from "../stats";
import type { IntegrityFix, IntegrityLimits, Part } from "../types";
import type { Found } from "./split";

export const THRESHOLDS = { auc: { warn: 0.95, block: 0.99 }, accuracy: { warn: 0.95, block: 0.99 }, correlation: { warn: 0.97, block: 0.99 } };
/** A stump must beat the majority class by this much to count: on a target that is 98% one class, "always guess it" is already 0.98. */
const MIN_GAIN = 0.05;
const MAX_UNIQUE_RATIO = 0.9;

type Method = "auc" | "accuracy" | "correlation";

interface Score {
  column: string;
  method: Method;
  /** On the training rows. */
  train: number;
  /** On the rows used to confirm it (held-out rows, else all rows). */
  confirm: number;
  confirmed: boolean;
}

const OUTCOME_WORDS = /(^|_)(date|amount|refund\w*|cancel\w*|closed?|resolved|resolution|outcome|result|status|churn\w*|default\w*|fraud\w*|converted|conversion|approved|paid|payment|total|final|after|post)(_|$)/i;

function numbersOf(values: unknown[], rows: number[]): { rows: number[]; values: number[] } {
  const keptRows: number[] = [];
  const out: number[] = [];
  for (const row of rows) {
    const v = values[row];
    if (isMissing(v)) continue;
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) continue;
    keptRows.push(row);
    out.push(n);
  }
  return { rows: keptRows, values: out };
}

/** How well a column alone separates two classes, whichever way round it points: 0.5 is nothing, 1 is perfect. */
function aucOf(values: unknown[], rows: number[], positive: (row: number) => boolean): number {
  const { rows: kept, values: nums } = numbersOf(values, rows);
  const a = auc(nums, kept.map(positive));
  return Number.isNaN(a) ? 0.5 : Math.max(a, 1 - a);
}

/** The accuracy of guessing, for each value (or bin) of a column, the class that was most common among the training rows with it. Values not seen in training get the overall majority. */
function stumpAccuracy(keyOfRow: (row: number) => string, label: (row: number) => string, trainRows: number[], testRows: number[]): { accuracy: number; baseline: number } {
  const byValue = new Map<string, Map<string, number>>();
  const overall = new Map<string, number>();
  for (const row of trainRows) {
    const k = keyOfRow(row);
    const l = label(row);
    let counts = byValue.get(k);
    if (!counts) byValue.set(k, (counts = new Map()));
    counts.set(l, (counts.get(l) ?? 0) + 1);
    overall.set(l, (overall.get(l) ?? 0) + 1);
  }
  const top = (counts: Map<string, number>) => [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ["", -1] as [string, number])[0];
  const fallback = top(overall);
  const guess = new Map([...byValue].map(([k, counts]) => [k, top(counts)]));
  let right = 0;
  let base = 0;
  for (const row of testRows) {
    const l = label(row);
    if ((guess.get(keyOfRow(row)) ?? fallback) === l) right++;
    if (fallback === l) base++;
  }
  return { accuracy: share(right, testRows.length), baseline: share(base, testRows.length) };
}

function scoreOne(context: ScanContext, column: string, values: unknown[], trainRows: number[], confirmRows: number[], confirmed: boolean): Score | null {
  const target = context.columns.get(context.target!)!;
  const kind = context.kinds.get(column);
  if (kind === "text" || kind === "empty") return null;
  const classes = context.task === "classification" ? new Set(target.filter((v) => !isMissing(v)).map(keyOf)) : null;

  if (context.task === "regression") {
    if (kind !== "numeric") return null;
    const t = numbersOf(target, trainRows);
    const c = numbersOf(target, confirmRows);
    const read = (rows: number[], targetNums: { rows: number[]; values: number[] }) => {
      const x: number[] = [];
      const y: number[] = [];
      const lookup = new Map(targetNums.rows.map((row, i) => [row, targetNums.values[i]]));
      for (const row of rows) {
        const v = Number(values[row]);
        const w = lookup.get(row);
        if (isMissing(values[row]) || !Number.isFinite(v) || w === undefined) continue;
        x.push(v);
        y.push(w);
      }
      return Math.abs(pearson(x, y));
    };
    return { column, method: "correlation", train: read(trainRows, t), confirm: read(confirmRows, c), confirmed };
  }
  if (!classes || classes.size < 2) return null;

  if (classes.size === 2 && kind === "numeric") {
    const [first] = [...classes].sort();
    const positive = (row: number) => keyOf(target[row]) !== first;
    return { column, method: "auc", train: aucOf(values, trainRows, positive), confirm: aucOf(values, confirmRows, positive), confirmed };
  }

  // A stump: the value itself for a category, a quantile bin for a number.
  let keyFor: (row: number) => string;
  if (kind === "numeric") {
    const edges = quantileEdges(numbersOf(values, trainRows).values, 20);
    keyFor = (row) => (isMissing(values[row]) || !Number.isFinite(Number(values[row])) ? "∅" : String(binOf(Number(values[row]), edges)));
  } else {
    const distinct = new Set(trainRows.map((row) => keyOf(values[row])));
    if (distinct.size / Math.max(1, trainRows.length) >= MAX_UNIQUE_RATIO) return null;
    keyFor = (row) => keyOf(values[row]);
  }
  const label = (row: number) => keyOf(target[row]);
  const onTrain = stumpAccuracy(keyFor, label, trainRows, trainRows);
  const onConfirm = stumpAccuracy(keyFor, label, trainRows, confirmRows);
  // The stump has to beat "always guess the commonest class" by a margin, on both.
  const gain = (r: { accuracy: number; baseline: number }) => (r.accuracy - r.baseline >= MIN_GAIN ? r.accuracy : 0);
  return { column, method: "accuracy", train: gain(onTrain), confirm: gain(onConfirm), confirmed };
}

const severityOf = (score: Score): "blocking" | "warning" | null => {
  const t = THRESHOLDS[score.method];
  const low = Math.min(score.train, score.confirm);
  if (low >= t.block && score.confirmed) return "blocking";
  if (low >= t.warn) return "warning";
  return null;
};

const describe = (score: Score) => (score.method === "auc" ? `an AUC of ${score.confirm.toFixed(3)}` : score.method === "accuracy" ? `${(score.confirm * 100).toFixed(1)}% accuracy` : `a correlation of ${score.confirm.toFixed(3)}`);

export interface LeakageResult {
  findings: Found[];
  /** The columns T1 flagged, for T4. */
  flagged: Map<string, Score>;
  note: string | null;
}

/** T1 and T2: each feature (and the order of the rows, and the id columns) on its own against the target. */
export function singleFeature(context: ScanContext, limits: IntegrityLimits): LeakageResult {
  if (!context.target || !context.task) return { findings: [], flagged: new Map(), note: "no target, so no feature was checked against it" };
  const target = context.columns.get(context.target)!;
  const labelled = (row: number) => !isMissing(target[row]);
  let trainRows = rowsOf(context, "train").filter(labelled);
  let confirmRows = rowsOf(context, "test").filter(labelled);
  if (confirmRows.length === 0) confirmRows = rowsOf(context, "validation").filter(labelled);
  let confirmed = true;
  if (trainRows.length === 0 || confirmRows.length === 0) {
    // no split to confirm on: the whole table, as the Schema Editor's own check does
    const all = context.part.map((_, i) => i).filter(labelled);
    trainRows = all;
    confirmRows = all;
    confirmed = context.splitSource === "none";
  }
  trainRows = sampleOf(trainRows, limits.leakageRows);
  confirmRows = sampleOf(confirmRows, limits.leakageRows);

  const findings: Found[] = [];
  const flagged = new Map<string, Score>();
  const notes: string[] = [];
  const features = context.features.slice(0, limits.leakageFeatures);
  if (context.features.length > features.length) notes.push(`checked ${features.length} of ${context.features.length} features`);
  if (trainRows.length < context.part.length && context.n > limits.leakageRows) notes.push(`on a sample of ${limits.leakageRows.toLocaleString("en-US")} rows`);

  for (const column of features) {
    const score = scoreOne(context, column, context.columns.get(column)!, trainRows, confirmRows, confirmed);
    if (!score) continue;
    const severity = severityOf(score);
    if (!severity) continue;
    flagged.set(column, score);
    const fixes: IntegrityFix[] = [{ kind: "role", label: `Do not use ${column} as a feature`, column, role: "ignore" }, { kind: "review", label: `Ask whether ${column} is known before the prediction is made` }];
    findings.push({
      id: `T1:${column}`,
      check: "T1",
      category: "leakage",
      severity,
      title: `${column} predicts ${context.target} on its own, with ${describe(score)}`,
      why: `A feature that is the answer, or nearly, makes a model look excellent and be useless: it will not have that value when it has to predict. ${score.confirmed ? `It holds on rows the model was not trained on, so it is not memorisation.` : "There are no held-out rows to confirm it on, so this is measured on all of the rows."}`,
      measure: { affectedRows: context.n, share: 1, score: score.confirm },
      evidence: { columns: [column], limit: 1 },
      fixes,
    });
  }

  // T2: the order the rows came in, and any id column.
  const order = (_: unknown, i: number) => i;
  const positions = context.part.map(order);
  const candidates: { name: string; values: unknown[] }[] = [{ name: "the order of the rows", values: positions }, ...context.idColumns.map((name) => ({ name, values: context.columns.get(name)! })), ...context.features.filter((n) => !context.idColumns.includes(n) && /(^|_)(id|index|idx)$/i.test(n)).map((name) => ({ name, values: context.columns.get(name)! }))];
  const seen = new Set<string>();
  for (const { name, values } of candidates) {
    if (seen.has(name)) continue;
    seen.add(name);
    const treatAs = { ...context, kinds: new Map([...context.kinds, [name, "numeric" as const]]) } as ScanContext;
    const score = scoreOne(treatAs, name, values, trainRows, confirmRows, confirmed);
    if (!score) continue;
    const severity = severityOf(score);
    if (!severity) continue;
    findings.push({
      id: `T2:${name}`,
      check: "T2",
      category: "leakage",
      severity: context.timeOrdered || context.splitSource === "none" ? severity : "warning",
      title: `${name === "the order of the rows" ? "The order of the rows" : name} predicts ${context.target}, with ${describe(score)}`,
      why: "A file sorted by its label, or an id handed out in the order the outcomes happened, lets a model read the answer off the position. A random split hides it from the score; a sequential one shows it.",
      measure: { affectedRows: context.n, share: 1, score: score.confirm },
      evidence: { columns: name === "the order of the rows" ? [] : [name], limit: 1 },
      fixes: name === "the order of the rows" ? [{ kind: "resplit", label: "Split at random, stratified", mode: "stratified" }] : [{ kind: "role", label: `Mark ${name} as an id, so it is not a feature`, column: name, role: "id" }],
    });
  }
  return { findings, flagged, note: notes.length ? notes.join("; ") : null };
}

/** T3: a feature that is the target under another name, or a one-hot column of it. */
export function targetCopy(context: ScanContext): Found[] {
  if (context.task !== "classification" || !context.target || context.n < 20) return [];
  const target = context.columns.get(context.target)!;
  const rows = target.map((_, i) => i).filter((i) => !isMissing(target[i]));
  if (rows.length < 20) return [];
  const targetValues = new Set(rows.map((i) => keyOf(target[i])));
  if (targetValues.size < 2 || targetValues.size > 50) return [];
  const out: Found[] = [];
  for (const column of context.features) {
    const values = context.columns.get(column)!;
    const used = rows.filter((i) => !isMissing(values[i]));
    if (used.length < rows.length * 0.9) continue;
    const featureValues = new Set(used.map((i) => keyOf(values[i])));
    const pairs = new Set(used.map((i) => `${keyOf(values[i])}\u0001${keyOf(target[i])}`));
    let why: string | null = null;
    if (featureValues.size === targetValues.size && pairs.size === targetValues.size) why = `${column} takes one value for each value of ${context.target}: it is ${context.target} under another name.`;
    else if (featureValues.size === 2) {
      // a 0/1 (or true/false) column that is exactly "target equals c", or its opposite
      const firstValue = keyOf(values[used[0]]);
      for (const c of targetValues) {
        const isC = (i: number) => keyOf(target[i]) === c;
        const direct = used.every((i) => (keyOf(values[i]) === firstValue) === isC(i));
        const inverse = used.every((i) => (keyOf(values[i]) === firstValue) !== isC(i));
        if ((direct || inverse) && new Set(used.map(isC)).size === 2) {
          why = `${column} is "${c}" against the rest of ${context.target}, written as a column of its own.`;
          break;
        }
      }
    }
    if (!why) continue;
    out.push({
      id: `T3:${column}`,
      check: "T3",
      category: "leakage",
      severity: "blocking",
      title: `${column} is a copy of ${context.target}`,
      why: `${why} A model reads the answer from it and learns nothing.`,
      measure: { affectedRows: used.length, share: share(used.length, context.n), score: 1 },
      evidence: { columns: [column], limit: 1 },
      fixes: [{ kind: "role", label: `Do not use ${column} as a feature`, column, role: "ignore" }],
    });
  }
  return out;
}

/** T4: a feature the name of which sounds like an outcome (an amount, a date, a refund), beside a target that is one, and which already scores like a leak. */
export function outcomeNames(context: ScanContext, flagged: Map<string, Score>): Found[] {
  if (!context.target) return [];
  const stem = context.target.toLowerCase().replace(/[^a-z]/g, "").slice(0, 5);
  const out: Found[] = [];
  for (const [column, score] of flagged) {
    const name = column.toLowerCase();
    const sharesStem = stem.length >= 4 && name.replace(/[^a-z]/g, "").includes(stem);
    if (!(sharesStem || OUTCOME_WORDS.test(name))) continue;
    out.push({
      id: `T4:${column}`,
      check: "T4",
      category: "leakage",
      severity: "warning",
      title: `${column} sounds like something that happens after ${context.target}, and it predicts it (${describe(score)})`,
      why: "Ask whether the value is known at the moment the model has to predict. A refund amount, a closing date or a status that is set once the outcome is known is the outcome, not a reason for it.",
      measure: { affectedRows: context.n, share: 1, score: score.confirm },
      evidence: { columns: [column], limit: 1 },
      fixes: [{ kind: "role", label: `Do not use ${column} as a feature`, column, role: "ignore" }],
    });
  }
  return out;
}

export { plural };
export type { Part };
