// dashboard/calculatedItems.ts
// Calculated items, as in an Excel pivot: a new member of a field worked out from the other members — "Americas" = [East] + [West] on a Region field, "Growth" = [2024] / [2023] - 1 on a year. The
// formula reads the numbers the visual shows for the items (so it works on whatever each value field is summing or averaging), item names go in brackets, and an item may use the ones above it.
// An item on the Columns field becomes one more row; an item on the Color field becomes one more series.
import { evalNode, expressionFieldNames, parseExpression } from "@/lib/formula/engine";
import type { DashboardWidget, Field } from "./types";
import type { WidgetChartResult } from "./chartData";

export interface CalculatedItem {
  id: string;
  name: string;
  /** In the formula language: `[East] + [West]`. The names are items of the same field, or items made before this one. */
  formula: string;
}


const number = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Whether a formula can be read, and which items of the field it names that are not there. */
export function checkItem(item: Pick<CalculatedItem, "name" | "formula">, known: readonly string[]): string | null {
  if (item.name.trim() === "") return "The item has no name.";
  if (known.includes(item.name)) return `${item.name} is already an item of this field.`;
  try {
    parseExpression(item.formula);
  } catch (e) {
    return `${item.name}: ${e instanceof Error ? e.message : String(e)}`;
  }
  const missing = expressionFieldNames(item.formula).filter((n) => !known.includes(n));
  return missing.length > 0 ? `${item.name} names ${missing.map((m) => `[${m}]`).join(", ")}, which ${missing.length === 1 ? "is" : "are"} not an item of this field.` : null;
}

/** The visual with its calculated items added; the ones that could not be worked out are left out and said in `itemProblems`. */
export function withCalculatedItems(result: WidgetChartResult, widget: DashboardWidget): WidgetChartResult {
  const onRows = widget.shelves.columns.find((f): f is Field => f.type === "dimension");
  const onSeries = widget.shelves.color[0]?.type === "dimension" ? widget.shelves.color[0] : undefined;
  const items = (onSeries?.calculatedItems?.length ? onSeries : onRows)?.calculatedItems ?? [];
  if (items.length === 0 || !result.hasConfig || result.chartData.some((r) => "__depth" in r)) return result;
  const problems: string[] = [];

  // the field is on the Color well when the visual has one: its items are the series
  if (onSeries?.calculatedItems?.length) {
    const rows = result.chartData.map((r) => ({ ...r }));
    const keys = [...result.measureKeys];
    for (const item of items) {
      const problem = checkItem(item, keys);
      if (problem) { problems.push(problem); continue; }
      const ast = parseExpression(item.formula);
      for (const row of rows) {
        const ctx: Record<string, unknown> = {};
        for (const k of keys) ctx[k] = number(row[k]) ?? undefined;
        const value = number(evalNode(ast, ctx));
        row[item.name] = value === null ? Number.NaN : value;
      }
      keys.push(item.name);
    }
    return { ...result, chartData: rows, measureKeys: keys, ...(problems.length > 0 ? { itemProblems: problems } : {}) };
  }

  const rows = [...result.chartData];
  const names = rows.map((r) => String(r.name));
  for (const item of items) {
    const problem = checkItem(item, names);
    if (problem) { problems.push(problem); continue; }
    const ast = parseExpression(item.formula);
    const row: WidgetChartResult["chartData"][number] = { name: item.name };
    for (const key of result.measureKeys) {
      const ctx: Record<string, unknown> = {};
      for (const r of rows) ctx[String(r.name)] = number(r[key]) ?? undefined;
      const value = number(evalNode(ast, ctx));
      row[key] = value === null ? Number.NaN : value;
    }
    rows.push(row);
    names.push(item.name);
  }
  return { ...result, chartData: rows, ...(problems.length > 0 ? { itemProblems: problems } : {}) };
}
