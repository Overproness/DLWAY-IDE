// Fill a column down with a series, the way a spreadsheet's fill handle does: the cells at the top are the seed (numbers go on by the step, dates by a day, week, weekday, month or year, month and
// weekday names go round, text that ends in a number counts on, a word of a list you give goes on through it), and the cells below are filled with what comes next.

import type { CellValue, Column, ColumnType, DataFrame, TransformResult } from "../../types";
import { continueSeries, type DateUnit, type SeriesKind } from "../../../../dataHub/series/fillSeries";
import { statelessTool } from "../wrangle/wrangleTools";

type Params = Record<string, unknown>;
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);
const isEmpty = (v: CellValue): boolean => v === null || v === undefined || v === "";

export const fillSeries = statelessTool({
  id: "fill-series",
  name: "Fill series",
  category: "derive",
  description: "Fill a column down with a series from the cells at its top: numbers by a step, dates by a day, week, weekday, month or year, month and weekday names round again, text that ends in a number counting on, or a list of your own.",
  paramsSchema: {
    properties: {
      column: { type: "string", label: "Column", required: true, columnRole: "input" },
      seedRows: { type: "number", label: "Rows at the top that are the seed", default: 2, minimum: 1, description: "A number or a date needs two to find its step; one number counts on by 1." },
      kind: {
        type: "select",
        label: "Series",
        enum: ["auto", "linear", "growth", "copy"],
        options: [
          { value: "auto", label: "Work it out from the seed", hint: "Numbers, dates, names, text with a number" },
          { value: "linear", label: "Linear (add the step)" },
          { value: "growth", label: "Growth (multiply by a ratio)", hint: "The ratio is the step, or the one that carries the seed's first cell to its last" },
          { value: "copy", label: "Repeat the seed" },
        ],
        default: "auto",
      },
      step: { type: "number", label: "Step (empty: from the seed)", default: undefined as unknown as number },
      unit: {
        type: "select",
        label: "Date unit (empty: from the seed)",
        enum: ["", "day", "weekday", "week", "month", "year"],
        options: [{ value: "", label: "From the seed" }, { value: "day", label: "Day" }, { value: "weekday", label: "Weekday (not Saturday or Sunday)" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "year", label: "Year" }],
        default: "",
      },
      lists: { type: "string", label: "Lists that go round (one per line, words separated by commas)", default: "" },
      overwrite: { type: "boolean", label: "Replace the cells below even when they have values", default: false },
    },
    required: ["column"],
  },
  validateParams: (p: { column?: unknown }) => (text(p.column).trim() === "" ? "Choose the column to fill." : null),
  transform: (df: DataFrame, p: Params): TransformResult => {
    const name = text(p.column);
    const at = df.columns.findIndex((c) => c.name === name);
    if (at < 0) return { df, diagnostics: [`There is no column called ${name}.`] };
    const column = df.columns[at];
    const seedRows = Math.max(1, Math.floor(num(p.seedRows) ?? 2));
    const seed = column.values.slice(0, seedRows);
    const lists = text(p.lists).split(/\r?\n/).map((l) => l.split(",").map((w) => w.trim()).filter(Boolean)).filter((l) => l.length > 0);
    const rest = column.values.slice(seedRows);
    const overwrite = !!p.overwrite;
    const targets = rest.map((v, i) => i).filter((i) => overwrite || isEmpty(rest[i]));
    if (targets.length === 0 || seed.every(isEmpty)) return { df, diagnostics: ["Nothing to fill."] };
    // the series goes on from the seed through every row below, and the cells that are to be filled take their place in it
    const series = continueSeries(seed, rest.length, { kind: (text(p.kind, "auto") as SeriesKind), step: num(p.step), unit: (text(p.unit) || undefined) as DateUnit | undefined, lists });
    const values: CellValue[] = column.values.map((v, i) => (i < seedRows ? v : targets.includes(i - seedRows) ? series[i - seedRows] : v));
    const type: ColumnType = column.type === "int64" && values.some((v) => typeof v === "number" && !Number.isInteger(v)) ? "float64" : column.type;
    const columns: Column[] = df.columns.map((c, i) => (i === at ? { ...c, type, values } : c));
    return { df: { ...df, columns }, diagnostics: [`Filled ${targets.length} cell${targets.length === 1 ? "" : "s"} of ${name} with a series`] };
  },
});
