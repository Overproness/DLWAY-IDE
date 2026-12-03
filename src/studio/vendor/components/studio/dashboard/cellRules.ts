// dashboard/cellRules.ts
// Conditional formatting the way a spreadsheet's rule manager has it: a list of rules read from the top — highlight cells that equal a value, contain text, fall in a time (yesterday, this week), are
// duplicates or unique, are in the top or bottom N items or percent, above or below the average, or meet a formula over their row (which can colour the whole row); data bars (solid or gradient, with
// a zero axis for negatives) and icon sets with thresholds. Each rule applies to the columns it names; a rule higher in the list wins where two set the same thing; "stop if true" ends the list
// for a cell. The result is a style for every cell, which a table or matrix draws.
import { evalNode, parseExpression } from "@/lib/formula/engine";
import { relativeRange, type RelativeRange } from "@/lib/ml/preprocessing/transforms/row/filterDates";
import { dayNumber } from "./chartGenerators/shared/dates";

type Cell = string | number | boolean | null | undefined;

export type CellRuleKind =
  | "equals" | "notEquals" | "contains" | "beginsWith" | "endsWith" | "between" | "greater" | "less"
  | "dateOccurring" | "duplicate" | "unique" | "blank" | "notBlank"
  | "top" | "bottom" | "aboveAverage" | "belowAverage"
  | "dataBar" | "iconSet" | "formula";

export type DateOccurring = "yesterday" | "today" | "tomorrow" | "last-7-days" | "this-week" | "last-week" | "next-week" | "this-month" | "last-month" | "next-month";

export interface IconSet {
  id: "arrows3" | "traffic3" | "stars3" | "flags3" | "arrows5";
  /** The icons from the best to the worst. */
  icons: { glyph: string; color: string }[];
}

export const ICON_SETS: IconSet[] = [
  { id: "arrows3", icons: [{ glyph: "▲", color: "#16a34a" }, { glyph: "▶", color: "#ca8a04" }, { glyph: "▼", color: "#dc2626" }] },
  { id: "traffic3", icons: [{ glyph: "●", color: "#16a34a" }, { glyph: "●", color: "#ca8a04" }, { glyph: "●", color: "#dc2626" }] },
  { id: "stars3", icons: [{ glyph: "★", color: "#ca8a04" }, { glyph: "◐", color: "#ca8a04" }, { glyph: "☆", color: "#ca8a04" }] },
  { id: "flags3", icons: [{ glyph: "⚑", color: "#16a34a" }, { glyph: "⚑", color: "#ca8a04" }, { glyph: "⚑", color: "#dc2626" }] },
  { id: "arrows5", icons: [{ glyph: "▲", color: "#16a34a" }, { glyph: "↗", color: "#65a30d" }, { glyph: "▶", color: "#ca8a04" }, { glyph: "↘", color: "#ea580c" }, { glyph: "▼", color: "#dc2626" }] },
];

export interface CellRule {
  id: string;
  kind: CellRuleKind;
  /** The columns it applies to (all when left out). */
  columns?: string[];
  /** A formula rule colours every cell of the row when it holds, not only the cell it was found on. */
  wholeRow?: boolean;
  value?: string | number;
  value2?: string | number;
  /** top / bottom: how many items, or what percent of them. */
  n?: number;
  percent?: boolean;
  occurring?: DateOccurring;
  formula?: string;
  ignoreCase?: boolean;
  style?: { background?: string; color?: string; bold?: boolean };
  bar?: { color: string; negativeColor?: string; gradient?: boolean; hideValue?: boolean };
  icons?: { set: IconSet["id"]; /** The two cut-offs between three icons (or four between five), from the best down. */ thresholds?: number[]; thresholdType?: "percent" | "number" | "percentile"; reverse?: boolean; iconOnly?: boolean };
  /** When the rule holds for a cell, the rules below it are not looked at for that cell. */
  stopIfTrue?: boolean;
  disabled?: boolean;
}

export interface CellStyle {
  background?: string;
  color?: string;
  bold?: boolean;
  /** A data bar: from and to are positions across the cell, 0 to 1; the axis is where zero is. */
  bar?: { from: number; to: number; negative: boolean; color: string; gradient: boolean; axis: number; hideValue: boolean };
  icon?: { glyph: string; color: string; only: boolean };
}

export interface RuleTable {
  columns: { name: string; values: readonly Cell[] }[];
}

const isBlank = (v: Cell): boolean => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));
const asNumber = (v: Cell): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

interface ColumnStats {
  numbers: number[];
  sorted: number[];
  min: number;
  max: number;
  mean: number;
  counts: Map<string, number>;
}

function statsOf(values: readonly Cell[]): ColumnStats {
  const numbers = values.map(asNumber).filter((n): n is number => n !== null);
  const sorted = [...numbers].sort((a, b) => a - b);
  const counts = new Map<string, number>();
  for (const v of values) if (!isBlank(v)) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
  const mean = numbers.length === 0 ? 0 : numbers.reduce((a, b) => a + b, 0) / numbers.length;
  return { numbers, sorted, min: sorted[0] ?? 0, max: sorted[sorted.length - 1] ?? 0, mean, counts };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  return sorted[lo + 1] === undefined ? sorted[lo] : sorted[lo] + (pos - lo) * (sorted[lo + 1] - sorted[lo]);
}

function isOccurring(v: Cell, occurring: DateOccurring, now: Date): boolean {
  const day = dayNumber(v);
  if (day === null) return false;
  const today = { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, date: now.getUTCDate() };
  const { from, to } = relativeRange(occurring as RelativeRange, today);
  const lo = dayNumber(from), hi = dayNumber(to);
  return lo !== null && hi !== null && day >= lo && day <= hi;
}

/** Whether a rule holds for a value (the kinds that look at one cell and the column it is in). */
function holds(rule: CellRule, v: Cell, stats: ColumnStats, now: Date, row: Record<string, Cell>): boolean {
  const text = String(v ?? "");
  const lower = (s: unknown) => (rule.ignoreCase === false ? String(s) : String(s).toLowerCase());
  const n = asNumber(v);
  const want = asNumber(rule.value);
  switch (rule.kind) {
    case "blank": return isBlank(v);
    case "notBlank": return !isBlank(v);
    case "equals": return !isBlank(v) && (want !== null && n !== null ? n === want : lower(text) === lower(rule.value ?? ""));
    case "notEquals": return !isBlank(v) && !(want !== null && n !== null ? n === want : lower(text) === lower(rule.value ?? ""));
    case "contains": return !isBlank(v) && lower(text).includes(lower(rule.value ?? ""));
    case "beginsWith": return !isBlank(v) && lower(text).startsWith(lower(rule.value ?? ""));
    case "endsWith": return !isBlank(v) && lower(text).endsWith(lower(rule.value ?? ""));
    case "between": {
      const hi = asNumber(rule.value2);
      return n !== null && want !== null && hi !== null && n >= Math.min(want, hi) && n <= Math.max(want, hi);
    }
    case "greater": return n !== null && want !== null && n > want;
    case "less": return n !== null && want !== null && n < want;
    case "dateOccurring": return !isBlank(v) && !!rule.occurring && isOccurring(v, rule.occurring, now);
    case "duplicate": return !isBlank(v) && (stats.counts.get(text) ?? 0) > 1;
    case "unique": return !isBlank(v) && stats.counts.get(text) === 1;
    case "top":
    case "bottom": {
      if (n === null || stats.sorted.length === 0) return false;
      const count = rule.percent ? Math.max(1, Math.floor((stats.sorted.length * (rule.n ?? 10)) / 100)) : Math.max(1, Math.floor(rule.n ?? 10));
      const take = Math.min(count, stats.sorted.length);
      // ties with the last one that fits are in
      return rule.kind === "top" ? n >= stats.sorted[stats.sorted.length - take] : n <= stats.sorted[take - 1];
    }
    case "aboveAverage": return n !== null && n > stats.mean;
    case "belowAverage": return n !== null && n < stats.mean;
    case "formula": {
      try {
        return !!evalNode(parseExpression(rule.formula ?? "FALSE"), row as Record<string, never>);
      } catch {
        return false;
      }
    }
    default: return false;
  }
}

function barFor(rule: CellRule, v: Cell, stats: ColumnStats): CellStyle["bar"] | undefined {
  const n = asNumber(v);
  if (n === null || !rule.bar) return undefined;
  const lo = Math.min(0, stats.min), hi = Math.max(0, stats.max);
  const span = hi - lo || 1;
  const axis = (0 - lo) / span;
  const at = (n - lo) / span;
  return { from: Math.min(axis, at), to: Math.max(axis, at), negative: n < 0, color: n < 0 ? (rule.bar.negativeColor ?? "#dc2626") : rule.bar.color, gradient: !!rule.bar.gradient, axis, hideValue: !!rule.bar.hideValue };
}

function iconFor(rule: CellRule, v: Cell, stats: ColumnStats): CellStyle["icon"] | undefined {
  const n = asNumber(v);
  const set = ICON_SETS.find((s) => s.id === rule.icons?.set);
  if (n === null || !set || !rule.icons) return undefined;
  const icons = rule.icons.reverse ? [...set.icons].reverse() : set.icons;
  const k = icons.length;
  // the cut-offs from the best icon down: by default an even split (67% and 33% for three icons)
  const defaults = Array.from({ length: k - 1 }, (_, i) => Math.round(100 - ((i + 1) * 100) / k));
  const cuts = rule.icons.thresholds && rule.icons.thresholds.length === k - 1 ? rule.icons.thresholds : defaults;
  const type = rule.icons.thresholdType ?? "percent";
  const limits = cuts.map((c) => (type === "number" ? c : type === "percentile" ? percentile(stats.sorted, c / 100) : stats.min + ((stats.max - stats.min) * c) / 100));
  let at = limits.findIndex((limit) => n >= limit);
  if (at < 0) at = k - 1;
  return { glyph: icons[at].glyph, color: icons[at].color, only: !!rule.icons.iconOnly };
}

/** The style of every cell: `[row][column]`, in the order of the table's columns. Rules are read from the top; the first to set a thing keeps it. */
export function evaluateCellRules(rules: readonly CellRule[], table: RuleTable, now: Date = new Date()): CellStyle[][] {
  const rowCount = Math.max(0, ...table.columns.map((c) => c.values.length));
  const out: CellStyle[][] = Array.from({ length: rowCount }, () => table.columns.map(() => ({})));
  const stats = table.columns.map((c) => statsOf(c.values));
  const rowOf = (r: number): Record<string, Cell> => Object.fromEntries(table.columns.map((c) => [c.name, c.values[r]]));
  const stopped = out.map((row) => row.map(() => false));
  for (const rule of rules) {
    if (rule.disabled) continue;
    const targets = table.columns.map((c, i) => ({ c, i })).filter(({ c }) => !rule.columns || rule.columns.length === 0 || rule.columns.includes(c.name));
    for (let r = 0; r < rowCount; r++) {
      const row = rowOf(r);
      // a formula is true or false for the row; the other kinds are decided cell by cell
      const rowHolds = rule.kind === "formula" ? holds(rule, null, stats[0] ?? statsOf([]), now, row) : false;
      const cells = rule.kind === "formula" && rule.wholeRow ? table.columns.map((c, i) => ({ c, i })) : targets;
      for (const { c, i } of cells) {
        if (stopped[r][i]) continue;
        const v = c.values[r];
        let matched: boolean;
        if (rule.kind === "dataBar" || rule.kind === "iconSet") matched = asNumber(v) !== null;
        else if (rule.kind === "formula") matched = rowHolds;
        else matched = holds(rule, v, stats[i], now, row);
        if (!matched) continue;
        const style = out[r][i];
        if (rule.style) {
          if (style.background === undefined && rule.style.background) style.background = rule.style.background;
          if (style.color === undefined && rule.style.color) style.color = rule.style.color;
          if (style.bold === undefined && rule.style.bold !== undefined) style.bold = rule.style.bold;
        }
        if (rule.kind === "dataBar" && !style.bar) style.bar = barFor(rule, v, stats[i]);
        if (rule.kind === "iconSet" && !style.icon) style.icon = iconFor(rule, v, stats[i]);
        if (rule.stopIfTrue) stopped[r][i] = true;
      }
    }
  }
  return out;
}

/** The rows in the order that puts the cells of a column with a style first — those with this background, or this icon — and keeps the rest in their order (a sort by colour or by icon). */
export function orderByStyle(styles: readonly CellStyle[][], column: number, wanted: { background?: string; glyph?: string }): number[] {
  const matches = (s: CellStyle): boolean => (wanted.background !== undefined && s.background === wanted.background) || (wanted.glyph !== undefined && s.icon?.glyph === wanted.glyph);
  const first: number[] = [], rest: number[] = [];
  styles.forEach((row, r) => (matches(row[column] ?? {}) ? first : rest).push(r));
  return [...first, ...rest];
}

/** The rule list with a rule moved up or down (the first of the list has the highest precedence). */
export function moveRule(rules: readonly CellRule[], id: string, by: -1 | 1): CellRule[] {
  const at = rules.findIndex((r) => r.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= rules.length) return [...rules];
  const next = [...rules];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

/** A rule in a few words, for the list. */
export function describeRule(rule: CellRule): string {
  const where = rule.columns && rule.columns.length > 0 ? ` in ${rule.columns.join(", ")}` : "";
  const what: Record<CellRuleKind, string> = {
    equals: `equal to ${rule.value}`, notEquals: `not equal to ${rule.value}`, contains: `containing “${rule.value}”`, beginsWith: `beginning with “${rule.value}”`, endsWith: `ending with “${rule.value}”`,
    between: `between ${rule.value} and ${rule.value2}`, greater: `greater than ${rule.value}`, less: `less than ${rule.value}`, dateOccurring: `dates ${rule.occurring?.replace(/-/g, " ")}`,
    duplicate: "duplicate values", unique: "unique values", blank: "blank cells", notBlank: "cells that are not blank",
    top: `the top ${rule.n ?? 10}${rule.percent ? "%" : ""}`, bottom: `the bottom ${rule.n ?? 10}${rule.percent ? "%" : ""}`, aboveAverage: "above average", belowAverage: "below average",
    dataBar: `data bars (${rule.bar?.gradient ? "gradient" : "solid"})`, iconSet: `icons: ${rule.icons?.set ?? ""}`, formula: `where ${rule.formula}${rule.wholeRow ? " (whole row)" : ""}`,
  };
  return `${what[rule.kind]}${where}${rule.stopIfTrue ? ", then stop" : ""}`;
}
