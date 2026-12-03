// Rule induction: learn a short list of IF-THEN rules from labelled rows, so the model can be read by a person. Two learners:
//   if-then   sequential covering (the CN2 / RIPPER family): grow one rule at a time by adding the condition with the best FOIL information gain until it is precise enough, remove the rows it covers, repeat;
//             classes are taken from the rarest to the commonest, and the commonest is the default.
//   fuzzy     Wang–Mendel: every number column is cut into overlapping fuzzy sets (low, medium, high), each training row writes one rule from the sets it belongs to most, rules with the same
//             IF part keep the class with the most weight, and a row is classified by the class whose rules fire most strongly.

export type Cell = number | string | null;

export interface FeatureInfo {
  name: string;
  numeric: boolean;
}

// ---- crisp rules ------------------------------------------------------------------------------------------------------------------------

export interface Condition {
  feature: number;
  /** "<=" or ">" for a number, "=" for a category. */
  op: "<=" | ">" | "=";
  value: number | string;
}

export interface Rule {
  conditions: Condition[];
  /** The class it predicts. */
  label: string;
  /** Training rows it covers (that no earlier rule covered), and how many of them are of its class. */
  covered: number;
  correct: number;
  /** correct / covered. */
  confidence: number;
}

export interface RuleList {
  rules: Rule[];
  defaultLabel: string;
  /** The share of all the training rows the rules classify correctly, the default included. */
  trainAccuracy: number;
}

export interface RuleOptions {
  /** The most rules to learn (default 10). */
  maxRules?: number;
  /** The most conditions in a rule (default 4). */
  maxConditions?: number;
  /** A rule is finished once this share of the rows it covers are of its class (default 0.9). */
  minConfidence?: number;
  /** A rule must cover at least this many rows (default 5). */
  minSupport?: number;
}

const matches = (c: Condition, row: readonly Cell[]): boolean => {
  const v = row[c.feature];
  if (v === null || v === undefined) return false;
  if (c.op === "=") return String(v) === String(c.value);
  return c.op === "<=" ? (v as number) <= (c.value as number) : (v as number) > (c.value as number);
};

export const ruleMatches = (rule: Pick<Rule, "conditions">, row: readonly Cell[]): boolean => rule.conditions.every((c) => matches(c, row));

/** Up to 12 cut points for a number column: the midpoints between neighbouring quantiles of its distinct values. */
function thresholds(values: readonly number[]): number[] {
  const distinct = [...new Set(values)].sort((a, b) => a - b);
  if (distinct.length < 2) return [];
  const picks = distinct.length <= 13 ? distinct.slice(0, -1).map((_, i) => i) : Array.from({ length: 12 }, (_, k) => Math.floor(((k + 1) * (distinct.length - 1)) / 13));
  return [...new Set(picks.map((i) => (distinct[i] + distinct[Math.min(i + 1, distinct.length - 1)]) / 2))];
}

export function learnRules(rows: readonly (readonly Cell[])[], labels: readonly string[], features: readonly FeatureInfo[], options: RuleOptions = {}): RuleList {
  const maxRules = options.maxRules ?? 10;
  const maxConditions = options.maxConditions ?? 4;
  const minConfidence = options.minConfidence ?? 0.9;
  const minSupport = options.minSupport ?? 5;
  const classes = [...new Set(labels)];
  if (classes.length < 2) throw new Error("Rule learning needs a target with at least two classes.");
  const counts = new Map(classes.map((c) => [c, labels.filter((l) => l === c).length]));
  // The rarest class first; the commonest is left for the default.
  const order = [...classes].sort((a, b) => (counts.get(a) as number) - (counts.get(b) as number) || classes.indexOf(a) - classes.indexOf(b));
  const defaultLabel = order[order.length - 1];
  const candidates: Condition[] = [];
  features.forEach((f, j) => {
    if (f.numeric) {
      for (const t of thresholds(rows.map((r) => r[j]).filter((v): v is number => typeof v === "number"))) {
        candidates.push({ feature: j, op: "<=", value: t }, { feature: j, op: ">", value: t });
      }
    } else for (const v of new Set(rows.map((r) => r[j]).filter((x): x is string => x !== null && x !== undefined))) candidates.push({ feature: j, op: "=", value: String(v) });
  });

  let remaining = rows.map((_, i) => i);
  const rules: Rule[] = [];
  for (const target of order.slice(0, -1)) {
    while (rules.length < maxRules) {
      const positives = remaining.filter((i) => labels[i] === target).length;
      if (positives < minSupport) break;
      // Grow one rule: the condition with the best FOIL gain, until the rule is precise enough or cannot grow.
      let covered = remaining;
      const conditions: Condition[] = [];
      for (let step = 0; step < maxConditions; step++) {
        const p0 = covered.filter((i) => labels[i] === target).length;
        const n0 = covered.length - p0;
        if (n0 === 0) break;
        let best: { c: Condition; gain: number; rows: number[] } | null = null;
        for (const c of candidates) {
          if (conditions.some((x) => x.feature === c.feature && x.op === c.op && x.value === c.value)) continue;
          const keep = covered.filter((i) => matches(c, rows[i]));
          const p1 = keep.filter((i) => labels[i] === target).length;
          if (p1 < minSupport || p1 === 0) continue;
          const gain = p1 * (Math.log2(p1 / keep.length) - Math.log2(p0 / (p0 + n0)));
          if (!best || gain > best.gain + 1e-12) best = { c, gain, rows: keep };
        }
        if (!best || best.gain <= 1e-9) break;
        conditions.push(best.c);
        covered = best.rows;
        if (covered.filter((i) => labels[i] === target).length / covered.length >= minConfidence) break;
      }
      const correct = covered.filter((i) => labels[i] === target).length;
      if (conditions.length === 0 || covered.length < minSupport || correct / covered.length <= (counts.get(target) as number) / rows.length) break;
      rules.push({ conditions, label: target, covered: covered.length, correct, confidence: correct / covered.length });
      const gone = new Set(covered);
      remaining = remaining.filter((i) => !gone.has(i));
    }
  }
  const hit = rows.filter((r, i) => {
    const rule = rules.find((x) => ruleMatches(x, r));
    return (rule ? rule.label : defaultLabel) === labels[i];
  }).length;
  return { rules, defaultLabel, trainAccuracy: hit / rows.length };
}

/** The first rule that matches a row (null: none, so the default class). */
export function applyRules(list: RuleList, row: readonly Cell[]): { label: string; rule: number | null } {
  const at = list.rules.findIndex((r) => ruleMatches(r, row));
  return at < 0 ? { label: list.defaultLabel, rule: null } : { label: list.rules[at].label, rule: at };
}

export function describeCondition(c: Condition, features: readonly FeatureInfo[]): string {
  const name = features[c.feature].name;
  return c.op === "=" ? `${name} = ${c.value}` : `${name} ${c.op} ${Number((c.value as number).toPrecision(5))}`;
}

export const describeRule = (rule: Rule, features: readonly FeatureInfo[]): string => `IF ${rule.conditions.map((c) => describeCondition(c, features)).join(" AND ")} THEN ${rule.label}`;

// ---- fuzzy rules ------------------------------------------------------------------------------------------------------------------------

export interface FuzzyRule {
  /** For each feature: the index of its fuzzy set, or -1 when the rule does not look at it. */
  sets: number[];
  label: string;
  /** How strongly the rows that wrote it belong to it (the sum of their degrees). */
  weight: number;
  /** Rows that wrote this rule. */
  support: number;
}

export interface FuzzyModel {
  features: FeatureInfo[];
  /** Per number feature: the centres of its sets, low to high; a category has none. */
  centres: (number[] | null)[];
  setNames: string[];
  /** The categories seen for each category feature (their sets are the categories themselves). */
  categories: (string[] | null)[];
  rules: FuzzyRule[];
  defaultLabel: string;
  trainAccuracy: number;
}

const SET_NAMES: Record<number, string[]> = { 3: ["low", "medium", "high"], 5: ["very low", "low", "medium", "high", "very high"] };

/** The degree to which a value belongs to the triangular set with the given centres[index]; the outer sets are open on their outer side. */
export function membership(centres: readonly number[], index: number, v: number): number {
  const c = centres[index];
  const left = index > 0 ? centres[index - 1] : -Infinity;
  const right = index < centres.length - 1 ? centres[index + 1] : Infinity;
  if (v <= left || v >= right) return 0;
  if (v === c) return 1;
  if (v < c) return left === -Infinity ? 1 : (v - left) / (c - left);
  return right === Infinity ? 1 : (right - v) / (right - c);
}

function strength(model: Pick<FuzzyModel, "centres" | "categories">, rule: FuzzyRule, row: readonly Cell[]): number {
  let s = 1;
  for (let j = 0; j < rule.sets.length; j++) {
    const set = rule.sets[j];
    if (set < 0) continue;
    const v = row[j];
    if (v === null || v === undefined) return 0;
    const centres = model.centres[j];
    s *= centres ? membership(centres, set, v as number) : String(v) === (model.categories[j] as string[])[set] ? 1 : 0;
    if (s === 0) return 0;
  }
  return s;
}

export function learnFuzzyRules(rows: readonly (readonly Cell[])[], labels: readonly string[], features: readonly FeatureInfo[], options: { sets?: 3 | 5; maxRules?: number; minSupport?: number } = {}): FuzzyModel {
  const k = options.sets ?? 3;
  const classes = [...new Set(labels)];
  if (classes.length < 2) throw new Error("Rule learning needs a target with at least two classes.");
  const centres: (number[] | null)[] = features.map((f, j) => {
    if (!f.numeric) return null;
    const xs = rows.map((r) => r[j]).filter((v): v is number => typeof v === "number");
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    return Array.from({ length: k }, (_, i) => lo + ((hi - lo) * i) / (k - 1));
  });
  const categories = features.map((f, j) => (f.numeric ? null : [...new Set(rows.map((r) => r[j]).filter((v): v is string => v !== null && v !== undefined).map(String))]));
  // Every row writes the rule of the sets it belongs to most.
  const written = new Map<string, { sets: number[]; weights: Map<string, number>; support: number }>();
  rows.forEach((row, i) => {
    let degree = 1;
    const sets = features.map((f, j) => {
      const v = row[j];
      if (v === null || v === undefined) return -1;
      if (centres[j]) {
        let best = 0;
        let bestM = -1;
        for (let s = 0; s < k; s++) {
          const m = membership(centres[j] as number[], s, v as number);
          if (m > bestM) {
            bestM = m;
            best = s;
          }
        }
        degree *= Math.max(bestM, 1e-6);
        return best;
      }
      return (categories[j] as string[]).indexOf(String(v));
    });
    const key = sets.join(",");
    const entry = written.get(key) ?? { sets, weights: new Map<string, number>(), support: 0 };
    entry.weights.set(labels[i], (entry.weights.get(labels[i]) ?? 0) + degree);
    entry.support++;
    written.set(key, entry);
  });
  const all: FuzzyRule[] = [...written.values()].map((e) => {
    const [label, weight] = [...e.weights].sort((a, b) => b[1] - a[1])[0];
    return { sets: e.sets, label, weight, support: e.support };
  });
  const minSupport = options.minSupport ?? 1;
  const kept = all.filter((r) => r.support >= minSupport).sort((a, b) => b.weight - a.weight).slice(0, options.maxRules ?? 50);
  const counts = new Map(classes.map((c) => [c, labels.filter((l) => l === c).length]));
  const defaultLabel = classes.sort((a, b) => (counts.get(b) as number) - (counts.get(a) as number))[0];
  const model: FuzzyModel = { features: [...features], centres, setNames: SET_NAMES[k], categories, rules: kept, defaultLabel, trainAccuracy: 0 };
  const hit = rows.filter((r, i) => applyFuzzyRules(model, r).label === labels[i]).length;
  model.trainAccuracy = hit / rows.length;
  return model;
}

/** The class whose rules fire most strongly for the row, with the strength; the default class when no rule fires. */
export function applyFuzzyRules(model: FuzzyModel, row: readonly Cell[]): { label: string; strength: number; rule: number | null } {
  let best = { label: model.defaultLabel, strength: 0, rule: null as number | null };
  model.rules.forEach((rule, i) => {
    const s = strength(model, rule, row) * rule.weight;
    if (s > best.strength) best = { label: rule.label, strength: s, rule: i };
  });
  return best;
}

export function describeFuzzyRule(model: FuzzyModel, rule: FuzzyRule): string {
  const parts = rule.sets.flatMap((set, j) => (set < 0 ? [] : [`${model.features[j].name} is ${model.centres[j] ? model.setNames[set].toUpperCase() : (model.categories[j] as string[])[set]}`]));
  return `IF ${parts.join(" AND ")} THEN ${rule.label}`;
}
