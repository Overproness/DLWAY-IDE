// Learn Rules: read a labelled table and write a short list of IF-THEN rules a person can check (sequential covering), or fuzzy rules (Wang–Mendel) that say "recency is HIGH and frequency is LOW". The
// step either returns the rules as a table or adds the rule's prediction to every row. The learners are in lib/ml/rules.ts. Fitted on the train rows when the table has been split.

import type { Column, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { applyFuzzyRules, applyRules, describeFuzzyRule, describeRule, learnFuzzyRules, learnRules, type Cell, type FeatureInfo, type FuzzyModel, type RuleList } from "../../../rules";

type Params = Record<string, unknown>;

interface State {
  method: "if-then" | "fuzzy";
  features: FeatureInfo[];
  /** The columns the features were read from, in order. */
  columns: string[];
  target: string;
  list?: RuleList;
  fuzzy?: FuzzyModel;
}

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
const isNumeric = (c: Column): boolean => c.type === "float64" || c.type === "int64";
const blank = (v: unknown): boolean => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));

function cellsOf(columns: Column[], i: number): Cell[] {
  return columns.map((c) => {
    const v = c.values[i];
    if (blank(v)) return null;
    return isNumeric(c) ? Number(v) : String(v);
  });
}

const learnRulesStep: Transform<Params, State> = {
  id: "learn-rules",
  name: "Learn Rules",
  category: "featureEngineering",
  priority: 9,
  description: "Learn a short list of IF-THEN rules (or fuzzy rules like \"recency is HIGH\") from a labelled table, to read, check and apply, as a decision-rule learner does.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      target: { type: "columns", label: "Column to predict (the classes)", columnRole: "target", minColumns: 1, maxColumns: 1, required: true },
      columns: { type: "multiselect", label: "Columns the rules may use (empty = all the others)", default: [], columnRole: "input" },
      method: {
        type: "select",
        label: "Kind of rule",
        enum: ["if-then", "fuzzy"],
        default: "if-then",
        options: [{ value: "if-then", label: "IF-THEN rules", hint: "Crisp conditions such as recency_days > 150 AND complaints >= 2" }, { value: "fuzzy", label: "Fuzzy rules", hint: "Number columns cut into overlapping low / medium / high sets; the strongest rule wins" }],
      },
      maxRules: { type: "number", label: "Most rules", default: 10, minimum: 1, maximum: 200 },
      maxConditions: { type: "number", label: "Most conditions in a rule", default: 3, minimum: 1, maximum: 8, visibleWhen: { field: "method", in: ["if-then"] } },
      minConfidence: { type: "number", label: "A rule is finished once this share of the rows it covers are right", default: 0.9, minimum: 0.5, maximum: 1, visibleWhen: { field: "method", in: ["if-then"] }, advanced: true },
      minSupport: { type: "number", label: "Fewest rows a rule must cover", default: 5, minimum: 1, advanced: true },
      fuzzySets: { type: "select", label: "Sets for each number column", enum: [3, 5], default: 3, options: [{ value: 3, label: "3: low, medium, high" }, { value: 5, label: "5: very low … very high" }], visibleWhen: { field: "method", in: ["fuzzy"] } },
      output: { type: "select", label: "Result", enum: ["rules", "predictions"], default: "rules", options: [{ value: "rules", label: "The rules, as a table" }, { value: "predictions", label: "The table with each row's prediction", hint: "Adds the class the rules give, and the rule that gave it" }] },
    },
    required: ["target"],
  },
  validateParams: (p) => (!text(p.target) ? "Pick the column to predict." : null),

  fit(df, params): State {
    const target = text(params.target);
    const targetColumn = df.columns.find((c) => c.name === target);
    if (!targetColumn) throw new Error(`The table has no column "${target}".`);
    const picked = names(params.columns);
    const usable = df.columns.filter((c) => c.name !== target && (picked.length === 0 || picked.includes(c.name)) && (isNumeric(c) || new Set(c.values.filter((v) => !blank(v)).map(String)).size <= 30));
    if (usable.length === 0) throw new Error("There are no columns for the rules to use.");
    const rows = Array.from({ length: df.rowCount }, (_, i) => i).filter((i) => !blank(targetColumn.values[i]));
    if (rows.length < 10) throw new Error("Rule learning needs at least 10 rows with a class.");
    const cells = rows.map((i) => cellsOf(usable, i));
    const labels = rows.map((i) => String(targetColumn.values[i]));
    const features = usable.map((c) => ({ name: c.name, numeric: isNumeric(c) }));
    const method = text(params.method, "if-then") === "fuzzy" ? "fuzzy" : "if-then";
    const base = { method, features, columns: usable.map((c) => c.name), target } as const;
    if (method === "fuzzy") {
      return { ...base, fuzzy: learnFuzzyRules(cells, labels, features, { sets: num(params.fuzzySets, 3) === 5 ? 5 : 3, maxRules: Math.trunc(num(params.maxRules, 10)), minSupport: Math.trunc(num(params.minSupport, 5)) }) };
    }
    return {
      ...base,
      list: learnRules(cells, labels, features, { maxRules: Math.trunc(num(params.maxRules, 10)), maxConditions: Math.trunc(num(params.maxConditions, 3)), minConfidence: num(params.minConfidence, 0.9), minSupport: Math.trunc(num(params.minSupport, 5)) }),
    };
  },

  transform(df, params, state): TransformResult {
    const cols = state.columns.map((n) => df.columns.find((c) => c.name === n));
    if (cols.some((c) => !c)) throw new Error(`The table no longer has all of these columns: ${state.columns.join(", ")}.`);
    const note = state.list
      ? `${state.list.rules.length} rule${state.list.rules.length === 1 ? "" : "s"}, ${(state.list.trainAccuracy * 100).toFixed(1)}% of the training rows right, otherwise "${state.list.defaultLabel}"`
      : `${state.fuzzy!.rules.length} fuzzy rules, ${(state.fuzzy!.trainAccuracy * 100).toFixed(1)}% of the training rows right, otherwise "${state.fuzzy!.defaultLabel}"`;
    if (text(params.output, "rules") === "predictions") {
      const rows = Array.from({ length: df.rowCount }, (_, i) => cellsOf(cols as Column[], i));
      const label: string[] = [];
      const used: (string | null)[] = [];
      const strengthOf: (number | null)[] = [];
      for (const row of rows) {
        if (state.list) {
          const r = applyRules(state.list, row);
          label.push(r.label);
          used.push(r.rule === null ? "default" : `rule ${r.rule + 1}`);
        } else {
          const r = applyFuzzyRules(state.fuzzy!, row);
          label.push(r.label);
          used.push(r.rule === null ? "default" : `rule ${r.rule + 1}`);
          strengthOf.push(r.strength);
        }
      }
      const added: Column[] = [{ name: "rule_prediction", type: "string", values: label }, { name: "rule_used", type: "string", values: used }];
      if (state.fuzzy) added.push({ name: "rule_strength", type: "float64", values: strengthOf });
      const kept = df.columns.filter((c) => !added.some((a) => a.name === c.name));
      return { df: { ...df, columns: [...kept, ...added] }, diagnostics: [note] };
    }
    const column = (name: string, type: Column["type"], values: Column["values"]): Column => ({ name, type, values });
    if (state.list) {
      const rules = state.list.rules;
      return {
        df: {
          rowCount: rules.length + 1,
          columns: [
            column("rule", "int64", [...rules.map((_, i) => i + 1), null]),
            column("if_then", "string", [...rules.map((r) => describeRule(r, state.features)), `OTHERWISE ${state.list.defaultLabel}`]),
            column("class", "string", [...rules.map((r) => r.label), state.list.defaultLabel]),
            column("covered", "int64", [...rules.map((r) => r.covered), null]),
            column("correct", "int64", [...rules.map((r) => r.correct), null]),
            column("confidence", "float64", [...rules.map((r) => r.confidence), state.list.trainAccuracy]),
          ],
        },
        diagnostics: [note],
      };
    }
    const fuzzy = state.fuzzy!;
    return {
      df: {
        rowCount: fuzzy.rules.length,
        columns: [
          column("rule", "int64", fuzzy.rules.map((_, i) => i + 1)),
          column("if_then", "string", fuzzy.rules.map((r) => describeFuzzyRule(fuzzy, r))),
          column("class", "string", fuzzy.rules.map((r) => r.label)),
          column("weight", "float64", fuzzy.rules.map((r) => r.weight)),
          column("support", "int64", fuzzy.rules.map((r) => r.support)),
        ],
      },
      diagnostics: [note],
    };
  },

  fitTransform(df, params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
  describeFit: (state) => `${state.method === "fuzzy" ? state.fuzzy!.rules.length : state.list!.rules.length} rules for ${state.target}`,
};

registerTransform(learnRulesStep);
export { learnRulesStep };

