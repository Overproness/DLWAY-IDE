// dashboard/aiSplit.ts
// A decomposition tree whose "AI split" chooses the field to split by at each level: among the fields left, the one that explains most of the variation of the measure on the rows that remain
// after the levels above it. The chosen order replaces the order of the fields on the shelf, so the rest of the dashboard (drill path, picks, filters) reads the same fields the tree shows.
import { decompositionTree, scoreSplits, type InsightField } from "@/lib/assist/insights";
import type { DashboardWidget } from "./types";

type Row = Record<string, unknown>;

/** The dimensions on Columns in the order the AI split would split by them, following the values the visual is drilled into. */
export function aiSplitOrder(rows: readonly Row[], dimensions: readonly string[], measure: string, drillPath: readonly string[] = []): string[] {
  const order: string[] = [];
  let remaining = [...dimensions];
  let current = rows;
  for (let level = 0; remaining.length > 0; level++) {
    const best = scoreSplits(current, measure, remaining)[0]?.field ?? remaining[0];
    order.push(best);
    remaining = remaining.filter((d) => d !== best);
    if (level < drillPath.length) current = current.filter((r) => String(r[best] ?? "(blank)") === drillPath[level]);
  }
  return order;
}

/** The widget with the dimensions on Columns in the AI split's order, when it is a decomposition tree set to split by itself and has more than one field to choose between. */
export function withAiSplit(widget: DashboardWidget, rows: readonly Row[] | undefined): DashboardWidget {
  if (widget.chartType !== "decomposition-tree" || !widget.marks.aiSplit || !rows) return widget;
  const dims = widget.shelves.columns.filter((f) => f.type === "dimension");
  const measure = widget.shelves.rows.find((f) => f.type === "measure")?.id ?? widget.shelves.columns.find((f) => f.type === "measure")?.id;
  if (dims.length < 2 || !measure) return widget;
  const order = aiSplitOrder(rows, dims.map((d) => d.id), measure, widget.drillPath);
  if (order.every((id, i) => id === dims[i].id)) return widget;
  const byId = new Map(dims.map((d) => [d.id, d]));
  let next = 0;
  const columns = widget.shelves.columns.map((f) => (f.type === "dimension" ? byId.get(order[next++])! : f));
  return { ...widget, shelves: { ...widget.shelves, columns } };
}

export { decompositionTree };
export type { InsightField };
