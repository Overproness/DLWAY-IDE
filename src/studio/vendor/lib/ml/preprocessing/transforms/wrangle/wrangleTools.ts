// The everyday wrangling tools people look for in Power Query and Excel: keep or remove rows by position, keep duplicates, reverse, count, find and replace,
// round, arithmetic on a column, transpose, headers as first row, a conditional column, an index column, a copy of a column, the time between two dates,
// a rank, a running total and a share of the total. Each is stateless (nothing is fitted) and works on whatever the table holds at that step.
//
// Empty cells follow the rules of the formula language (decision D4): arithmetic on an empty cell or on text that is not a number gives an empty cell,
// never 0, and a division by 0 gives an empty cell.

import type { CellValue, Column, ColumnType, DataFrame, FilterCondition, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { dfFilterRows } from "../../types";
import { matchesCondition } from "../row/filterRows";
import { DATE_FUNCTIONS } from "../../../../formula/textDate";
import { isBlank, toNumber } from "../../../../formula/values";
import { roundDigits } from "../../../../formula/rounding";
import { wildcardRegex } from "../../wildcard";

type Params = Record<string, unknown>;
type State = Record<string, never>;

/** A transform with nothing to fit: only `transform` is written. */
function stateless(def: {
  id: string;
  name: string;
  category: Transform["category"];
  description: string;
  paramsSchema: Transform["paramsSchema"];
  validateParams?: (params: never) => string | null;
  transform: (df: DataFrame, params: Params) => TransformResult;
}): Transform<Params, State> {
  const t: Transform<Params, State> = {
    id: def.id,
    name: def.name,
    category: def.category,
    priority: 6,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: def.paramsSchema,
    ...(def.validateParams ? { validateParams: def.validateParams as unknown as (params: Params) => string | null } : {}),
    fit: () => ({}) as State,
    transform: (df, params) => def.transform(df, params),
    fitTransform(df, params) {
      return { result: this.transform(df, params, {} as State), state: {} as State };
    },
  };
  registerTransform(t);
  return t;
}

/** The same helper for tools written in other files (the name `stateless` is already taken by the analysis tools). */
export const statelessTool = stateless;

// ---- helpers -----------------------------------------------------------------------------------------------------------------------------

const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v !== "") : []);
const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : value === undefined || value === null ? fallback : String(value));
const numberOf = (value: unknown, fallback: number): number => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
};
const col = (df: DataFrame, name: string): Column | undefined => df.columns.find((c) => c.name === name);

/** The type a column of these values has. */
function typeOf(values: readonly CellValue[]): ColumnType {
  const present = values.filter((v) => v !== null && v !== undefined);
  if (present.length === 0) return "unknown";
  if (present.every((v) => typeof v === "number")) return present.every((v) => Number.isInteger(v)) ? "int64" : "float64";
  if (present.every((v) => typeof v === "boolean")) return "boolean";
  return "string";
}

/** A name not used by any column yet: `base`, then `base 2`, `base 3`. */
function freeName(df: DataFrame, base: string): string {
  const used = new Set(df.columns.map((c) => c.name));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** A group key for each row from some columns (all rows share one key when there are none). */
function groupKeys(df: DataFrame, columns: string[]): string[] {
  const cols = columns.map((n) => col(df, n)).filter((c): c is Column => !!c);
  return Array.from({ length: df.rowCount }, (_, i) => (cols.length === 0 ? "" : JSON.stringify(cols.map((c) => c.values[i] ?? null))));
}

const withColumn = (df: DataFrame, column: Column, position: "end" | "start" = "end"): DataFrame => {
  const others = df.columns.filter((c) => c.name !== column.name);
  return { ...df, columns: position === "start" ? [column, ...others] : [...others, column] };
};

// ---- rows --------------------------------------------------------------------------------------------------------------------------------

/** Which rows a position rule names. Rows are numbered from 0, as the numbers beside the table are, so `start` 0 is the first row. */
export function rowsByPosition(rowCount: number, part: string, count: number, start: number, skip: number): boolean[] {
  const mask = new Array<boolean>(rowCount).fill(false);
  const n = Math.max(0, Math.trunc(count));
  if (part === "top") for (let i = 0; i < Math.min(n, rowCount); i++) mask[i] = true;
  else if (part === "bottom") for (let i = Math.max(0, rowCount - n); i < rowCount; i++) mask[i] = true;
  else if (part === "range") for (let i = Math.max(0, Math.trunc(start)); i < Math.min(rowCount, Math.max(0, Math.trunc(start)) + n); i++) mask[i] = true;
  else {
    // Alternate: from the start row, `count` rows in, `skip` rows out, again and again.
    const period = n + Math.max(0, Math.trunc(skip));
    if (n > 0 && period > 0) for (let i = Math.max(0, Math.trunc(start)); i < rowCount; i++) if ((i - Math.max(0, Math.trunc(start))) % period < n) mask[i] = true;
  }
  return mask;
}

export const keepRows = stateless({
  id: "keep-rows",
  name: "Keep or remove rows by position",
  category: "row",
  description: "Keep or remove the first rows, the last rows, a range of rows, or every other group of rows.",
  paramsSchema: {
    properties: {
      action: { type: "select", label: "What to do", enum: ["keep", "remove"], options: [{ value: "keep", label: "Keep these rows" }, { value: "remove", label: "Remove these rows" }], default: "keep" },
      part: {
        type: "select",
        label: "Which rows",
        enum: ["top", "bottom", "range", "alternate"],
        options: [
          { value: "top", label: "The first rows", hint: "The top of the table" },
          { value: "bottom", label: "The last rows", hint: "The bottom of the table" },
          { value: "range", label: "A range of rows", hint: "From one row for a number of rows" },
          { value: "alternate", label: "Every other group of rows", hint: "A group of rows, then a gap, again and again" },
        ],
        default: "top",
      },
      count: { type: "number", label: "How many rows", minimum: 0, default: 10, description: "For a range, how many rows from the first one. For alternating rows, how many in each group." },
      start: { type: "number", label: "First row", minimum: 0, default: 0, visibleWhen: { field: "part", in: ["range", "alternate"] }, description: "The row number beside the table: the first row is row 0." },
      skip: { type: "number", label: "Rows to skip between groups", minimum: 0, default: 1, visibleWhen: { field: "part", in: ["alternate"] } },
    },
    required: ["part"],
  },
  validateParams: (p: { count?: unknown; part?: unknown }) => (numberOf(p.count, -1) < 0 ? "Enter how many rows." : null),
  transform: (df, p) => {
    const mask = rowsByPosition(df.rowCount, text(p.part, "top"), numberOf(p.count, 10), numberOf(p.start, 0), numberOf(p.skip, 1));
    const keep = text(p.action, "keep") === "keep";
    const out = dfFilterRows(df, mask.map((m) => (keep ? m : !m)));
    return { df: out, diagnostics: [`Kept ${out.rowCount} of ${df.rowCount} rows`] };
  },
});

export const keepDuplicates = stateless({
  id: "keep-duplicates",
  name: "Keep duplicates only",
  category: "row",
  description: "Keep only the rows that appear more than once, judged by the columns you choose (all columns by default). The opposite of Remove duplicates.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Compare these columns", default: [], columnRole: "input", description: "Leave empty to compare whole rows." },
      keep: {
        type: "select",
        label: "Keep",
        enum: ["all", "extra"],
        options: [
          { value: "all", label: "Every copy", hint: "All rows that have a twin" },
          { value: "extra", label: "Only the extra copies", hint: "What Remove duplicates would have taken away" },
        ],
        default: "all",
      },
    },
    required: [],
  },
  transform: (df, p) => {
    const chosen = names(p.columns);
    const keys = groupKeys(df, chosen.length > 0 ? chosen : df.columns.map((c) => c.name));
    const counts = new Map<string, number>();
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
    const seen = new Set<string>();
    const extra = text(p.keep, "all") === "extra";
    const mask = keys.map((k) => {
      if ((counts.get(k) ?? 0) < 2) return false;
      if (!extra) return true;
      if (seen.has(k)) return true;
      seen.add(k);
      return false;
    });
    const out = dfFilterRows(df, mask);
    return { df: out, diagnostics: [`Kept ${out.rowCount} rows that appear more than once`] };
  },
});

export const reverseRows = stateless({
  id: "reverse-rows",
  name: "Reverse rows",
  category: "row",
  description: "Put the rows in the opposite order: the last row first.",
  paramsSchema: { properties: {}, required: [] },
  transform: (df) => ({ df: { ...df, columns: df.columns.map((c) => ({ ...c, values: [...c.values].reverse() })) }, diagnostics: [`Reversed ${df.rowCount} rows`] }),
});

export const countRows = stateless({
  id: "count-rows",
  name: "Count rows",
  category: "aggregate",
  description: "Replace the table with one row that says how many rows it had.",
  paramsSchema: { properties: { outputName: { type: "string", label: "Name of the count", default: "Rows", allowNewColumn: true } }, required: [] },
  transform: (df, p) => ({ df: { rowCount: 1, columns: [{ name: text(p.outputName, "Rows") || "Rows", type: "int64", values: [df.rowCount] }] }, diagnostics: [`Counted ${df.rowCount} rows`] }),
});

// ---- values ------------------------------------------------------------------------------------------------------------------------------

export const findReplace = stateless({
  id: "find-replace",
  name: "Find and replace",
  category: "cleaning",
  description: "Replace text inside the values of the columns you choose. For a whole value to be swapped for another, use Replace values.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns", default: [], columnRole: "input", description: "Leave empty to search every text column." },
      find: { type: "string", label: "Find", required: true },
      replaceWith: { type: "string", label: "Replace with", default: "", description: "Leave empty to delete what was found." },
      matchCase: { type: "boolean", label: "Match capitals", default: false },
      wholeCell: { type: "boolean", label: "Only when the whole value matches", default: false },
      wildcards: { type: "boolean", label: "* and ? are wildcards (~ takes the next character as it is)", default: false, description: "J*n finds Jon and Joan; ? is any one character; ~* finds a star." },
      everyColumn: { type: "boolean", label: "Search numbers and dates too (when no column is chosen)", default: false },
    },
    required: ["find"],
  },
  validateParams: (p: { find?: unknown }) => (text(p.find) === "" ? "Type what to find." : null),
  transform: (df, p) => {
    const find = text(p.find);
    const replacement = text(p.replaceWith);
    const matchCase = !!p.matchCase;
    const whole = !!p.wholeCell;
    const chosen = names(p.columns);
    const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = p.wildcards ? wildcardRegex(find, { whole, matchCase, global: true }) : new RegExp(whole ? `^${escaped}$` : escaped, matchCase ? "g" : "gi");
    let changed = 0;
    const columns = df.columns.map((c) => {
      const targeted = chosen.length > 0 ? chosen.includes(c.name) : p.everyColumn ? true : c.type === "string";
      if (!targeted) return c;
      const replaced = c.values.map((v) => {
        if (v === null || v === undefined) return null;
        const original = String(v);
        const next = original.replace(pattern, () => replacement);
        if (next !== original) changed++;
        return next;
      });
      if (c.type === "string") return { ...c, values: replaced.map((r, i) => (r === String(c.values[i] ?? "") ? c.values[i] : r)) };
      // A number column that was searched: the result is numbers again when every result reads as one, and text otherwise.
      const numeric = replaced.every((r) => r === null || (r.trim() !== "" && Number.isFinite(Number(r))));
      const values: CellValue[] = replaced.map((r) => (r === null ? null : numeric ? Number(r) : r));
      return { ...c, type: typeOf(values), values };
    });
    return { df: { ...df, columns }, diagnostics: [`Replaced text in ${changed} cell${changed === 1 ? "" : "s"}`] };
  },
});

/** `x` to some decimal places: to the nearest (half away from zero), up or down along the number line, or toward zero. Exact on the digits of the number, so 1.005 gives 1.01. */
export function roundTo(x: number, decimals: number, mode: string): number {
  return roundDigits(x, decimals, mode === "up" ? "up" : mode === "down" ? "down" : mode === "toward-zero" ? "toward" : "nearest");
}

export const roundNumbers = stateless({
  id: "round-numbers",
  name: "Round numbers",
  category: "cleaning",
  description: "Round the numbers of the columns you choose to a number of decimal places.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"], description: "Leave empty to round every number column." },
      decimals: { type: "number", label: "Decimal places", minimum: 0, maximum: 10, default: 0 },
      mode: {
        type: "select",
        label: "Round",
        enum: ["nearest", "up", "down"],
        options: [
          { value: "nearest", label: "To the nearest", hint: "2.5 becomes 3, and -2.5 becomes -3" },
          { value: "up", label: "Up", hint: "Toward the larger number: 2.1 becomes 3" },
          { value: "down", label: "Down", hint: "Toward the smaller number: 2.9 becomes 2" },
        ],
        default: "nearest",
      },
    },
    required: [],
  },
  transform: (df, p) => {
    const chosen = names(p.columns);
    const decimals = Math.max(0, Math.min(10, Math.trunc(numberOf(p.decimals, 0))));
    const mode = text(p.mode, "nearest");
    const columns = df.columns.map((c) => {
      const targeted = chosen.length > 0 ? chosen.includes(c.name) : c.type === "float64" || c.type === "int64";
      if (!targeted) return c;
      const values = c.values.map((v) => {
        const n = toNumber(v);
        return n === null ? null : roundTo(n, decimals, mode);
      });
      return { ...c, type: (decimals === 0 ? "int64" : "float64") as ColumnType, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Rounded to ${decimals} decimal place${decimals === 1 ? "" : "s"}`] };
  },
});

const MATH: Record<string, { label: string; needsValue: boolean; apply: (x: number, v: number) => number | null }> = {
  add: { label: "+", needsValue: true, apply: (x, v) => x + v },
  subtract: { label: "−", needsValue: true, apply: (x, v) => x - v },
  multiply: { label: "×", needsValue: true, apply: (x, v) => x * v },
  divide: { label: "÷", needsValue: true, apply: (x, v) => (v === 0 ? null : x / v) },
  power: { label: "^", needsValue: true, apply: (x, v) => (Number.isFinite(x ** v) ? x ** v : null) },
  modulo: { label: "mod", needsValue: true, apply: (x, v) => (v === 0 ? null : ((x % v) + v) % v) },
  "percent-of": { label: "% of", needsValue: true, apply: (x, v) => (v === 0 ? null : (x / v) * 100) },
  abs: { label: "absolute", needsValue: false, apply: (x) => Math.abs(x) },
  negate: { label: "negated", needsValue: false, apply: (x) => -x },
  sqrt: { label: "square root", needsValue: false, apply: (x) => (x < 0 ? null : Math.sqrt(x)) },
};

export const columnMath = stateless({
  id: "column-math",
  name: "Arithmetic on a column",
  category: "derive",
  description: "Add, subtract, multiply or divide every number of a column by a value, or take its absolute value, its square root or its percentage of a value.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"], required: true },
      operation: {
        type: "select",
        label: "Do this to each number",
        enum: Object.keys(MATH),
        options: [
          { value: "add", label: "Add", hint: "x + value" },
          { value: "subtract", label: "Subtract", hint: "x − value" },
          { value: "multiply", label: "Multiply by", hint: "x × value" },
          { value: "divide", label: "Divide by", hint: "x ÷ value; empty when the value is 0" },
          { value: "power", label: "Raise to the power of", hint: "x ^ value" },
          { value: "modulo", label: "Remainder after dividing by", hint: "x mod value" },
          { value: "percent-of", label: "Percentage of", hint: "x as a percentage of value" },
          { value: "abs", label: "Absolute value", hint: "-5 becomes 5" },
          { value: "negate", label: "Change the sign", hint: "5 becomes -5" },
          { value: "sqrt", label: "Square root", hint: "Empty for a negative number" },
        ],
        default: "multiply",
      },
      value: { type: "number", label: "Value", default: 1, visibleWhen: { field: "operation", in: ["add", "subtract", "multiply", "divide", "power", "modulo", "percent-of"] } },
      outputMode: {
        type: "select",
        label: "Put the result",
        enum: ["replace", "new"],
        options: [{ value: "replace", label: "In the same column" }, { value: "new", label: "In a new column", hint: "The original stays" }],
        default: "replace",
      },
    },
    required: ["columns", "operation"],
  },
  validateParams: (p: { columns?: unknown }) => (names(p.columns).length === 0 ? "Pick a column." : null),
  transform: (df, p) => {
    const op = MATH[text(p.operation, "multiply")] ?? MATH.multiply;
    const value = numberOf(p.value, 1);
    const makeNew = text(p.outputMode, "replace") === "new";
    let empty = 0;
    let next = df;
    for (const name of names(p.columns)) {
      const source = col(next, name);
      if (!source) continue;
      const values = source.values.map((v) => {
        const n = toNumber(v);
        const result = n === null ? null : op.apply(n, value);
        if (result === null && !isBlank(v)) empty++;
        return result;
      });
      const label = op.needsValue ? `${op.label} ${value}` : op.label;
      const out: Column = { name: makeNew ? freeName(next, `${name} (${label})`) : name, type: typeOf(values), values };
      next = makeNew ? withColumn(next, out) : { ...next, columns: next.columns.map((c) => (c.name === name ? out : c)) };
    }
    return { df: next, diagnostics: [`Calculated ${op.label}${empty > 0 ? `; ${empty} value${empty === 1 ? "" : "s"} could not be calculated and are empty` : ""}`] };
  },
});

// ---- shape -------------------------------------------------------------------------------------------------------------------------------

export const transpose = stateless({
  id: "transpose",
  name: "Transpose",
  category: "structural",
  description: "Turn rows into columns and columns into rows. The first column of the result lists the old column names.",
  paramsSchema: {
    properties: {
      firstColumnAsHeaders: { type: "boolean", label: "Use the first column as the new headers", default: false, description: "Its values name the new columns, and it is not repeated as a row." },
    },
    required: [],
  },
  transform: (df, p) => {
    const asHeaders = !!p.firstColumnAsHeaders && df.columns.length > 0;
    const source = asHeaders ? df.columns.slice(1) : df.columns;
    const headers = asHeaders
      ? Array.from({ length: df.rowCount }, (_, i) => text(df.columns[0].values[i], `Column${i + 1}`) || `Column${i + 1}`)
      : Array.from({ length: df.rowCount }, (_, i) => `Column${i + 1}`);
    // Names that repeat are numbered, so no column is lost.
    const seen = new Map<string, number>();
    const unique = headers.map((h) => {
      const n = (seen.get(h) ?? 0) + 1;
      seen.set(h, n);
      return n === 1 ? h : `${h} ${n}`;
    });
    const columns: Column[] = [
      { name: "Field", type: "string", values: source.map((c) => c.name) },
      ...unique.map((name, i) => {
        const values: CellValue[] = source.map((c) => c.values[i] ?? null);
        return { name, type: typeOf(values), values };
      }),
    ];
    return { df: { rowCount: source.length, columns }, diagnostics: [`Turned ${df.rowCount} rows and ${df.columns.length} columns around`] };
  },
});

export const demoteHeader = stateless({
  id: "demote-header",
  name: "Headers as first row",
  category: "structural",
  description: "Put the column names in as the first row of data, and name the columns Column1, Column2, and so on. The opposite of First row as header.",
  paramsSchema: { properties: {}, required: [] },
  transform: (df) => {
    const columns: Column[] = df.columns.map((c, i) => ({ name: `Column${i + 1}`, type: "string" as const, values: [c.name, ...c.values.map((v) => (v === null || v === undefined ? null : String(v)))] }));
    return { df: { ...df, columns, rowCount: df.rowCount + 1 }, diagnostics: ["Moved the headers into the first row"] };
  },
});

// ---- new columns -------------------------------------------------------------------------------------------------------------------------

export const conditionalColumn = stateless({
  id: "conditional-column",
  name: "Conditional column",
  category: "derive",
  description: "A new column with one value where a condition is true and another where it is not. Add another conditional column step with the same name to add more conditions: it only changes the rows that meet its own.",
  paramsSchema: {
    properties: {
      outputName: { type: "string", label: "New column name", required: true, allowNewColumn: true },
      column: { type: "columns", label: "If this column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      operator: {
        type: "select",
        label: "is",
        enum: ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "starts_with", "ends_with", "is_null", "is_not_null"],
        options: [
          { value: "eq", label: "equal to" },
          { value: "neq", label: "not equal to" },
          { value: "gt", label: "greater than" },
          { value: "gte", label: "greater than or equal to" },
          { value: "lt", label: "less than" },
          { value: "lte", label: "less than or equal to" },
          { value: "contains", label: "containing" },
          { value: "starts_with", label: "starting with" },
          { value: "ends_with", label: "ending with" },
          { value: "is_null", label: "empty" },
          { value: "is_not_null", label: "not empty" },
        ],
        default: "eq",
      },
      value: { type: "string", label: "this value", visibleWhen: { field: "operator", in: ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "starts_with", "ends_with"] } },
      thenValue: { type: "string", label: "Then the new column is", required: true },
      elseValue: { type: "string", label: "Otherwise it is", default: "", description: "Leave empty to leave the other rows empty, or as they already are when this column exists." },
    },
    required: ["outputName", "column", "thenValue"],
  },
  validateParams: (p: { outputName?: unknown; column?: unknown }) => (text(p.outputName) === "" ? "Name the new column." : names(p.column).length === 0 && text(p.column) === "" ? "Pick the column to test." : null),
  transform: (df, p) => {
    const column = Array.isArray(p.column) ? text(p.column[0]) : text(p.column);
    const source = col(df, column);
    if (!source) return { df, diagnostics: [`Column "${column}" not found`], assertionPassed: false };
    const outputName = text(p.outputName);
    const condition: FilterCondition = { column, operator: text(p.operator, "eq") as FilterCondition["operator"], value: text(p.value) };
    const existing = col(df, outputName);
    const asValue = (v: string): CellValue => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v);
    const thenValue = asValue(text(p.thenValue));
    const elseText = text(p.elseValue);
    const values: CellValue[] = source.values.map((cell, i) => {
      if (matchesCondition(cell ?? null, condition)) return thenValue;
      return elseText !== "" ? asValue(elseText) : (existing?.values[i] ?? null);
    });
    const out: Column = { name: outputName, type: typeOf(values), values };
    const yes = values.filter((_, i) => matchesCondition(source.values[i] ?? null, condition)).length;
    return { df: existing ? { ...df, columns: df.columns.map((c) => (c.name === outputName ? out : c)) } : withColumn(df, out), diagnostics: [`${yes} of ${df.rowCount} rows meet the condition`] };
  },
});

export const indexColumn = stateless({
  id: "index-column",
  name: "Index column",
  category: "derive",
  description: "Add a column that numbers the rows: 1, 2, 3 or from another number, counting up by any step.",
  paramsSchema: {
    properties: {
      outputName: { type: "string", label: "Column name", default: "Index", allowNewColumn: true },
      start: { type: "number", label: "Start at", default: 1 },
      step: { type: "number", label: "Count up by", default: 1 },
      position: { type: "select", label: "Put it", enum: ["start", "end"], options: [{ value: "start", label: "First, before the other columns" }, { value: "end", label: "Last" }], default: "start" },
    },
    required: [],
  },
  transform: (df, p) => {
    const start = numberOf(p.start, 1);
    const step = numberOf(p.step, 1);
    const values: CellValue[] = Array.from({ length: df.rowCount }, (_, i) => start + i * step);
    const name = text(p.outputName, "Index") || "Index";
    return { df: withColumn(df, { name, type: typeOf(values), values }, text(p.position, "start") === "end" ? "end" : "start"), diagnostics: [`Numbered ${df.rowCount} rows from ${start}`] };
  },
});

export const duplicateColumn = stateless({
  id: "duplicate-column",
  name: "Duplicate column",
  category: "derive",
  description: "Make a copy of a column.",
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      outputName: { type: "string", label: "Name of the copy", allowNewColumn: true, description: "Leave empty to call it the column name followed by - Copy." },
    },
    required: ["column"],
  },
  validateParams: (p: { column?: unknown }) => (names(p.column).length === 0 && text(p.column) === "" ? "Pick a column." : null),
  transform: (df, p) => {
    const name = Array.isArray(p.column) ? text(p.column[0]) : text(p.column);
    const source = col(df, name);
    if (!source) return { df, diagnostics: [`Column "${name}" not found`], assertionPassed: false };
    const copy = { ...source, name: freeName(df, text(p.outputName) || `${name} - Copy`), values: [...source.values] };
    const at = df.columns.findIndex((c) => c.name === name);
    return { df: { ...df, columns: [...df.columns.slice(0, at + 1), copy, ...df.columns.slice(at + 1)] }, diagnostics: [`Copied ${name}`] };
  },
});

export const dateDifference = stateless({
  id: "date-difference",
  name: "Time between dates",
  category: "datetime",
  description: "A new column with the whole days, months or years from one date to another. Leave the end empty to count to today, which gives an age.",
  paramsSchema: {
    properties: {
      startColumn: { type: "columns", label: "From (the earlier date)", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      endColumn: { type: "columns", label: "To (the later date)", columnRole: "input", minColumns: 0, maxColumns: 1, description: "Leave empty to count to today." },
      unit: {
        type: "select",
        label: "Count in",
        enum: ["day", "week", "month", "quarter", "year", "hour", "minute"],
        options: [{ value: "day", label: "Days" }, { value: "week", label: "Weeks" }, { value: "month", label: "Months" }, { value: "quarter", label: "Quarters" }, { value: "year", label: "Years" }, { value: "hour", label: "Hours" }, { value: "minute", label: "Minutes" }],
        default: "day",
      },
      monthCount: {
        type: "select",
        label: "Months, quarters and years are",
        enum: ["complete", "calendar"],
        options: [{ value: "complete", label: "Complete ones that have passed", hint: "31 Jan to 1 Feb is 0 months, as Excel's DATEDIF counts" }, { value: "calendar", label: "Calendar boundaries crossed", hint: "31 Jan to 1 Feb is 1 month, as DAX, SQL and Tableau count" }],
        default: "complete",
        visibleWhen: { field: "unit", in: ["month", "quarter", "year"] },
      },
      outputName: { type: "string", label: "New column name", allowNewColumn: true, description: "Leave empty to name it from the columns." },
    },
    required: ["startColumn"],
  },
  validateParams: (p: { startColumn?: unknown }) => (names(p.startColumn).length === 0 && text(p.startColumn) === "" ? "Pick the date to count from." : null),
  transform: (df, p) => {
    const startName = Array.isArray(p.startColumn) ? text(p.startColumn[0]) : text(p.startColumn);
    const endName = Array.isArray(p.endColumn) ? text(p.endColumn[0]) : text(p.endColumn);
    const start = col(df, startName);
    const end = endName ? col(df, endName) : undefined;
    if (!start) return { df, diagnostics: [`Column "${startName}" not found`], assertionPassed: false };
    const unit = text(p.unit, "day");
    const countUnit = text(p.monthCount) === "calendar" && ["month", "quarter", "year"].includes(unit) ? `calendar-${unit}` : unit;
    let empty = 0;
    const values: CellValue[] = start.values.map((s, i) => {
      const result = DATE_FUNCTIONS.DATEDIFF([s, end ? end.values[i] : DATE_FUNCTIONS.TODAY([]), countUnit]);
      if (result === null) {
        empty++;
        return null;
      }
      return result as number;
    });
    const name = freeName(df, text(p.outputName) || (end ? `${unit}s from ${startName} to ${endName}` : `${unit}s since ${startName}`));
    return { df: withColumn(df, { name, type: typeOf(values), values }), diagnostics: [`Counted ${unit}s${empty > 0 ? `; ${empty} row${empty === 1 ? "" : "s"} have no readable date and are empty` : ""}`] };
  },
});

const groupBy = { type: "multiselect" as const, label: "Within each group of (optional)", default: [] as string[], columnRole: "input" as const, description: "Leave empty to work over the whole table." };

export const rankColumn = stateless({
  id: "rank-column",
  name: "Rank",
  category: "derive",
  description: "A new column with each row's rank by a number column: 1 for the largest (or smallest), and so on.",
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Rank by", required: true, columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      direction: { type: "select", label: "Rank 1 is the", enum: ["desc", "asc"], options: [{ value: "desc", label: "Largest" }, { value: "asc", label: "Smallest" }], default: "desc" },
      ties: {
        type: "select",
        label: "Equal values get",
        enum: ["competition", "dense", "sequence"],
        options: [
          { value: "competition", label: "The same rank, then a gap", hint: "1, 2, 2, 4" },
          { value: "dense", label: "The same rank, no gap", hint: "1, 2, 2, 3" },
          { value: "sequence", label: "Different ranks, in table order", hint: "1, 2, 3, 4" },
        ],
        default: "competition",
      },
      groupBy,
      outputName: { type: "string", label: "New column name", allowNewColumn: true },
    },
    required: ["column"],
  },
  validateParams: (p: { column?: unknown }) => (names(p.column).length === 0 && text(p.column) === "" ? "Pick a column to rank by." : null),
  transform: (df, p) => {
    const name = Array.isArray(p.column) ? text(p.column[0]) : text(p.column);
    const source = col(df, name);
    if (!source) return { df, diagnostics: [`Column "${name}" not found`], assertionPassed: false };
    const desc = text(p.direction, "desc") === "desc";
    const ties = text(p.ties, "competition");
    const keys = groupKeys(df, names(p.groupBy));
    const ranks: CellValue[] = new Array(df.rowCount).fill(null);
    const groups = new Map<string, number[]>();
    keys.forEach((k, i) => groups.set(k, [...(groups.get(k) ?? []), i]));
    for (const members of groups.values()) {
      const numbers = members.map((i) => ({ i, n: toNumber(source.values[i]) })).filter((x): x is { i: number; n: number } => x.n !== null);
      numbers.sort((a, b) => (desc ? b.n - a.n : a.n - b.n) || a.i - b.i);
      let rank = 0;
      let dense = 0;
      let previous: number | null = null;
      numbers.forEach((x, position) => {
        if (previous === null || x.n !== previous) {
          rank = position + 1;
          dense += 1;
          previous = x.n;
        }
        ranks[x.i] = ties === "sequence" ? position + 1 : ties === "dense" ? dense : rank;
      });
    }
    return { df: withColumn(df, { name: freeName(df, text(p.outputName) || `${name} rank`), type: "int64", values: ranks }), diagnostics: [`Ranked ${ranks.filter((r) => r !== null).length} rows`] };
  },
});

export const runningTotal = stateless({
  id: "running-total",
  name: "Running total",
  category: "derive",
  description: "A new column that adds up a number column row by row, in the order the rows are in now.",
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Add up", required: true, columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      groupBy,
      outputName: { type: "string", label: "New column name", allowNewColumn: true },
    },
    required: ["column"],
  },
  validateParams: (p: { column?: unknown }) => (names(p.column).length === 0 && text(p.column) === "" ? "Pick a column to add up." : null),
  transform: (df, p) => {
    const name = Array.isArray(p.column) ? text(p.column[0]) : text(p.column);
    const source = col(df, name);
    if (!source) return { df, diagnostics: [`Column "${name}" not found`], assertionPassed: false };
    const keys = groupKeys(df, names(p.groupBy));
    const totals = new Map<string, number>();
    const values: CellValue[] = source.values.map((v, i) => {
      const n = toNumber(v);
      // An empty cell stays empty and does not change the total.
      if (n === null) return null;
      const total = (totals.get(keys[i]) ?? 0) + n;
      totals.set(keys[i], total);
      return total;
    });
    return { df: withColumn(df, { name: freeName(df, text(p.outputName) || `${name} running total`), type: "float64", values }), diagnostics: [`Added up ${name}`] };
  },
});

export const percentOfTotal = stateless({
  id: "percent-of-total",
  name: "Percent of total",
  category: "derive",
  description: "A new column with each number as a share of the total of its column, or of its group.",
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Share of", required: true, columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      groupBy,
      asPercent: { type: "boolean", label: "Write it as a percentage (26.5) rather than a fraction (0.265)", default: true },
      outputName: { type: "string", label: "New column name", allowNewColumn: true },
    },
    required: ["column"],
  },
  validateParams: (p: { column?: unknown }) => (names(p.column).length === 0 && text(p.column) === "" ? "Pick a column." : null),
  transform: (df, p) => {
    const name = Array.isArray(p.column) ? text(p.column[0]) : text(p.column);
    const source = col(df, name);
    if (!source) return { df, diagnostics: [`Column "${name}" not found`], assertionPassed: false };
    const keys = groupKeys(df, names(p.groupBy));
    const totals = new Map<string, number>();
    source.values.forEach((v, i) => {
      const n = toNumber(v);
      if (n !== null) totals.set(keys[i], (totals.get(keys[i]) ?? 0) + n);
    });
    const scale = p.asPercent === false ? 1 : 100;
    const values: CellValue[] = source.values.map((v, i) => {
      const n = toNumber(v);
      const total = totals.get(keys[i]) ?? 0;
      return n === null || total === 0 ? null : (n / total) * scale;
    });
    return { df: withColumn(df, { name: freeName(df, text(p.outputName) || `${name} % of total`), type: "float64", values }), diagnostics: [`Worked out each share of ${name}`] };
  },
});
