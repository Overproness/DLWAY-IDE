// Making rows: a sequence of numbers or dates as a table of its own (Power Query's List.Numbers / List.Dates, Alteryx's Generate Rows, Excel's SEQUENCE), and expanding the rows
// of a table: one row repeated as many times as a column says, or one row for every day (week, month) between two dates.

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { toNumber } from "../../../../formula/values";
import { msToText, toMs } from "../../../../formula/textDate";
import { BLANK_TABLE_EXAMPLE, RANDOM_TABLE_EXAMPLE, blankTable, generateFromText, parseBlankSchema, parseRandomSpec } from "../../../../dataHub/generate/tableGenerator";

type Params = Record<string, unknown>;
type State = Record<string, never>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const num = (v: unknown, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
};
const MAX_ROWS = 1_000_000;

/** A date or a moment as calendar milliseconds: a date column from the database holds them as numbers already. */
function msOf(value: CellValue, isDateColumn: boolean): number | null {
  if (value === null || value === "") return null;
  if (typeof value === "number") return isDateColumn ? value : null;
  return toMs(value);
}

/** The moment `k` units after `start` (calendar months for month, quarter and year, so the 31st becomes the end of a short month). */
function plus(start: number, k: number, unit: string): number {
  if (unit === "day") return start + k * 86_400_000;
  if (unit === "week") return start + k * 7 * 86_400_000;
  const d = new Date(start);
  const months = unit === "month" ? k : unit === "quarter" ? 3 * k : 12 * k;
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return first.getTime();
}

function stateless(def: { id: string; name: string; description: string; paramsSchema: Transform["paramsSchema"]; validateParams?: (p: Params) => string | null; transform: (df: DataFrame, p: Params) => TransformResult }): void {
  const tool: Transform<Params, State> = {
    id: def.id,
    name: def.name,
    category: "structural",
    priority: 6,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: def.paramsSchema,
    ...(def.validateParams ? { validateParams: def.validateParams } : {}),
    fit: () => ({}) as State,
    transform: (df, params) => def.transform(df, params),
    fitTransform(df, params) {
      return { result: this.transform(df, params, {} as State), state: {} as State };
    },
  };
  registerTransform(tool);
}

stateless({
  id: "generate-sequence",
  name: "Generate Sequence",
  description: "Replace the table with a column of numbers or dates in steps: 1 to 10, or every month of a year. A starting point for a calendar, a grid of what-if values, or a scaffold to join to.",
  paramsSchema: {
    properties: {
      kind: { type: "select", label: "Of", enum: ["numbers", "dates"], default: "numbers", options: [{ value: "numbers", label: "Numbers" }, { value: "dates", label: "Dates" }] },
      columnName: { type: "string", label: "Column name", default: "value", allowNewColumn: true },
      start: { type: "number", label: "From", default: 1, visibleWhen: { field: "kind", in: ["numbers"] } },
      stop: { type: "number", label: "To (included)", default: 10, visibleWhen: { field: "kind", in: ["numbers"] } },
      step: { type: "number", label: "Step", default: 1, visibleWhen: { field: "kind", in: ["numbers"] } },
      startDate: { type: "string", label: "From (yyyy-mm-dd)", default: "2024-01-01", visibleWhen: { field: "kind", in: ["dates"] } },
      endDate: { type: "string", label: "To (yyyy-mm-dd, included)", default: "2024-12-31", visibleWhen: { field: "kind", in: ["dates"] } },
      unit: { type: "select", label: "Every", enum: ["day", "week", "month", "quarter", "year"], default: "day", visibleWhen: { field: "kind", in: ["dates"] } },
    },
  },
  validateParams: (p) => {
    if (text(p.kind, "numbers") === "numbers") return num(p.step, 1) === 0 ? "The step cannot be 0." : null;
    return toMs(text(p.startDate)) === null || toMs(text(p.endDate)) === null ? "Write both dates as yyyy-mm-dd." : null;
  },
  transform(_df, p) {
    const name = text(p.columnName, "value") || "value";
    if (text(p.kind, "numbers") === "numbers") {
      const start = num(p.start, 1);
      const stop = num(p.stop, 10);
      const step = num(p.step, 1);
      if (step === 0 || (stop - start) / step > MAX_ROWS) throw new Error(step === 0 ? "The step cannot be 0." : `That is more than ${MAX_ROWS.toLocaleString()} rows.`);
      const values: number[] = [];
      const within = (v: number): boolean => (step > 0 ? v <= stop + 1e-12 : v >= stop - 1e-12);
      for (let i = 0; within(start + i * step); i++) values.push(Math.round((start + i * step) * 1e12) / 1e12);
      const integer = values.every(Number.isInteger);
      return { df: { rowCount: values.length, columns: [{ name, type: (integer ? "int64" : "float64") as ColumnType, values }] }, diagnostics: [`${values.length} numbers`] };
    }
    const from = toMs(text(p.startDate));
    const to = toMs(text(p.endDate));
    if (from === null || to === null) throw new Error("Write both dates as yyyy-mm-dd.");
    const unit = text(p.unit, "day");
    const values: string[] = [];
    for (let k = 0; ; k++) {
      const ms = plus(from, k, unit);
      if (ms > to || values.length >= MAX_ROWS) break;
      values.push(msToText(ms));
    }
    return { df: { rowCount: values.length, columns: [{ name, type: "string", values }] }, diagnostics: [`${values.length} dates`] };
  },
});

stateless({
  id: "generate-random-data",
  name: "Random Data",
  description: "Replace the table with random data drawn from the distributions you name (normal, uniform, integer, lognormal, exponential, poisson, bernoulli, choice, date, text), one column to a line. The same seed gives the same table, so a test set can be made again.",
  paramsSchema: {
    properties: {
      columns: { type: "code", label: "Columns, one to a line: name: distribution(arguments) [round N] [missing P%]", default: RANDOM_TABLE_EXAMPLE, placeholder: RANDOM_TABLE_EXAMPLE },
      rows: { type: "number", label: "Rows", default: 100, minimum: 0 },
      seed: { type: "number", label: "Seed (the same seed gives the same table)", default: 1 },
    },
  },
  validateParams: (p) => {
    try {
      parseRandomSpec(text(p.columns, RANDOM_TABLE_EXAMPLE));
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    return num(p.rows, 100) > MAX_ROWS ? `That is more than ${MAX_ROWS.toLocaleString()} rows.` : null;
  },
  transform(_df, p) {
    const df = generateFromText(text(p.columns, RANDOM_TABLE_EXAMPLE), num(p.rows, 100), num(p.seed, 1));
    return { df, diagnostics: [`${df.rowCount} random rows of ${df.columns.length} columns`] };
  },
});

stateless({
  id: "create-table",
  name: "Blank Table",
  description: "Replace the table with an empty one that has the columns and types you choose, one to a line (name: text, whole number, number, true/false or date), ready for rows to be added, pasted or appended.",
  paramsSchema: {
    properties: {
      columns: { type: "code", label: "Columns, one to a line: name: type", default: BLANK_TABLE_EXAMPLE, placeholder: BLANK_TABLE_EXAMPLE },
      rows: { type: "number", label: "Blank rows to start with", default: 0, minimum: 0 },
    },
  },
  validateParams: (p) => {
    try {
      parseBlankSchema(text(p.columns, BLANK_TABLE_EXAMPLE));
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    return null;
  },
  transform(_df, p) {
    const df = blankTable(parseBlankSchema(text(p.columns, BLANK_TABLE_EXAMPLE)), num(p.rows, 0));
    return { df, diagnostics: [`${df.columns.length} columns, ${df.rowCount} rows`] };
  },
});

stateless({
  id: "expand-rows",
  name: "Expand Rows",
  description: "Turn one row into several: repeat it as many times as a number column says (one row per unit sold), or give it a row for every day, week or month between two dates.",
  paramsSchema: {
    properties: {
      mode: { type: "select", label: "Expand by", enum: ["count", "dates"], default: "count", options: [{ value: "count", label: "A count", hint: "One row for each unit in a number column" }, { value: "dates", label: "A date range", hint: "One row for each day between two date columns" }] },
      countColumn: { type: "columns", label: "Count column", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"], visibleWhen: { field: "mode", in: ["count"] } },
      startColumn: { type: "columns", label: "From (date column)", columnRole: "input", minColumns: 1, maxColumns: 1, visibleWhen: { field: "mode", in: ["dates"] } },
      endColumn: { type: "columns", label: "To (date column, included)", columnRole: "input", minColumns: 1, maxColumns: 1, visibleWhen: { field: "mode", in: ["dates"] } },
      unit: { type: "select", label: "A row for every", enum: ["day", "week", "month"], default: "day", visibleWhen: { field: "mode", in: ["dates"] } },
      newColumn: { type: "string", label: "Name of the new column (the copy number, or the date)", default: "", allowNewColumn: true },
    },
  },
  validateParams: (p) => (text(p.mode, "count") === "count" ? (text(p.countColumn) ? null : "Pick the column that says how many copies.") : text(p.startColumn) && text(p.endColumn) ? null : "Pick the two date columns."),
  transform(df, p) {
    const find = (n: string): Column => {
      const c = df.columns.find((x) => x.name === n);
      if (!c) throw new Error(`There is no column "${n}".`);
      return c;
    };
    const source: number[] = [];
    const added: CellValue[] = [];
    let addedName: string;
    let addedType: ColumnType;
    if (text(p.mode, "count") === "count") {
      const counts = find(text(p.countColumn)).values.map((v) => toNumber(v));
      addedName = text(p.newColumn) || "copy";
      addedType = "int64";
      counts.forEach((c, i) => {
        for (let k = 1; k <= Math.max(0, Math.trunc(c ?? 0)); k++) {
          if (source.length >= MAX_ROWS) throw new Error(`That is more than ${MAX_ROWS.toLocaleString()} rows.`);
          source.push(i);
          added.push(k);
        }
      });
    } else {
      const startCol = find(text(p.startColumn));
      const endCol = find(text(p.endColumn));
      const unit = text(p.unit, "day");
      addedName = text(p.newColumn) || "date";
      addedType = "string";
      for (let i = 0; i < df.rowCount; i++) {
        const from = msOf(startCol.values[i], startCol.type === "datetime");
        const to = msOf(endCol.values[i], endCol.type === "datetime");
        if (from === null || to === null) continue;
        for (let k = 0; ; k++) {
          const ms = plus(from, k, unit);
          if (ms > to) break;
          if (source.length >= MAX_ROWS) throw new Error(`That is more than ${MAX_ROWS.toLocaleString()} rows.`);
          source.push(i);
          added.push(msToText(ms));
        }
      }
    }
    const taken = new Set([addedName]);
    const columns: Column[] = [...df.columns.filter((c) => !taken.has(c.name)).map((c) => ({ name: c.name, type: c.type, values: source.map((i) => c.values[i]) })), { name: addedName, type: addedType, values: added }];
    return { df: { columns, rowCount: source.length }, diagnostics: [`${df.rowCount} rows became ${source.length}`] };
  },
});
