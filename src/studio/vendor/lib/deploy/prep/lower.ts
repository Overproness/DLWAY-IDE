// Writing a fitted preprocessing pipeline as a prep program (lib/deploy/runtime/program.ts): the numbers each fitted step learned, written out as the plain steps a page and a Python
// app can run, so that a visitor enters the values as they are in the person's data (a category, a date, a yearly income) and the model still reads what it was trained on.
//
// Each supported transform has a lowerer that reads the step's settings and its fitted state and says what the step does to one row. The rest of the module follows the table's
// columns through the steps (their names and what they hold), finds which of the raw columns the model's features need, which of those the preprocessing fills when they are left
// blank, which have a known set of categories, and how a scaled target is given back in its own units. A step it cannot express is named, and the model keeps its feature-value form.
//
// What it will not do is guess: the steps are held to the real transforms by __tests__/deploy/prep.test.ts, which fits each one, runs it on rows, and runs the program on the same
// rows.

import { resolveColumnChoice } from "@/lib/ml/preprocessing/columnChoice";
import type { ColumnType, FittedStepState, PipelineStep, PreprocessingPipeline } from "@/lib/ml/preprocessing/types";
import type { DatePart, PrepProgram, PrepStep } from "../runtime/program";

export interface PrepSource {
  pipeline: PreprocessingPipeline;
  /** The columns the pipeline was fitted on, as they are in the raw table. */
  inputColumns: { name: string; type: ColumnType }[];
  /** The column(s) the model predicts, which are not inputs. */
  targetColumns: string[];
}

export interface Blocker {
  stepId: string;
  /** The step as the person knows it. */
  step: string;
  reason: string;
}

/** One raw column the program reads. */
export interface PrepInput {
  name: string;
  type: ColumnType;
  /** Every value the preprocessing knows for it, when it is a column of categories and the step that reads it says so. */
  options?: string[];
  /** True when the preprocessing fills the column's missing values, so a visitor may leave it blank. */
  optional: boolean;
}

export type Lowered =
  | {
      ok: true;
      program: PrepProgram;
      inputs: PrepInput[];
      /** The column(s) the model predicts, which are not inputs. */
      targets: string[];
      /** How a scaled target is given back in its own units, by column: value × mul + add. */
      inverse: Record<string, { mul: number; add: number }>;
      /** Targets the preparation changed in a way that cannot be undone (a log, an encoding): the model's answer for them is in its own units, not the data's. */
      changedTargets: string[];
      /** What the program leaves out on purpose: steps that act on rows (filters, sorts, resampling) and have no meaning for one row asked about. */
      skipped: string[];
    }
  | { ok: false; blockers: Blocker[] };

type Frame = { name: string; type: ColumnType }[];
type Effect = { steps: PrepStep[]; frame: Frame } | { blocker: string };

interface Ctx {
  params: Record<string, unknown>;
  state: Record<string, unknown>;
  frame: Frame;
}

/** Steps that decide which rows are kept, in what order, or how many: nothing to do for a single row that is being asked about. */
const ROW_STEPS = new Set(["filter-rows", "sort-rows", "sample-rows", "deduplicate-rows", "drop-missing-rows", "drop-empty-records", "filter-dates", "filter-logic", "keep-rows", "reverse-rows"]);

/** Steps the pipeline itself skips when it is applied to new rows. */
const TRAINING_ONLY = new Set(["split-dataset", "row-split", "smote", "smote-enn", "smote-tomek", "random-oversample", "random-undersample", "near-miss", "data-valuation"]);

const has = (frame: Frame, name: string) => frame.some((c) => c.name === name);
const typeOf = (frame: Frame, name: string) => frame.find((c) => c.name === name)?.type;
const isNumeric = (type: ColumnType | undefined) => type === "float64" || type === "int64";
const withType = (frame: Frame, name: string, type: ColumnType): Frame => frame.map((c) => (c.name === name ? { ...c, type } : c));
/** The columns a step with a `columns` setting acts on: those it names, or every column that `fits` when it names none. */
const targetsOf = (params: Record<string, unknown>, frame: Frame, fits: (type: ColumnType) => boolean): string[] => {
  const named = Array.isArray(params.columns) && params.columns.length > 0 ? (params.columns as string[]) : null;
  return frame.filter((c) => (named ? named.includes(c.name) : fits(c.type))).map((c) => c.name);
};

type Lowerer = (ctx: Ctx) => Effect;

/** state.params[column] for each column the frame has: what a step that learned a few numbers for each column gives back. */
function perColumn<S>(table: Record<string, S> | undefined, frame: Frame, make: (column: string, learned: S) => PrepStep | null): PrepStep[] {
  const steps: PrepStep[] = [];
  for (const column of Object.keys(table ?? {})) {
    if (!has(frame, column)) continue;
    const step = make(column, (table as Record<string, S>)[column]);
    if (step) steps.push(step);
  }
  return steps;
}

const LOWERERS: Record<string, Lowerer> = {
  "z-score-standardization": ({ state, frame }) => ({
    steps: perColumn(state.params as Record<string, { mean: number; std: number }>, frame, (column, p) => ({ op: "affine", column, sub: p.mean, div: p.std, mul: 1, add: 0 })),
    frame,
  }),

  "min-max-scaling": ({ state, frame }) => ({
    steps: perColumn(state.bounds as Record<string, { min: number; max: number; targetMin: number; targetMax: number }>, frame, (column, b) => ({ op: "affine", column, sub: b.min, div: b.max - b.min, mul: b.targetMax - b.targetMin, add: b.targetMin })),
    frame,
  }),

  winsorize: ({ state, frame }) => ({ steps: perColumn(state.clips as Record<string, { lower: number; upper: number }>, frame, (column, b) => ({ op: "clip", column, lower: b.lower, upper: b.upper })), frame }),

  "outlier-treatment": ({ state, frame }) => {
    const bounds = state.bounds as Record<string, { lower: number; upper: number }>;
    if (state.action === "remove_rows") return { steps: [], frame };
    if (state.action === "cap_values") return { steps: perColumn(bounds, frame, (column, b) => ({ op: "clip", column, lower: b.lower, upper: b.upper })), frame };
    const steps = perColumn(bounds, frame, (column, b) => ({ op: "flag", column, out: `${column}_is_outlier`, lower: b.lower, upper: b.upper }));
    return { steps, frame: [...frame, ...steps.map((s) => ({ name: (s as { out: string }).out, type: "boolean" as ColumnType }))] };
  },

  "impute-statistic": ({ state, frame }) => ({ steps: perColumn(state.fillValues as Record<string, number | string>, frame, (column, value) => ({ op: "fill", column, value })), frame }),

  "impute-constant": ({ state, frame }) => {
    const only = Array.isArray(state.columns) && (state.columns as string[]).length > 0 ? new Set(state.columns as string[]) : null;
    const given = state.fillValue as string | number;
    const text = String(given).trim();
    const asNumber = text === "" ? null : Number(text);
    const steps: PrepStep[] = [];
    for (const column of frame) {
      if (only && !only.has(column.name)) continue;
      if (column.type === "int64" || column.type === "float64") {
        if (typeof given === "number") steps.push({ op: "fill", column: column.name, value: given });
        else if (asNumber !== null && Number.isFinite(asNumber)) steps.push({ op: "fill", column: column.name, value: asNumber });
      } else if (column.type === "boolean") {
        if (/^(true|false)$/i.test(text)) steps.push({ op: "fill", column: column.name, value: text.toLowerCase() === "true" });
      } else {
        steps.push({ op: "fill", column: column.name, value: given });
      }
    }
    return { steps, frame };
  },

  "one-hot-encode": ({ state, frame }) => {
    const categories = state.categories as Record<string, string[]>;
    const skip = state.dropFirst ? 1 : 0;
    const steps: PrepStep[] = [];
    let next = frame;
    for (const column of Object.keys(categories)) {
      if (!has(next, column)) continue;
      const names = categories[column].slice(skip).map((c) => `${column}_${c}`);
      steps.push({ op: "onehot", column, categories: categories[column], skip, unknown: state.handleUnknown === "error" ? "error" : "zeros", names });
      next = [...next.filter((c) => c.name !== column), ...names.map((name) => ({ name, type: "float64" as ColumnType }))];
    }
    return { steps, frame: next };
  },

  "ordinal-encode": ({ state, frame }) => {
    const mapping = state.mapping as Record<string, Record<string, number>>;
    let next = frame;
    const steps = perColumn(mapping, frame, (column, table) => ({ op: "ordinal", column, mapping: table, unknown: state.unknownValue as number }));
    for (const step of steps) next = withType(next, (step as { column: string }).column, "int64");
    return { steps, frame: next };
  },

  "frequency-encode": ({ state, frame }) => {
    let next = frame;
    const steps = perColumn(state.frequencies as Record<string, Record<string, number>>, frame, (column, table) => ({ op: "lookup", column, table, fallback: 0 }));
    for (const step of steps) next = withType(next, (step as { column: string }).column, "float64");
    return { steps, frame: next };
  },

  "rare-label-grouping": ({ state, frame }) => ({
    steps: perColumn(state.rareLabels as Record<string, string[]>, frame, (column, rare) => ({ op: "lookup", column, table: Object.fromEntries(rare.map((label) => [label, state.replacementLabel as string])), fallback: "keep" })),
    frame,
  }),

  "normalize-case": ({ params, frame }) => ({
    steps: targetsOf(params, frame, (t) => t === "string")
      .filter((name) => typeOf(frame, name) === "string")
      .map((column) => ({ op: "case", column, to: params.to as "lowercase" | "uppercase" | "titlecase" })),
    frame,
  }),

  "trim-whitespace": ({ params, frame }) => ({
    steps: targetsOf(params, frame, (t) => t === "string")
      .filter((name) => typeOf(frame, name) === "string")
      .map((column) => ({ op: "trim", column, mode: (params.mode ?? "both") as "both" | "left" | "right" })),
    frame,
  }),

  "extract-date-parts": ({ state, frame }) => {
    const components = state.components as DatePart[];
    const columns = state.columns as string[];
    const words = new Set<DatePart>(["month_name", "weekday_name"]);
    const steps: PrepStep[] = [];
    let next = frame;
    for (const column of columns) {
      if (!has(next, column)) continue;
      const names = components.map((c) => `${column}_${c}`);
      // Each step reads only its own column, so taking the source away as it is read is the same as taking every source away at the end.
      steps.push({ op: "dateParts", column, parts: components, names, keep: !state.removeOriginal });
      for (const [i, name] of names.entries()) next = has(next, name) ? withType(next, name, words.has(components[i]) ? "string" : "int64") : [...next, { name, type: words.has(components[i]) ? ("string" as ColumnType) : ("int64" as ColumnType) }];
    }
    if (state.removeOriginal) next = next.filter((c) => !columns.includes(c.name));
    return { steps, frame: next };
  },

  "tfidf-vectorize": ({ params, state, frame }) => {
    const column = params.column as string;
    if (!has(frame, column)) return { steps: [], frame };
    const vocab = state.vocab as Record<string, number>;
    const idf = state.idf as number[];
    if (idf.length === 0) return { steps: [], frame };
    // A column is named for its term; one that would make the same name as another, or one the table has already, gets its position added (as the step does).
    const termAt: string[] = [];
    for (const [term, at] of Object.entries(vocab)) termAt[at] = term;
    const taken = new Set(frame.filter((c) => c.name !== column).map((c) => c.name));
    const prefix = (state.outputPrefix as string) ?? "tfidf";
    const names = termAt.map((term, i) => {
      const base = `${prefix}_${term.replace(/[^\p{L}\p{N}]+/gu, "_") || i}`;
      const name = taken.has(base) ? `${base}_${i}` : base;
      taken.add(name);
      return name;
    });
    return {
      steps: [{ op: "tfidf", column, vocab, idf, sublinear: state.sublinearTf as boolean, sublinearForm: state.sublinearForm === "sklearn" ? "sklearn" : "log1p", l2: state.norm === "l2", names }],
      frame: [...frame.filter((c) => c.name !== column), ...names.map((name) => ({ name, type: "float64" as ColumnType }))],
    };
  },

  "rename-column": ({ params, frame }) => {
    const renames = (params.renames as { oldName: string; newName: string }[]) ?? [];
    const steps: PrepStep[] = [];
    let next = frame;
    for (const { oldName, newName } of renames) {
      if (!oldName || !newName || !has(next, oldName)) continue;
      steps.push({ op: "rename", from: oldName, to: newName });
      next = next.map((c) => (c.name === oldName ? { ...c, name: newName } : c));
    }
    return { steps, frame: next };
  },

  // The columns a step keeps, removes or orders are decided here by name: the program ends by picking the model's columns, so nothing is done to the values.
  "column-select": ({ params, frame }) => {
    const chosen = new Set(resolveColumnChoice({ columns: frame }, params as never));
    return { steps: [], frame: frame.filter((c) => (params.action === "keep" ? chosen.has(c.name) : !chosen.has(c.name))) };
  },
  "reorder-columns": ({ frame }) => ({ steps: [], frame }),
  "drop-constant-columns": ({ state, frame }) => {
    const keep = new Set(state.columnsToKeep as string[]);
    return { steps: [], frame: frame.filter((c) => keep.has(c.name)) };
  },
};

/** What the program knows how to run: the steps a person can have in a preprocessing pipeline that deployment carries. */
export const LOWERED_TRANSFORMS: string[] = [...Object.keys(LOWERERS), ...ROW_STEPS];

/** What a step is called, for a message: its own label, or its id made readable. */
const stepName = (step: PipelineStep) => step.label?.trim() || step.transformId.replace(/-/g, " ");

/** The columns a step reads and the ones it leaves behind, for finding which raw columns the model needs. */
function touches(step: PrepStep): { reads: string[]; writes: string[] } {
  switch (step.op) {
    case "onehot":
    case "tfidf":
      return { reads: [step.column], writes: step.names };
    case "dateParts":
      return { reads: [step.column], writes: step.names };
    case "flag":
      return { reads: [step.column], writes: [step.out] };
    case "rename":
      return { reads: [step.from], writes: [step.to] };
    default:
      return { reads: [step.column], writes: [step.column] };
  }
}

/** Composes a column's scaling steps into one line, x → p·x + q, and gives it back inverted. Null when anything but scaling touched the column, or a step cannot be undone. */
function inverseOf(steps: PrepStep[]): { mul: number; add: number } | null {
  let p = 1;
  let q = 0;
  for (const step of steps) {
    if (step.op !== "affine" || step.div === 0) return null;
    const a = step.mul / step.div;
    const b = step.add - step.sub * a;
    p = a * p;
    q = a * q + b;
  }
  return p === 0 || !Number.isFinite(p) ? null : { mul: 1 / p, add: -q / p };
}

/** Writes a fitted pipeline as a program that makes `features` (the columns the model reads, in its order) from the raw columns. */
export function lowerPrep(source: PrepSource, features: string[]): Lowered {
  const blockers: Blocker[] = [];
  const steps: { step: PrepStep; id: string }[] = [];
  const skipped: string[] = [];
  let frame: Frame = source.inputColumns.map((c) => ({ name: c.name, type: c.type }));

  for (const step of source.pipeline.steps) {
    if (!step.enabled) continue;
    const name = stepName(step);
    if (ROW_STEPS.has(step.transformId)) {
      skipped.push(name);
      continue;
    }
    const fitted: FittedStepState | undefined = source.pipeline.fittedStates[step.id];
    const lower = LOWERERS[step.transformId];
    if (!lower) {
      // Training-only steps (splitting, oversampling) do nothing at serve time: the pipeline itself skips them.
      if (TRAINING_ONLY.has(step.transformId)) {
        skipped.push(name);
        continue;
      }
      blockers.push({ stepId: step.id, step: name, reason: `${name} is not a step the page can run yet.` });
      continue;
    }
    if (!fitted) {
      // The pipeline skips a step with no fitted state when it is applied to new rows, and so does the program.
      skipped.push(name);
      continue;
    }
    const effect = lower({ params: step.params, state: fitted.state, frame });
    if ("blocker" in effect) {
      blockers.push({ stepId: step.id, step: name, reason: effect.blocker });
      continue;
    }
    for (const s of effect.steps) steps.push({ step: s, id: step.id });
    frame = effect.frame;
  }

  // What the model reads must be there, and be a number.
  for (const feature of features) {
    const type = typeOf(frame, feature);
    if (type === undefined) blockers.push({ stepId: "", step: feature, reason: `The model reads "${feature}", which the preprocessing does not make.` });
    else if (!isNumeric(type) && type !== "boolean") blockers.push({ stepId: "", step: feature, reason: `The model reads "${feature}", which is still ${type === "string" || type === "text" ? "text" : type} after the preprocessing.` });
  }
  if (blockers.length > 0) return { ok: false, blockers };

  // Which steps matter to the model: walk back from its columns to the raw ones.
  const needed = new Set(features);
  const kept: { step: PrepStep; id: string }[] = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const { reads, writes } = touches(steps[i].step);
    if (!writes.some((w) => needed.has(w))) continue;
    kept.unshift(steps[i]);
    for (const r of reads) needed.add(r);
  }
  const program: PrepProgram = { version: 1, steps: kept.map((k) => k.step), output: features };

  // The raw columns the program reads, with what is known about each.
  const inputs: PrepInput[] = [];
  for (const column of source.inputColumns) {
    if (!needed.has(column.name) || source.targetColumns.includes(column.name)) continue;
    const touching = program.steps.filter((s) => touches(s).reads.includes(column.name));
    const first = touching[0];
    const options = first?.op === "onehot" ? first.categories : first?.op === "ordinal" ? Object.entries(first.mapping).sort((a, b) => a[1] - b[1]).map(([k]) => k) : first?.op === "lookup" && first.fallback !== "keep" ? Object.keys(first.table) : undefined;
    inputs.push({ name: column.name, type: column.type, ...(options ? { options } : {}), optional: first?.op === "fill" });
  }

  // A scaled target is given back in the units it came from.
  const inverse: Record<string, { mul: number; add: number }> = {};
  const changedTargets: string[] = [];
  for (const target of source.targetColumns) {
    const own = steps.map((s) => s.step).filter((s) => touches(s).writes.includes(target) || touches(s).reads.includes(target));
    if (own.length === 0) continue;
    const back = inverseOf(own);
    if (back) inverse[target] = back;
    else changedTargets.push(target);
  }
  return { ok: true, program, inputs, targets: source.targetColumns, inverse, changedTargets, skipped };
}
