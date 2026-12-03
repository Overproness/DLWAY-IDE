// dashboard/parameters.ts
// The values a person sets on a dashboard — a number (whole or not), a pick from a list (typed in, or taken from a field of a dataset), a piece of text, true or false, a date,
// a date and time, a set of members — as plain functions: what each kind is, how a value is kept inside what it allows, what a formula sees, a default taken from a calculation,
// and how a title reads it. The panel (ParametersPanel.tsx) and the data layer (chartData.ts) both use these.
import { evaluateMeasure, parseExpression } from "@/lib/formula/engine";
import { dayNumber } from "./chartGenerators/shared/dates";
import { getDistinctValues } from "./filterEngine";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import type { DashboardParameter, DashboardWidget } from "./types";

export type ParameterKind = DashboardParameter["kind"];

export const PARAMETER_KINDS: { id: ParameterKind; label: string; hint: string }[] = [
  { id: "number", label: "Number", hint: "A slider between two numbers, in steps" },
  { id: "list", label: "List", hint: "One pick from a list you type or take from a field" },
  { id: "text", label: "Text", hint: "A piece of text" },
  { id: "boolean", label: "True / false", hint: "A switch" },
  { id: "date", label: "Date", hint: "A day" },
  { id: "datetime", label: "Date and time", hint: "A day and a time" },
  { id: "set", label: "Set", hint: "A group of members that clicking marks builds" },
];

/** The formats a list item can be given, for a list that swaps the measure of a visual: the item's own (the measure's) or one chosen here. */
export const ITEM_FORMATS: { id: string; label: string; spec: ColumnFormatSpec | null }[] = [
  { id: "own", label: "The measure’s own", spec: null },
  { id: "number", label: "Number (1,234)", spec: { kind: "number", decimalPlaces: 0, thousandsSeparator: true } },
  { id: "decimal", label: "Number, 2 decimals (1,234.56)", spec: { kind: "number", decimalPlaces: 2, thousandsSeparator: true } },
  { id: "currency", label: "Currency ($1,234)", spec: { kind: "currency", currencySymbol: "$", decimalPlaces: 0, thousandsSeparator: true } },
  { id: "percent", label: "Percentage (12.5%)", spec: { kind: "percentage", decimalPlaces: 1, percentageStored: "fraction" } },
  { id: "compact", label: "Compact (1.2M)", spec: { kind: "number", units: "auto", decimalPlaces: 1 } },
];

/** Which of the formats the item has now ("own" when it has none). */
export const itemFormatId = (p: Pick<DashboardParameter, "itemFormats">, item: string): string => ITEM_FORMATS.find((f) => f.spec && JSON.stringify(f.spec) === JSON.stringify(p.itemFormats?.[item]))?.id ?? (p.itemFormats?.[item] ? "custom" : "own");

/** The parameter with the format an item is given (or none, for "own"). */
export function withItemFormat(p: DashboardParameter, item: string, formatId: string): DashboardParameter {
  const spec = ITEM_FORMATS.find((f) => f.id === formatId)?.spec ?? null;
  const next = { ...(p.itemFormats ?? {}) };
  if (spec) next[item] = spec;
  else delete next[item];
  return { ...p, itemFormats: Object.keys(next).length > 0 ? next : undefined };
}

/** The number format a visual takes from the list that swaps its measure: the format of the item that is picked now — formatting that follows the choice (Sales as currency, then Margin as a percentage). Null when no list swaps the measure or the item has none. */
export function formatOfSwitchedMeasure(widget: Pick<DashboardWidget, "shelves">, parameters: readonly DashboardParameter[]): ColumnFormatSpec | null {
  const bound = [...widget.shelves.rows, ...widget.shelves.columns].find((f) => f.type === "measure" && f.paramId);
  const parameter = bound ? parameters.find((p) => p.id === bound.paramId) : undefined;
  return (parameter && parameter.kind === "list" ? parameter.itemFormats?.[String(parameter.currentValue)] : undefined) ?? null;
}

/** The unit separator, which joins the members of a set when a formula reads it (INSET splits on it). */
export const SET_SEPARATOR = "\u001f";

/** A date (or date and time) as the milliseconds since 1970 in UTC, as a dataset's date column holds one. Text such as 2024-03-05 or 2024-03-05T10:30 is read; null when it is no date. */
export function dateToMillis(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const text = String(raw ?? "").trim();
  if (text === "") return null;
  const time = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})/.exec(text);
  if (time) return Date.UTC(Number(time[1]), Number(time[2]) - 1, Number(time[3]), Number(time[4]), Number(time[5]));
  const day = dayNumber(text);
  return day === null ? null : day * 864e5;
}

/** A value kept to what its parameter allows: a whole number rounded, a number held between the ends of its range and on its steps, a date read from text, true or false as 1 or 0. */
export function coerceParameterValue(p: Pick<DashboardParameter, "kind" | "numberRange" | "integer" | "listValues">, raw: unknown): number | string {
  switch (p.kind) {
    case "number": {
      let n = Number(raw);
      if (!Number.isFinite(n)) n = p.numberRange?.min ?? 0;
      if (p.integer) n = Math.round(n);
      const range = p.numberRange;
      return range ? Math.min(range.max, Math.max(range.min, n)) : n;
    }
    case "boolean":
      return raw === true || raw === 1 || raw === "1" || String(raw).toLowerCase() === "true" ? 1 : 0;
    case "date":
    case "datetime": {
      const ms = dateToMillis(raw);
      if (ms === null) return 0;
      return p.kind === "date" ? Math.floor(ms / 864e5) * 864e5 : ms;
    }
    case "list": {
      const text = String(raw ?? "");
      return (p.listValues ?? []).includes(text) ? text : (p.listValues ?? [])[0] ?? text;
    }
    default:
      return String(raw ?? "");
  }
}

/** What a formula sees of a parameter: a number as that number, a list or text as its text, true or false as 1 or 0, a date as its milliseconds, a set as its members joined for INSET. */
export function parameterConstant(p: DashboardParameter): number | string {
  switch (p.kind) {
    case "number":
    case "boolean":
    case "date":
    case "datetime":
      return Number(p.currentValue);
    case "set":
      return (p.members ?? []).join(SET_SEPARATOR);
    default:
      return String(p.currentValue);
  }
}

/** How a title reads a parameter: a date as 2024-03-05, true or false as Yes or No, a set as its members. */
export function describeParameterValue(p: DashboardParameter): string {
  switch (p.kind) {
    case "boolean":
      return Number(p.currentValue) ? "Yes" : "No";
    case "date":
      return new Date(Number(p.currentValue)).toISOString().slice(0, 10);
    case "datetime":
      return new Date(Number(p.currentValue)).toISOString().slice(0, 16).replace("T", " ");
    case "set":
      return (p.members ?? []).join(", ");
    default:
      return String(p.currentValue);
  }
}

/** A parameter's value worked out from a calculation over a dataset's rows — the largest order, the latest date, today's year — or null when the calculation cannot be worked out. */
export function evaluateParameterDefault(p: DashboardParameter, records: readonly Record<string, unknown>[]): number | string | null {
  const source = p.defaultExpression?.expression?.trim();
  if (!source) return null;
  try {
    const rows = records as Record<string, unknown>[];
    const value = evaluateMeasure(parseExpression(source), rows);
    if (value === null || value === undefined) return null;
    return coerceParameterValue(p, value);
  } catch {
    return null;
  }
}

/** The parameters with every list that is taken from a field refreshed from the data: the values the field has now, the current pick kept when it is still there. `recordsOf` finds a dataset's rows. */
export function refreshListParameters(parameters: DashboardParameter[], recordsOf: (datasetId: string) => readonly Record<string, unknown>[] | undefined): DashboardParameter[] {
  let changed = false;
  const next = parameters.map((p) => {
    if (p.kind !== "list" || !p.listFromField) return p;
    const records = recordsOf(p.listFromField.datasetId);
    if (!records) return p;
    const values = getDistinctValues(records as Record<string, unknown>[], p.listFromField.field, 500).map(String).filter((v) => v !== "").sort((a, b) => a.localeCompare(b));
    const same = values.length === (p.listValues ?? []).length && values.every((v, i) => v === (p.listValues ?? [])[i]);
    if (same) return p;
    changed = true;
    const keep = values.includes(String(p.currentValue));
    return { ...p, listValues: values, currentValue: keep ? p.currentValue : (values[0] ?? "") };
  });
  return changed ? next : parameters;
}

/** A new parameter of a kind, with the value it starts at. */
export function newParameter(kind: ParameterKind, name: string, options: Partial<DashboardParameter> = {}): Omit<DashboardParameter, "id"> {
  const base: Omit<DashboardParameter, "id"> = { name: name.trim(), kind, currentValue: "" , ...options };
  if (kind === "number") {
    const range = options.numberRange ?? { min: 0, max: 100, step: 1 };
    return { ...base, numberRange: range, currentValue: coerceParameterValue({ ...base, numberRange: range }, options.currentValue ?? range.min) };
  }
  if (kind === "list") {
    const values = options.listValues ?? [];
    return { ...base, listValues: values, currentValue: options.currentValue ?? values[0] ?? "" };
  }
  if (kind === "boolean") return { ...base, currentValue: coerceParameterValue(base, options.currentValue ?? 0) };
  if (kind === "date" || kind === "datetime") return { ...base, currentValue: coerceParameterValue(base, options.currentValue ?? Date.now()) };
  if (kind === "set") return { ...base, members: options.members ?? [], currentValue: "" };
  return { ...base, currentValue: String(options.currentValue ?? "") };
}
