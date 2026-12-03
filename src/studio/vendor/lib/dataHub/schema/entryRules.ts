// lib/dataHub/schema/entryRules.ts
// Data validation at the moment a cell is typed, the way a spreadsheet does it: a list of choices in the cell (typed in, taken from another column, or depending on the value in another column of the
// row — a sub-category list by category), a whole number or a decimal in limits, a date, a time of day or a text length in limits, or a formula that must hold; with a message shown while the cell
// is edited and an alert when the value is refused — stop (it is not taken), warning (taken if you say so) or information (taken, with a note). The rules a dataset already has as constraints (a list,
// a range, a length) are entry rules too.
import { evalNode, parseExpression } from "@/lib/formula/engine";
import { dayNumber } from "@/components/studio/dashboard/chartGenerators/shared/dates";
import type { CellValue, DataFrame } from "@/lib/ml/preprocessing/types";
import type { Constraint } from "./constraints";

export type EntryOperator = "between" | "notBetween" | "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
export type AlertStyle = "stop" | "warning" | "information";

export interface EntryRule {
  id: string;
  column: string;
  kind: "list" | "number" | "date" | "time" | "length" | "custom";
  /** list: the choices typed in. */
  values?: string[];
  /** list: take the choices from the values another column of the table holds. */
  fromColumn?: string;
  /** list: the choices depend on the value in another column of the same row (parent value → choices). */
  dependsOn?: { column: string; map: Record<string, string[]> };
  ignoreCase?: boolean;
  /** number: only whole numbers. */
  whole?: boolean;
  operator?: EntryOperator;
  /** The limits: numbers, dates (2024-03-05) or times (09:30). */
  min?: string | number;
  max?: string | number;
  /** custom: a formula over the columns of the row ([qty] > 0), true when the value is allowed; the cell holds the value being typed. */
  formula?: string;
  /** An empty cell is always allowed (the default). */
  ignoreBlank?: boolean;
  /** Shown while the cell is being edited. */
  inputMessage?: { title?: string; message: string };
  /** What happens when the value is not allowed. The default is stop. */
  alert?: { style: AlertStyle; title?: string; message?: string };
}

const isBlank = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
const OPERATOR_WORDS: Record<EntryOperator, string> = { between: "between", notBetween: "not between", eq: "equal to", neq: "not equal to", gt: "more than", gte: "at least", lt: "less than", lte: "at most" };

function holds(op: EntryOperator, value: number, min: number, max: number | undefined): boolean {
  const hi = max ?? min;
  switch (op) {
    case "between": return value >= Math.min(min, hi) && value <= Math.max(min, hi);
    case "notBetween": return !(value >= Math.min(min, hi) && value <= Math.max(min, hi));
    case "eq": return value === min;
    case "neq": return value !== min;
    case "gt": return value > min;
    case "gte": return value >= min;
    case "lt": return value < min;
    case "lte": return value <= min;
  }
}

function minutesOf(v: unknown): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(String(v ?? ""));
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min + (m[3] ? Number(m[3]) / 60 : 0) : null;
}

/** The distinct values a column holds, in order of first appearance (the choices of a list taken from a column). */
export function columnChoices(df: DataFrame, column: string): string[] {
  const col = df.columns.find((c) => c.name === column);
  const seen = new Set<string>();
  for (const v of col?.values ?? []) if (!isBlank(v)) seen.add(String(v));
  return [...seen];
}

/** The map for a dependent list from the table itself: for each value of the parent column, the values the child column holds beside it. */
export function dependentMapFromTable(df: DataFrame, parent: string, child: string): Record<string, string[]> {
  const p = df.columns.find((c) => c.name === parent), c = df.columns.find((x) => x.name === child);
  const map: Record<string, string[]> = {};
  if (!p || !c) return map;
  for (let r = 0; r < df.rowCount; r++) {
    if (isBlank(p.values[r]) || isBlank(c.values[r])) continue;
    const key = String(p.values[r]);
    const list = (map[key] ??= []);
    if (!list.includes(String(c.values[r]))) list.push(String(c.values[r]));
  }
  return map;
}

/** The choices a list rule offers for a row: null when the rule is not a list. */
export function entryChoices(rule: EntryRule, row: Record<string, CellValue>, df?: DataFrame): string[] | null {
  if (rule.kind !== "list") return null;
  if (rule.dependsOn) return rule.dependsOn.map[String(row[rule.dependsOn.column] ?? "")] ?? [];
  if (rule.fromColumn && df) return columnChoices(df, rule.fromColumn);
  return rule.values ?? [];
}

/** What the rule asks, in words (used as the message when the rule gives none). */
export function describeEntry(rule: EntryRule): string {
  const limits = (): string => (rule.operator === "between" || rule.operator === "notBetween" ? `${OPERATOR_WORDS[rule.operator]} ${rule.min} and ${rule.max}` : `${OPERATOR_WORDS[rule.operator ?? "between"]} ${rule.min}`);
  switch (rule.kind) {
    case "list": return rule.dependsOn ? `${rule.column} must be one of the choices for the ${rule.dependsOn.column} in the row` : `${rule.column} must be one of the choices`;
    case "number": return `${rule.column} must be a ${rule.whole ? "whole number" : "number"} ${limits()}`;
    case "date": return `${rule.column} must be a date ${limits()}`;
    case "time": return `${rule.column} must be a time ${limits()}`;
    case "length": return `${rule.column} must be ${limits()} characters long`;
    case "custom": return `${rule.column} must satisfy ${rule.formula}`;
  }
}

export interface EntryCheck {
  ok: boolean;
  /** What to tell the person when it is not. */
  message: string;
  title?: string;
  style: AlertStyle;
}

/** Whether a value typed in a cell is allowed by one rule. `row` holds the other cells of the row; `df` the table, for a list taken from a column. */
export function checkEntry(rule: EntryRule, text: string, row: Record<string, CellValue>, df?: DataFrame): EntryCheck {
  const style = rule.alert?.style ?? "stop";
  const fail = (): EntryCheck => ({ ok: false, style, title: rule.alert?.title, message: rule.alert?.message?.trim() || `${describeEntry(rule)}.` });
  const pass: EntryCheck = { ok: true, style, message: "" };
  if (isBlank(text)) return rule.ignoreBlank === false ? fail() : pass;
  const value = text.trim();
  switch (rule.kind) {
    case "list": {
      const choices = entryChoices(rule, row, df) ?? [];
      return choices.some((c) => (rule.ignoreCase ? c.toLowerCase() === value.toLowerCase() : c === value)) ? pass : fail();
    }
    case "number": {
      const n = Number(value.replace(/,/g, ""));
      if (!Number.isFinite(n) || (rule.whole && !Number.isInteger(n))) return fail();
      return holds(rule.operator ?? "between", n, Number(rule.min), rule.max === undefined ? undefined : Number(rule.max)) ? pass : fail();
    }
    case "date": {
      const d = dayNumber(value), lo = dayNumber(rule.min), hi = rule.max === undefined ? undefined : dayNumber(rule.max);
      if (d === null || lo === null) return fail();
      return holds(rule.operator ?? "between", d, lo, hi ?? undefined) ? pass : fail();
    }
    case "time": {
      const t = minutesOf(value), lo = minutesOf(rule.min);
      if (t === null || lo === null) return fail();
      return holds(rule.operator ?? "between", t, lo, rule.max === undefined ? undefined : (minutesOf(rule.max) ?? undefined)) ? pass : fail();
    }
    case "length":
      return holds(rule.operator ?? "between", value.length, Number(rule.min), rule.max === undefined ? undefined : Number(rule.max)) ? pass : fail();
    case "custom": {
      try {
        const n = Number(value);
        const typed: CellValue = value !== "" && Number.isFinite(n) ? n : value;
        return evalNode(parseExpression(rule.formula ?? "TRUE"), { ...row, [rule.column]: typed }) ? pass : fail();
      } catch {
        return fail();
      }
    }
  }
}

export type EntryOutcome =
  /** Take the value. */
  | { action: "accept"; message: null }
  /** Take the value and tell the person (an information alert). */
  | { action: "inform"; message: string; title?: string }
  /** Ask first (a warning alert): take it only if they say yes. */
  | { action: "confirm"; message: string; title?: string }
  /** Do not take it (a stop alert). */
  | { action: "refuse"; message: string; title?: string };

/** What to do with a value typed in a cell, given all the rules of its column. The strictest alert among the rules it breaks decides. */
export function decideEntry(rules: readonly EntryRule[], column: string, text: string, row: Record<string, CellValue>, df?: DataFrame): EntryOutcome {
  const broken = rules.filter((r) => r.column === column).map((r) => checkEntry(r, text, row, df)).filter((c) => !c.ok);
  if (broken.length === 0) return { action: "accept", message: null };
  const pick = (style: AlertStyle) => broken.find((b) => b.style === style);
  const stop = pick("stop");
  if (stop) return { action: "refuse", message: stop.message, title: stop.title };
  const warning = pick("warning");
  if (warning) return { action: "confirm", message: `${warning.message} Keep it anyway?`, title: warning.title };
  const info = pick("information")!;
  return { action: "inform", message: info.message, title: info.title };
}

/** The message to show while a cell of the column is edited, from its rules. */
export function inputMessageFor(rules: readonly EntryRule[], column: string): { title?: string; message: string } | null {
  return rules.find((r) => r.column === column && r.inputMessage?.message)?.inputMessage ?? null;
}

/** The rules a dataset's constraints make at entry: a list, a range and a length. A constraint of a lesser severity is a warning (a warning) or information. */
export function entryRulesFromConstraints(constraints: readonly Constraint[]): EntryRule[] {
  const out: EntryRule[] = [];
  for (const c of constraints) {
    const style: AlertStyle = c.severity === "warn" ? "warning" : c.severity === "info" ? "information" : "stop";
    if (c.kind === "in-list") out.push({ id: c.id, column: c.column, kind: "list", values: c.values, ignoreCase: c.ignoreCase, alert: { style } });
    else if (c.kind === "range") out.push({ id: c.id, column: c.column, kind: "number", operator: c.min != null && c.max != null ? "between" : c.min != null ? "gte" : "lte", min: c.min ?? c.max, max: c.max, alert: { style } });
    else if (c.kind === "length") out.push({ id: c.id, column: c.column, kind: "length", operator: c.min != null && c.max != null ? "between" : c.min != null ? "gte" : "lte", min: c.min ?? c.max, max: c.max, alert: { style } });
  }
  return out;
}
