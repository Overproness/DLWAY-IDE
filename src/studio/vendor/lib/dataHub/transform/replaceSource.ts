// Pointing a recipe at another source and keeping the steps. A recipe names columns of the table it was made on; on another table the same steps work when it has those columns. This reads the recipe by what each tool's settings
// are (a column list, a join key, a sort key, a condition, a formula's [columns]) to find which columns of the source its steps need, says which the new source lacks (and which tool settings want a number or a date where the column
// is text), suggests the column that was probably meant ("Order ID" for order_id), and rewrites the steps to the columns chosen.
import { getTransform } from "../../ml/preprocessing/registry";
import type { ColumnType, DataFrame, PipelineStep, PreprocessingPipeline } from "../../ml/preprocessing/types";

export interface ColumnNeed {
  column: string;
  /** The first step that reads it. */
  stepId: string;
  stepIndex: number;
  /** The kinds of column the step accepts there, when it says (a number for a sum). */
  accepts?: ColumnType[];
}

export interface SourceMismatch {
  /** Columns the steps read that the new source does not have. */
  missing: (ColumnNeed & { suggestions: string[] })[];
  /** Columns the new source has with a kind the step does not accept there. */
  wrongKind: (ColumnNeed & { found: ColumnType })[];
  /** Columns of the source the recipe never reads (new to it). */
  unused: string[];
  /** The columns the steps need, in all. */
  needed: ColumnNeed[];
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const numeric = new Set<ColumnType>(["float64", "int64"]);

/** The [column] names a formula uses. */
export function formulaColumns(formula: string): string[] {
  return [...formula.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
}

interface Reads {
  column: string;
  accepts?: ColumnType[];
}

/** The columns one step reads and the ones it makes, from its tool's settings schema. */
function readsAndMakes(step: PipelineStep): { reads: Reads[]; makes: string[] } {
  const tool = getTransform(step.transformId);
  const params = (step.params ?? {}) as Record<string, unknown>;
  const reads: Reads[] = [];
  const makes: string[] = [];
  const schema = tool?.paramsSchema?.properties ?? {};
  for (const [key, field] of Object.entries(schema)) {
    const value = params[key];
    if (value === undefined || value === null || value === "") continue;
    switch (field.type) {
      case "columns":
      case "orderedColumns":
        if (field.allowNewColumn && field.columnRole === "output") makes.push(...(Array.isArray(value) ? value.map(text) : [text(value)]).filter(Boolean));
        else for (const c of Array.isArray(value) ? value : [value]) if (text(c)) reads.push({ column: text(c), accepts: field.acceptedColumnTypes });
        break;
      case "multiselect":
        if (!field.typedNames && !field.enum) for (const c of Array.isArray(value) ? value : [value]) if (text(c)) reads.push({ column: text(c), accepts: field.acceptedColumnTypes });
        break;
      case "string":
        if (field.allowNewColumn && text(value)) makes.push(text(value));
        break;
      case "formula":
        for (const c of formulaColumns(text(value))) reads.push({ column: c });
        break;
      case "conditions":
        for (const c of Array.isArray(value) ? value : []) if (isRecord(c) && text(c.column)) reads.push({ column: text(c.column) });
        break;
      case "sortKeys":
        for (const c of Array.isArray(value) ? value : []) if (isRecord(c) && text(c.column)) reads.push({ column: text(c.column) });
        break;
      case "keyPairs":
        for (const c of Array.isArray(value) ? value : []) if (isRecord(c) && text(c.left)) reads.push({ column: text(c.left) });
        break;
      case "aggregations":
        for (const c of Array.isArray(value) ? value : []) {
          if (!isRecord(c)) continue;
          if (text(c.column)) reads.push({ column: text(c.column) });
          if (text(c.outputName)) makes.push(text(c.outputName));
        }
        break;
      case "renames":
        for (const c of Array.isArray(value) ? value : []) {
          if (!isRecord(c)) continue;
          if (text(c.oldName)) reads.push({ column: text(c.oldName) });
          if (text(c.newName)) makes.push(text(c.newName));
        }
        break;
      case "columnPairs":
        if (isRecord(value)) for (const c of Object.keys(value)) reads.push({ column: c });
        break;
      default:
        break;
    }
  }
  return { reads, makes };
}

const normal = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "");
const tokens = (name: string): string[] => name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function similarity(a: string, b: string): number {
  if (normal(a) === normal(b)) return 1;
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  const shared = [...ta].filter((t) => tb.has(t)).length;
  const jaccard = ta.size + tb.size - shared === 0 ? 0 : shared / (ta.size + tb.size - shared);
  // one name inside the other ("price" in "unit_price")
  const contained = normal(a).length >= 3 && normal(b).length >= 3 && (normal(a).includes(normal(b)) || normal(b).includes(normal(a))) ? 0.6 : 0;
  return Math.max(jaccard, contained);
}

/** Which columns the steps of a recipe need from its source, in the order they are first read; columns an earlier step made are not the source's. */
export function columnsNeeded(steps: readonly PipelineStep[]): ColumnNeed[] {
  const made = new Set<string>();
  const out = new Map<string, ColumnNeed>();
  steps.forEach((step, stepIndex) => {
    if (!step.enabled) return;
    const { reads, makes } = readsAndMakes(step);
    for (const r of reads) if (!made.has(r.column) && !out.has(r.column)) out.set(r.column, { column: r.column, stepId: step.id, stepIndex, ...(r.accepts ? { accepts: r.accepts } : {}) });
    for (const m of makes) made.add(m);
  });
  return [...out.values()];
}

const kindOk = (accepts: ColumnType[] | undefined, found: ColumnType): boolean => !accepts || accepts.length === 0 || accepts.includes(found) || (found === "int64" && accepts.includes("float64")) || (found === "float64" && accepts.includes("int64") && numeric.has(found));

/** How well a recipe fits a table: the columns it needs that the table lacks (with the likeliest matches), the ones it has in a kind the step cannot use, and the table's columns the recipe never reads. */
export function checkSource(steps: readonly PipelineStep[], source: Pick<DataFrame, "columns">): SourceMismatch {
  const needed = columnsNeeded(steps);
  const have = new Map(source.columns.map((c) => [c.name, c.type]));
  const names = [...have.keys()];
  const missing: SourceMismatch["missing"] = [];
  const wrongKind: SourceMismatch["wrongKind"] = [];
  for (const need of needed) {
    const type = have.get(need.column);
    if (type === undefined) {
      const suggestions = names
        .filter((n) => !needed.some((o) => o.column === n))
        .map((n) => ({ n, score: similarity(need.column, n) }))
        .filter((s) => s.score >= 0.5)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((s) => s.n);
      missing.push({ ...need, suggestions });
    } else if (!kindOk(need.accepts, type)) wrongKind.push({ ...need, found: type });
  }
  const read = new Set(needed.map((n) => n.column));
  return { missing, wrongKind, unused: names.filter((n) => !read.has(n)), needed };
}

/** Rewrites the column names in a value the way the mapping says: exact names, [bracketed] names in a formula, "quoted" names in SQL text. */
function rename(value: unknown, mapping: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") {
    const direct = mapping.get(value);
    if (direct !== undefined) return direct;
    return value.replace(/\[([^\]]+)\]/g, (m, name: string) => (mapping.has(name) ? `[${mapping.get(name)}]` : m)).replace(/"([^"]+)"/g, (m, name: string) => (mapping.has(name) ? `"${mapping.get(name)}"` : m));
  }
  if (Array.isArray(value)) return value.map((v) => rename(v, mapping));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rename(v, mapping)]));
  return value;
}

/** The steps pointed at other columns: every reference to a column in the mapping is replaced by the chosen one. */
export function applyColumnMapping(steps: readonly PipelineStep[], mapping: Record<string, string>): PipelineStep[] {
  const map = new Map(Object.entries(mapping).filter(([from, to]) => from !== to && to !== ""));
  if (map.size === 0) return steps.map((s) => ({ ...s }));
  return steps.map((step) => {
    const made = new Set<string>();
    void made;
    const { reads } = readsAndMakes(step);
    const touched = reads.some((r) => map.has(r.column));
    return touched ? { ...step, params: rename(step.params, map) as Record<string, unknown> } : { ...step };
  });
}

export interface Repointed {
  pipeline: PreprocessingPipeline;
  report: SourceMismatch;
  /** The recipe runs on the new source as it is (nothing missing, no wrong kind). */
  fits: boolean;
}

/** A recipe pointed at another table: the mapping (old column → new column) applied, and how well the result fits. */
export function repointRecipe(pipeline: PreprocessingPipeline, source: Pick<DataFrame, "columns">, mapping: Record<string, string> = {}): Repointed {
  const steps = applyColumnMapping(pipeline.steps, mapping);
  const report = checkSource(steps, source);
  return { pipeline: { ...pipeline, steps, parameters: pipeline.parameters ? pipeline.parameters.map((p) => ({ ...p })) : undefined, fittedStates: {} }, report, fits: report.missing.length === 0 && report.wrongKind.length === 0 };
}

/** The mapping that takes each missing column to its best suggestion, for the ones that have one. */
export function suggestedMapping(report: SourceMismatch): Record<string, string> {
  const taken = new Set<string>();
  const out: Record<string, string> = {};
  for (const m of report.missing) {
    const pick = m.suggestions.find((s) => !taken.has(s));
    if (pick) {
      out[m.column] = pick;
      taken.add(pick);
    }
  }
  return out;
}

/** One sentence per problem, for a run that cannot go on. */
export function mismatchSentences(report: SourceMismatch, sourceName: string): string[] {
  return [
    ...report.missing.map((m) => `${sourceName} has no column “${m.column}”, which step ${m.stepIndex + 1} reads${m.suggestions.length > 0 ? ` (did you mean ${m.suggestions.map((s) => `“${s}”`).join(" or ")}?)` : ""}.`),
    ...report.wrongKind.map((m) => `Column “${m.column}” of ${sourceName} is ${m.found === "string" || m.found === "text" ? "text" : m.found}, but step ${m.stepIndex + 1} needs ${(m.accepts ?? []).map((a) => (numeric.has(a) ? "a number" : a === "datetime" ? "a date" : a)).filter((v, i, all) => all.indexOf(v) === i).join(" or ")}.`),
  ];
}
