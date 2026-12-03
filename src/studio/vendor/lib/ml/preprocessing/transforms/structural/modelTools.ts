// Tools that make the tables a semantic model is built from: a Date table with the attributes reports group by (Power BI's CALENDAR + columns, KNIME's Create Date&Time Range), and a flat table of levels from a parent-child list
// (Power Query's recursive function, DAX's PATH, KNIME's recursive loop): an employee table with the manager's id becomes path, depth and Level1…LevelN.

import type { CellValue, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { generateDateTable, type RetailCalendar } from "../../../../model/dateTable";
import { isoText } from "../../../../model/dax/dates";
import { toNumber } from "../../../../formula/values";

type Params = Record<string, unknown>;
type State = Record<string, never>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const num = (v: unknown, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
};
const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));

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

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => ({ value: String(i + 1), label: m }));
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => ({ value: String(i), label: d }));

stateless({
  id: "generate-date-table",
  name: "Generate Date Table",
  description: "Replace the table with a calendar: one row for every day, with year, quarter, month, week, weekday, fiscal year, holidays, business days and, if wanted, a retail 4-4-5 calendar. The Date table of a data model.",
  paramsSchema: {
    properties: {
      startDate: { type: "string", label: "From (yyyy-mm-dd)", default: "2024-01-01" },
      endDate: { type: "string", label: "To (yyyy-mm-dd, included)", default: "2024-12-31" },
      fiscalStartMonth: { type: "select", label: "Fiscal year starts in", enum: MONTHS.map((m) => m.value), default: "1", options: MONTHS },
      fiscalNaming: { type: "select", label: "A fiscal year is named by the year it", enum: ["end", "start"], default: "end", options: [{ value: "end", label: "Ends in (April 2024 is FY2025)" }, { value: "start", label: "Starts in (April 2024 is FY2024)" }] },
      weekStartsOn: { type: "select", label: "A week starts on", enum: WEEKDAYS.map((d) => d.value), default: "1", options: WEEKDAYS },
      holidays: { type: "string", label: "Holidays (yyyy-mm-dd name; yyyy-mm-dd name; …)", default: "" },
      today: { type: "string", label: "Today (yyyy-mm-dd) for the 'from today' columns; empty for none", default: "" },
      retailPattern: { type: "select", label: "Retail calendar", enum: ["none", "4-4-5", "4-5-4", "5-4-4"], default: "none", options: [{ value: "none", label: "None" }, { value: "4-4-5", label: "4-4-5 weeks" }, { value: "4-5-4", label: "4-5-4 weeks (NRF)" }, { value: "5-4-4", label: "5-4-4 weeks" }] },
      retailYearEndMonth: { type: "select", label: "Retail year ends near the end of", enum: MONTHS.map((m) => m.value), default: "1", options: MONTHS, visibleWhen: { field: "retailPattern", in: ["4-4-5", "4-5-4", "5-4-4"] } },
      retailYearEndWeekday: { type: "select", label: "…on a", enum: WEEKDAYS.map((d) => d.value), default: "6", options: WEEKDAYS, visibleWhen: { field: "retailPattern", in: ["4-4-5", "4-5-4", "5-4-4"] } },
      retailYearEndMode: { type: "select", label: "…the one that is", enum: ["nearest", "last"], default: "nearest", options: [{ value: "nearest", label: "Nearest to the month end" }, { value: "last", label: "Last in the month" }], visibleWhen: { field: "retailPattern", in: ["4-4-5", "4-5-4", "5-4-4"] } },
    },
  },
  validateParams: (p) => {
    const ok = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s.trim());
    if (!ok(text(p.startDate)) || !ok(text(p.endDate))) return "Write both dates as yyyy-mm-dd.";
    if (text(p.endDate) < text(p.startDate)) return "The end date is before the start date.";
    return null;
  },
  transform(_df, p) {
    const holidays = text(p.holidays)
      .split(/[;\r\n]+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => ({ date: line.slice(0, 10), name: line.slice(10).trim() || "Holiday" }));
    const retailPattern = text(p.retailPattern, "none");
    const retail: RetailCalendar | undefined =
      retailPattern === "none"
        ? undefined
        : { pattern: retailPattern as RetailCalendar["pattern"], yearEnd: { month: num(p.retailYearEndMonth, 1), weekday: num(p.retailYearEndWeekday, 6), mode: text(p.retailYearEndMode, "nearest") === "last" ? "last" : "nearest" } };
    const table = generateDateTable({
      start: text(p.startDate).trim(),
      end: text(p.endDate).trim(),
      fiscalYearStartMonth: num(p.fiscalStartMonth, 1),
      fiscalYearNaming: text(p.fiscalNaming, "end") === "start" ? "start" : "end",
      weekStartsOn: num(p.weekStartsOn, 1),
      holidays,
      today: text(p.today).trim() === "" ? undefined : text(p.today).trim(),
      retail,
    });
    if (table.rowCount > 1_000_000) throw new Error("That is more than a million days.");
    const columns = table.columns.map((c) => {
      const type: ColumnType = c.type === "date" ? "datetime" : c.type === "boolean" ? "boolean" : c.type === "number" ? "int64" : "string";
      const values: CellValue[] = c.type === "date" ? c.values.map((v) => (typeof v === "number" ? isoText(v) : null)) : (c.values as CellValue[]);
      return { name: c.name, type, values };
    });
    return { df: { rowCount: table.rowCount, columns }, diagnostics: [`${table.rowCount.toLocaleString()} days, ${columns.length} columns`] };
  },
});

stateless({
  id: "flatten-hierarchy",
  name: "Flatten Hierarchy",
  description: "Turn a parent-child list (an employee and the id of their manager) into levels: the path from the top, the depth, and Level 1, Level 2… with the name at each level, so a hierarchy can be drilled and summed.",
  paramsSchema: {
    properties: {
      idColumn: { type: "columns", label: "Id column", columnRole: "input", minColumns: 1, maxColumns: 1 },
      parentColumn: { type: "columns", label: "Parent id column", columnRole: "input", minColumns: 1, maxColumns: 1 },
      labelColumn: { type: "columns", label: "Name to show at each level (the id if none)", columnRole: "input", minColumns: 0, maxColumns: 1 },
      separator: { type: "string", label: "Separator between ids in the path", default: "|" },
      levelPrefix: { type: "string", label: "Level columns are named", default: "Level", allowNewColumn: true },
    },
  },
  validateParams: (p) => (first(p.idColumn) && first(p.parentColumn) ? null : "Pick the id column and the parent id column."),
  transform(df, p) {
    const col = (n: string) => {
      const c = df.columns.find((x) => x.name === n);
      if (!c) throw new Error(`There is no column "${n}".`);
      return c;
    };
    const ids = col(first(p.idColumn)).values;
    const parents = col(first(p.parentColumn)).values;
    const labelName = first(p.labelColumn);
    const labels = labelName ? col(labelName).values : ids;
    const separator = text(p.separator, "|") || "|";
    const prefix = text(p.levelPrefix, "Level") || "Level";
    const key = (v: CellValue): string => (v === null || v === undefined ? "" : String(typeof v === "number" ? v : v).trim());
    const rowOf = new Map<string, number>();
    ids.forEach((v, i) => {
      if (key(v) !== "" && !rowOf.has(key(v))) rowOf.set(key(v), i);
    });
    const hasChild = new Set<string>();
    parents.forEach((v) => {
      if (key(v) !== "") hasChild.add(key(v));
    });
    const paths: string[] = [];
    const chains: number[][] = [];
    const orphans: string[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      const chain: number[] = [i];
      const seen = new Set<number>([i]);
      let at = i;
      for (;;) {
        const parent = key(parents[at]);
        if (parent === "") break;
        const next = rowOf.get(parent);
        if (next === undefined) {
          orphans.push(`${key(ids[i])} (parent ${parent} is not in the table)`);
          break;
        }
        if (seen.has(next)) throw new Error(`The hierarchy loops: ${key(ids[i])} is its own ancestor.`);
        seen.add(next);
        chain.unshift(next);
        at = next;
      }
      chains.push(chain);
      paths.push(chain.map((r) => key(ids[r])).join(separator));
    }
    const depth = chains.map((c) => c.length);
    const maxDepth = Math.max(0, ...depth);
    const columns: DataFrame["columns"] = [...df.columns];
    const used = new Set(columns.map((c) => c.name));
    const unique = (name: string): string => {
      let out = name;
      for (let k = 2; used.has(out); k++) out = `${name}_${k}`;
      used.add(out);
      return out;
    };
    columns.push({ name: unique("path"), type: "string", values: paths });
    columns.push({ name: unique("depth"), type: "int64", values: depth });
    for (let level = 1; level <= maxDepth; level++) {
      columns.push({ name: unique(`${prefix}${level}`), type: "string", values: chains.map((c) => (c[level - 1] === undefined ? null : (labels[c[level - 1]] as CellValue))) });
    }
    columns.push({ name: unique("is_leaf"), type: "boolean", values: ids.map((v) => !hasChild.has(key(v))) });
    void toNumber;
    const diagnostics = [`${maxDepth} levels`];
    if (orphans.length) diagnostics.push(`${orphans.length} row${orphans.length === 1 ? "" : "s"} point to a parent that is not in the table and were treated as roots: ${orphans.slice(0, 3).join(", ")}${orphans.length > 3 ? ", …" : ""}`);
    return { df: { rowCount: df.rowCount, columns }, diagnostics };
  },
});
