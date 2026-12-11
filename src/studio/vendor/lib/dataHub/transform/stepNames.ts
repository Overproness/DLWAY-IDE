// What to call a step: a sentence about what it does ("Changed type: TotalCharges → Decimal number") instead of the tool's internal name
// ("cast-type", "Format Column"). Built from the step's own settings, so the Applied steps list reads like a history of what was done to the
// data. A step the person named themselves keeps that name; a step with nothing chosen yet falls back to the tool's name. Dependency-free.

import { typeLabel } from "../../ml/preprocessing/castAnalysis";
import { castSpecsOf } from "../../ml/preprocessing/castSpecs";
import type { PipelineStep } from "../../ml/preprocessing/types";

const OPERATOR_TEXT: Record<string, string> = {
  eq: "=",
  neq: "≠",
  gt: ">",
  lt: "<",
  gte: "≥",
  lte: "≤",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  is_null: "is empty",
  is_not_null: "is not empty",
  in_list: "is one of",
  between: "is between",
  top_n: "is in the top",
  bottom_n: "is in the bottom",
  above_average: "is above average",
  below_average: "is below average",
  date_before: "is before",
  date_after: "is after",
  date_between: "is between",
};

const FORMAT_TEXT: Record<string, string> = {
  number: "a number",
  currency: "currency",
  percentage: "a percentage",
  scientific: "scientific notation",
  date: "a date",
  time: "a time",
  datetime: "a date and time",
  boolean: "true / false",
  text: "plain",
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v !== "") : []);
const list = (names: string[], max = 2): string => (names.length <= max ? names.join(", ") : `${names.slice(0, max).join(", ")} and ${names.length - max} more`);
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** A sentence for what the step does, or null when its settings don't say yet (nothing chosen) or it has no sentence of its own. */
export function describeStep(step: Pick<PipelineStep, "transformId" | "params">): string | null {
  const p = step.params as Record<string, unknown>;
  switch (step.transformId) {
    case "rename-column": {
      const renames = (Array.isArray(p.renames) ? p.renames : []).filter((r): r is { oldName: string; newName: string } => !!r && typeof r === "object" && !!(r as { oldName?: string }).oldName && !!(r as { newName?: string }).newName);
      if (renames.length === 0) return null;
      return renames.length === 1 ? `Renamed ${renames[0].oldName} → ${renames[0].newName}` : `Renamed ${count(renames.length, "column")}`;
    }
    case "cast-type": {
      const specs = Object.entries(castSpecsOf(p.columns));
      if (specs.length === 0) return null;
      return specs.length === 1 ? `Changed type: ${specs[0][0]} → ${typeLabel(specs[0][1].targetType)}` : `Changed the type of ${count(specs.length, "column")}`;
    }
    case "column-select": {
      if (p.by === "type" || p.by === "pattern") {
        const what = p.by === "type" ? strings(p.types).join(", ") + " columns" : `columns matching ${String(p.pattern ?? "")}`;
        return p.action === "keep" ? `Kept ${what}` : `Removed ${what}`;
      }
      const columns = strings(p.columns);
      if (columns.length === 0) return null;
      return p.action === "keep" ? `Kept ${count(columns.length, "column")}: ${list(columns)}` : `Removed ${columns.length === 1 ? `column ${columns[0]}` : count(columns.length, "column")}`;
    }
    case "reorder-columns":
      return strings(p.orderedColumns).length > 0 ? "Reordered columns" : null;
    case "filter-rows": {
      const conditions = (Array.isArray(p.conditions) ? p.conditions : []).filter((c): c is { column: string; operator: string; value?: string; valueTo?: string } => !!c && typeof c === "object" && !!(c as { column?: string }).column);
      if (conditions.length === 0) return null;
      const verb = p.action === "remove" ? "Removed rows" : "Filtered rows";
      if (conditions.length > 1) return `${verb} (${count(conditions.length, "condition")})`;
      const c = conditions[0] as (typeof conditions)[number] & { values?: string[]; includeBlank?: boolean };
      if ((c.operator === "in_list" || c.operator === "not_in_list") && Array.isArray(c.values)) {
        const shown = list(c.values.map((v) => (v === "" ? "(blank)" : v)));
        return `${verb}: ${c.column} ${c.operator === "in_list" ? "is" : "is not"} ${c.values.length === 1 ? "" : "one of "}${shown}${c.includeBlank ? " or blank" : ""}`;
      }
      if (c.operator === "date_in" && Array.isArray(c.values)) {
        const shown = list(c.values);
        return `${verb}: ${c.column} is in ${shown}`;
      }
      const operator = OPERATOR_TEXT[c.operator] ?? c.operator;
      const noValue = c.operator === "is_null" || c.operator === "is_not_null" || c.operator === "above_average" || c.operator === "below_average";
      const between = c.operator === "between" || c.operator === "date_between";
      return `${verb}: ${c.column} ${operator}${noValue ? "" : ` ${between ? `${c.value ?? ""} and ${c.valueTo ?? ""}` : (c.value ?? "")}`}`.trim();
    }
    case "sort-rows": {
      const keys = (Array.isArray(p.columns) ? p.columns : []).filter((k): k is { column: string; direction?: string } => !!k && typeof k === "object" && !!(k as { column?: string }).column);
      if (keys.length === 0) return null;
      return `Sorted by ${keys[0].column} ${keys[0].direction === "desc" ? "↓" : "↑"}${keys.length > 1 ? ` and ${keys.length - 1} more` : ""}`;
    }
    case "deduplicate-rows": {
      const columns = strings(p.columns);
      return columns.length === 0 ? "Removed duplicate rows" : `Removed duplicates by ${list(columns)}`;
    }
    case "drop-missing-rows": {
      const columns = strings(p.columns);
      return columns.length === 0 ? "Removed rows with missing values" : `Removed rows with missing ${list(columns)}`;
    }
    case "drop-empty-records":
      return "Removed empty rows";
    case "format-column":
      return typeof p.column === "string" && p.column ? `Formatted ${p.column} as ${FORMAT_TEXT[String(p.formatKind ?? "number")] ?? String(p.formatKind)}` : null;
    case "trim-whitespace": {
      const columns = strings(p.columns);
      return columns.length === 0 ? "Trimmed spaces from text" : `Trimmed spaces in ${list(columns)}`;
    }
    case "normalize-case": {
      const columns = strings(p.columns);
      const to = p.to === "uppercase" ? "UPPER CASE" : p.to === "lowercase" ? "lower case" : "Title Case";
      return columns.length === 0 ? `Changed text to ${to}` : `Changed ${list(columns)} to ${to}`;
    }
    case "aggregate-group-by": {
      const columns = strings(p.groupByColumns);
      if (columns.length === 0) return null;
      return p.keepAllRows === true ? `Added group results by ${list(columns)}` : `Grouped by ${list(columns)}`;
    }
    case "derive-column":
      return typeof p.outputName === "string" && p.outputName ? `Added column ${p.outputName}` : null;
    case "split-column":
      return typeof p.column === "string" && p.column ? `Split ${p.column}` : null;
    case "merge-columns": {
      const columns = strings(p.columns);
      return columns.length < 2 ? null : `Merged ${list(columns)}${typeof p.resultColumnName === "string" && p.resultColumnName ? ` into ${p.resultColumnName}` : ""}`;
    }
    case "standardize-values": {
      const mappings = Array.isArray(p.mappings) ? p.mappings.length : 0;
      return typeof p.column === "string" && p.column && mappings > 0 ? `Replaced values in ${p.column} (${count(mappings, "group")})` : null;
    }
    case "keep-rows": {
      const part = String(p.part ?? "top");
      const n = Number(p.count ?? 0);
      const what = part === "top" ? `the first ${count(n, "row")}` : part === "bottom" ? `the last ${count(n, "row")}` : part === "range" ? `${count(n, "row")} from row ${p.start ?? 0}` : `every other group of ${count(n, "row")}`;
      return `${p.action === "remove" ? "Removed" : "Kept"} ${what}`;
    }
    case "keep-duplicates":
      return strings(p.columns).length > 0 ? `Kept rows that repeat in ${list(strings(p.columns))}` : "Kept rows that appear more than once";
    case "reverse-rows":
      return "Reversed the rows";
    case "count-rows":
      return "Counted the rows";
    case "find-replace":
      return p.find ? `Replaced “${String(p.find)}” with “${String(p.replaceWith ?? "")}”` : null;
    case "round-numbers":
      return `Rounded to ${count(Number(p.decimals ?? 0), "decimal place")}`;
    case "column-math": {
      const columns = strings(p.columns);
      if (columns.length === 0) return null;
      const verb: Record<string, string> = { add: "Added", subtract: "Subtracted", multiply: "Multiplied", divide: "Divided", power: "Raised", modulo: "Took the remainder of", "percent-of": "Worked out the percentage of", abs: "Took the absolute value of", negate: "Changed the sign of", sqrt: "Took the square root of" };
      return `${verb[String(p.operation ?? "multiply")] ?? "Calculated"} ${list(columns)}`;
    }
    case "transpose":
      return "Transposed the table";
    case "demote-header":
      return "Moved the headers into the first row";
    case "conditional-column":
      return p.outputName ? `Added conditional column ${String(p.outputName)}` : null;
    case "index-column":
      return `Added an index column${p.outputName ? ` ${String(p.outputName)}` : ""}`;
    case "duplicate-column": {
      const column = Array.isArray(p.column) ? String(p.column[0] ?? "") : String(p.column ?? "");
      return column ? `Duplicated ${column}` : null;
    }
    case "date-difference": {
      const column = Array.isArray(p.startColumn) ? String(p.startColumn[0] ?? "") : String(p.startColumn ?? "");
      return column ? `Counted ${String(p.unit ?? "day")}s from ${column}` : null;
    }
    case "rank-column": {
      const column = Array.isArray(p.column) ? String(p.column[0] ?? "") : String(p.column ?? "");
      return column ? `Ranked by ${column}` : null;
    }
    case "running-total": {
      const column = Array.isArray(p.column) ? String(p.column[0] ?? "") : String(p.column ?? "");
      return column ? `Running total of ${column}` : null;
    }
    case "percent-of-total": {
      const column = Array.isArray(p.column) ? String(p.column[0] ?? "") : String(p.column ?? "");
      return column ? `Share of the total of ${column}` : null;
    }
    case "edit-cells": {
      const edits = Array.isArray(p.edits) ? p.edits.length : 0;
      return edits === 0 ? null : edits === 1 ? "Edited 1 cell" : `Edited ${edits} cells`;
    }
    case "add-rows": {
      const rows = Array.isArray(p.rows) ? p.rows.length : 0;
      return rows === 0 ? null : rows === 1 ? "Added 1 row" : `Added ${rows} rows`;
    }
    case "join":
      return "Joined with another table";
    case "union":
      return "Appended another table";
    default:
      return null;
  }
}

/** The columns a step's settings name. Empty when none are chosen (which, for some tools, means all of them). */
export function stepColumns(params: Record<string, unknown>): string[] {
  const named = (value: unknown): string[] => {
    if (typeof value === "string") return value ? [value] : [];
    if (Array.isArray(value)) return value.flatMap((v) => (typeof v === "string" ? named(v) : v && typeof v === "object" ? named((v as { column?: unknown }).column) : []));
    return value && typeof value === "object" ? Object.keys(value) : [];
  };
  for (const key of ["columnStrategies", "columns", "column", "groupByColumns", "targetColumn"]) {
    const found = named(params[key]);
    if (found.length > 0) return found;
  }
  return [];
}

/** The name shown for a step: the one the person gave it, else a sentence about what it does, else the tool's own name and its columns. */
export function stepTitle(step: Pick<PipelineStep, "transformId" | "params" | "label">, toolName?: string): string {
  const named = step.label ?? describeStep(step);
  if (named) return named;
  const columns = stepColumns(step.params as Record<string, unknown>);
  const tool = toolName ?? step.transformId;
  return columns.length > 0 ? `${tool} (${list(columns)})` : tool;
}
