// Probabilistic record linkage (Fellegi–Sunter): decide which rows of two tables describe the same person or company when no key is shared. Each pair of rows is compared
// on several fields; a field either agrees (equal after tidying, or close enough as text) or does not. How much an agreement counts depends on how often matching pairs agree
// on it (m) against how often unrelated pairs agree by chance (u): agreeing on a surname is weak evidence, agreeing on a date of birth is strong. The probabilities are
// not asked for: they are estimated from the data itself by expectation-maximisation. A pair's weight is the sum of the fields' log-likelihood ratios.

import type { CellValue, Column, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { jaroWinkler } from "../../stringDistance";

type Params = Record<string, unknown>;
interface State {
  right: { columns: Column[]; rowCount: number };
}

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const tidy = (v: CellValue | undefined): string => (v === null || v === undefined ? "" : String(v).trim().toLowerCase().replace(/\s+/g, " "));

export interface FieldPair {
  left: string;
  right: string;
}

export interface LinkedPair {
  left: number;
  right: number;
  /** Which fields agreed. */
  agreement: boolean[];
  weight: number;
  probability: number;
}

export interface LinkageModel {
  /** Probability a field agrees given the rows are the same record, per field. */
  m: number[];
  /** Probability a field agrees given the rows are different records, per field. */
  u: number[];
  /** Share of compared pairs that are the same record. */
  p: number;
  iterations: number;
}

/** Fits m, u and p to the agreement patterns of all compared pairs by expectation-maximisation. Patterns are counted first so the cost does not grow with the pairs. */
export function estimateLinkage(patterns: boolean[][], iterations = 60, fixedU?: number[]): LinkageModel {
  const fields = patterns[0]?.length ?? 0;
  const counts = new Map<string, { pattern: boolean[]; n: number }>();
  for (const pattern of patterns) {
    const key = pattern.map((b) => (b ? 1 : 0)).join("");
    const entry = counts.get(key);
    if (entry) entry.n++;
    else counts.set(key, { pattern, n: 1 });
  }
  const total = patterns.length;
  let m = new Array<number>(fields).fill(0.9);
  let u = new Array<number>(fields).fill(0.1);
  let p = 0.1;
  // Start u from the observed agreement rates: most pairs are not matches, so it is close to the truth, and it keeps EM from settling on the swapped labelling.
  u = fixedU ?? u.map((_, k) => {
    let agree = 0;
    for (const { pattern, n } of counts.values()) if (pattern[k]) agree += n;
    return Math.min(0.5, Math.max(1e-4, agree / Math.max(1, total)));
  });
  const clamp = (x: number) => Math.min(1 - 1e-6, Math.max(1e-6, x));
  let done = 0;
  for (; done < iterations; done++) {
    let sumG = 0;
    const mNum = new Array<number>(fields).fill(0);
    const uNum = new Array<number>(fields).fill(0);
    for (const { pattern, n } of counts.values()) {
      let pm = p;
      let pu = 1 - p;
      for (let k = 0; k < fields; k++) {
        pm *= pattern[k] ? m[k] : 1 - m[k];
        pu *= pattern[k] ? u[k] : 1 - u[k];
      }
      const g = pm / (pm + pu || 1);
      sumG += g * n;
      for (let k = 0; k < fields; k++) {
        if (pattern[k]) {
          mNum[k] += g * n;
          uNum[k] += (1 - g) * n;
        }
      }
    }
    const nextP = clamp(sumG / Math.max(1, total));
    const nextM = mNum.map((x) => clamp(x / Math.max(1e-9, sumG)));
    const nextU = fixedU ?? uNum.map((x) => clamp(x / Math.max(1e-9, total - sumG)));
    const delta = Math.max(Math.abs(nextP - p), ...nextM.map((x, k) => Math.abs(x - m[k])), ...nextU.map((x, k) => Math.abs(x - u[k])));
    m = nextM;
    u = nextU;
    p = nextP;
    if (delta < 1e-7) {
      done++;
      break;
    }
  }
  return { m, u, p, iterations: done };
}

/** The weight of an agreement pattern, in bits: the sum over fields of log2(m/u) for an agreement and log2((1-m)/(1-u)) for a disagreement. */
export function patternWeight(model: LinkageModel, pattern: boolean[]): number {
  return pattern.reduce((w, agree, k) => w + Math.log2(agree ? model.m[k] / model.u[k] : (1 - model.m[k]) / (1 - model.u[k])), 0);
}

/** The probability the pair is the same record, given its weight and the prior: the posterior of Bayes' rule. */
export function patternProbability(model: LinkageModel, weight: number): number {
  const odds = (model.p / (1 - model.p)) * 2 ** weight;
  return odds / (1 + odds);
}

export const recordLinkage: Transform<Params, State> = {
  id: "record-linkage",
  name: "Link records (probabilistic)",
  category: "combine",
  priority: 9,
  description: "Find the rows of two tables that describe the same person or company without a shared key, comparing several fields. How much each field counts is learned from the data (Fellegi–Sunter, estimated by expectation-maximisation).",
  workerRequired: false,
  trainingOnly: false,
  multiInput: true,
  paramsSchema: {
    properties: {
      fields: { type: "keyPairs", label: "Fields to compare (left column, right column)", default: [], required: true },
      agreeAt: { type: "number", label: "Text counts as agreeing from this similarity (1 = identical)", minimum: 0.5, maximum: 1, default: 0.88, description: "Jaro–Winkler similarity of the tidied text (trimmed, one case, single spaces)." },
      blockLeft: { type: "string", label: "Only compare rows that agree on this column of the first table (blocking)", default: "", advanced: true },
      blockRight: { type: "string", label: "… and this column of the second table", default: "", advanced: true },
      matchAbove: { type: "number", label: "A match when the probability is at least", minimum: 0.5, maximum: 1, default: 0.9 },
      possibleAbove: { type: "number", label: "A possible match from", minimum: 0, maximum: 1, default: 0.5 },
      keep: {
        type: "select",
        label: "Keep",
        enum: ["matches", "matches-and-possible", "all"],
        options: [
          { value: "matches", label: "The matches" },
          { value: "matches-and-possible", label: "The matches and the possible matches" },
          { value: "all", label: "Every pair compared" },
        ],
        default: "matches-and-possible",
      },
      oneToOne: { type: "boolean", label: "Each row links to at most one row of the other table (best weight first)", default: true },
      maxPairs: { type: "number", label: "Stop if more pairs than this would be compared", minimum: 100, default: 500000, advanced: true },
    },
    required: ["fields"],
  },
  validateParams: (p: { fields?: unknown; blockLeft?: unknown; blockRight?: unknown; matchAbove?: unknown; possibleAbove?: unknown }) => {
    const fields = (Array.isArray(p.fields) ? p.fields : []) as FieldPair[];
    if (fields.length < 2) return "Choose at least two fields to compare: one field alone cannot say how much each counts.";
    if (fields.some((f) => !f.left || !f.right)) return "Every field needs a column on both sides.";
    if (!!text(p.blockLeft) !== !!text(p.blockRight)) return "Blocking needs a column on both sides, or neither.";
    if (num(p.possibleAbove, 0.5) > num(p.matchAbove, 0.9)) return "A possible match cannot need more than a match does.";
    return null;
  },

  fit(): State {
    return { right: { columns: [], rowCount: 0 } };
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, multiInput transform, use fitMulti/transformMulti"] };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
  fitMulti(inputs: DataFrame[]): State {
    const right = inputs[1] ?? { columns: [], rowCount: 0 };
    return { right: { columns: right.columns, rowCount: right.rowCount } };
  },
  fitTransformMulti(inputs: DataFrame[], params: Params) {
    const state = this.fitMulti!(inputs, params);
    return { result: this.transformMulti!(inputs, params, state), state };
  },

  transformMulti(inputs: DataFrame[], params: Params, state: State): TransformResult {
    const left = inputs[0];
    const right: DataFrame = { columns: state.right.columns, rowCount: state.right.rowCount };
    const fields = ((Array.isArray(params.fields) ? params.fields : []) as FieldPair[]).filter((f) => f.left && f.right);
    const lc = fields.map((f) => left.columns.find((c) => c.name === f.left));
    const rc = fields.map((f) => right.columns.find((c) => c.name === f.right));
    const missing = fields.find((f, k) => !lc[k] || !rc[k]);
    if (missing) return { df: left, diagnostics: [`The column ${!lc[fields.indexOf(missing)] ? missing.left : missing.right} is not in its table`], assertionPassed: false };
    const agreeAt = num(params.agreeAt, 0.88);
    const leftTidy = lc.map((c) => c!.values.map(tidy));
    const rightTidy = rc.map((c) => c!.values.map(tidy));

    // The pairs to compare: all of them, or those that share the blocking value.
    const blockL = left.columns.find((c) => c.name === text(params.blockLeft));
    const blockR = right.columns.find((c) => c.name === text(params.blockRight));
    const pairs: [number, number][] = [];
    const cap = num(params.maxPairs, 500000);
    const tooMany = (): TransformResult => ({ df: left, diagnostics: [`More than ${cap.toLocaleString()} pairs would be compared: block on a column that most rows share with few others, or raise the limit`], assertionPassed: false });
    if (blockL && blockR) {
      const byBlock = new Map<string, number[]>();
      for (let j = 0; j < right.rowCount; j++) {
        const key = tidy(blockR.values[j]);
        if (key === "") continue;
        const bucket = byBlock.get(key);
        if (bucket) bucket.push(j);
        else byBlock.set(key, [j]);
      }
      for (let i = 0; i < left.rowCount; i++) {
        const key = tidy(blockL.values[i]);
        for (const j of byBlock.get(key) ?? []) {
          pairs.push([i, j]);
          if (pairs.length > cap) return tooMany();
        }
      }
    } else {
      if (left.rowCount * right.rowCount > cap) return tooMany();
      for (let i = 0; i < left.rowCount; i++) for (let j = 0; j < right.rowCount; j++) pairs.push([i, j]);
    }
    if (pairs.length === 0) return { df: { columns: [], rowCount: 0 }, diagnostics: ["No pairs to compare"] };

    const agree = (k: number, i: number, j: number): boolean => {
      const a = leftTidy[k][i];
      const b = rightTidy[k][j];
      if (a === "" || b === "") return false;
      return a === b || jaroWinkler(a, b) >= agreeAt;
    };
    const patterns = pairs.map(([i, j]) => fields.map((_, k) => agree(k, i, j)));
    // Pairs that share a blocking value are mostly the same record, so they say little about how often unrelated rows agree by chance. That rate (u) is read from a
    // fixed sample of pairs drawn from everything, and only the rest (m, and the share of matches) is estimated from the compared pairs.
    let fixedU: number[] | undefined;
    if (blockL && blockR && left.rowCount * right.rowCount > 0) {
      let state = 12345;
      const draw = (n: number) => Math.floor(((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648) * n);
      const sample = Math.min(20000, left.rowCount * right.rowCount);
      const agreed = new Array<number>(fields.length).fill(0);
      for (let s = 0; s < sample; s++) {
        const i = draw(left.rowCount);
        const j = draw(right.rowCount);
        fields.forEach((_, k) => {
          if (agree(k, i, j)) agreed[k]++;
        });
      }
      fixedU = agreed.map((a) => Math.min(0.5, Math.max(1e-4, (a + 0.5) / (sample + 1))));
    }
    const model = estimateLinkage(patterns, 60, fixedU);
    const matchAbove = num(params.matchAbove, 0.9);
    const possibleAbove = num(params.possibleAbove, 0.5);
    let linked: LinkedPair[] = pairs.map(([i, j], n) => {
      const weight = patternWeight(model, patterns[n]);
      return { left: i, right: j, agreement: patterns[n], weight, probability: patternProbability(model, weight) };
    });
    linked.sort((a, b) => b.weight - a.weight || a.left - b.left || a.right - b.right);
    if (params.oneToOne !== false) {
      const usedLeft = new Set<number>();
      const usedRight = new Set<number>();
      linked = linked.filter((pair) => {
        if (pair.probability < possibleAbove) return true; // weak pairs are not claimed, so they never block a better one
        if (usedLeft.has(pair.left) || usedRight.has(pair.right)) return false;
        usedLeft.add(pair.left);
        usedRight.add(pair.right);
        return true;
      });
    }
    const status = (p: number) => (p >= matchAbove ? "match" : p >= possibleAbove ? "possible" : "non-match");
    const keep = text(params.keep, "matches-and-possible");
    const kept = linked.filter((pair) => (keep === "all" ? true : keep === "matches" ? pair.probability >= matchAbove : pair.probability >= possibleAbove));
    kept.sort((a, b) => a.left - b.left || b.weight - a.weight);

    const taken = new Set(left.columns.map((c) => c.name));
    const leftOut: Column[] = left.columns.map((c) => ({ name: c.name, type: c.type, values: kept.map((p) => c.values[p.left] ?? null) }));
    const rightOut: Column[] = right.columns.map((c) => {
      let name = c.name;
      if (taken.has(name)) name = `${name}_right`;
      while (taken.has(name)) name += "_";
      taken.add(name);
      return { name, type: c.type, values: kept.map((p) => c.values[p.right] ?? null) };
    });
    const extra: Column[] = [
      { name: "match_weight", type: "float64", values: kept.map((p) => Math.round(p.weight * 1000) / 1000) },
      { name: "match_probability", type: "float64", values: kept.map((p) => Math.round(p.probability * 10000) / 10000) },
      { name: "link_status", type: "string", values: kept.map((p) => status(p.probability)) },
    ];
    const matches = linked.filter((p) => p.probability >= matchAbove).length;
    const possible = linked.filter((p) => p.probability >= possibleAbove && p.probability < matchAbove).length;
    const describe = fields.map((f, k) => `${f.left}≈${f.right}: m ${model.m[k].toFixed(3)}, u ${model.u[k].toFixed(3)}`).join("; ");
    return {
      df: { columns: [...leftOut, ...rightOut, ...extra], rowCount: kept.length },
      diagnostics: [
        `Compared ${pairs.length.toLocaleString()} pairs: ${matches} match${matches === 1 ? "" : "es"}, ${possible} possible (the share of matching pairs is estimated at ${(model.p * 100).toFixed(2)}%, ${model.iterations} rounds)`,
        `How much each field counts: ${describe}`,
      ],
    };
  },

  describeFit: () => "Links the rows of two tables by comparing several fields",
};

registerTransform(recordLinkage);
