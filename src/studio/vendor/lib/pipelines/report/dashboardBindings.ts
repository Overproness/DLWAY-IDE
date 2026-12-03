// What a saved dashboard needs from the dataset feeding it: every raw column its widgets, filters,
// parameters and calculated fields read. Checked BEFORE a refresh publishes new data, so a report is
// never refreshed onto data that would leave its visuals pointing at columns that no longer exist.
// Works on the dashboard's saved document alone — no rendering, no aggregation.

import { loadDashboardDocument, type DashboardDocument } from "@/lib/dashboard-store";
import { expressionFieldNames } from "@/lib/formula/engine";
import { ROWS_FIELD_ID } from "@/components/studio/dashboard/aggFns";
import type { DashboardWidget, Field } from "@/components/studio/dashboard/types";

export interface ColumnUse {
  column: string;
  /** Where the dashboard reads it, e.g. "page Sales · widget 2 (Rows)" — a few examples, not exhaustive. */
  usedBy: string[];
  /** True when a measure (an aggregated field) reads it, so it must hold numbers. */
  measure: boolean;
}

export interface DashboardFieldRefs {
  /** Widgets on any page that read the dataset. */
  widgetCount: number;
  columns: ColumnUse[];
}

const MAX_EXAMPLES = 3;

export function collectDashboardFieldRefs(doc: DashboardDocument, datasetId: string): DashboardFieldRefs {
  const uses = new Map<string, ColumnUse>();
  const calcs = doc.calculatedFields.filter((cf) => cf.datasetId === datasetId);
  const calcNames = new Set(calcs.map((cf) => cf.name));
  const listParams = new Map(doc.parameters.filter((p) => p.kind === "list").map((p) => [p.id, p.listValues ?? []]));

  const add = (column: string | undefined, where: string, measure = false) => {
    // "Number of rows" is the dashboard's own count of rows, not a column of the data, so there is nothing for the data to be missing.
    if (!column || column === ROWS_FIELD_ID || calcNames.has(column)) return;
    const use = uses.get(column) ?? { column, usedBy: [], measure: false };
    if (use.usedBy.length < MAX_EXAMPLES && !use.usedBy.includes(where)) use.usedBy.push(where);
    use.measure ||= measure;
    uses.set(column, use);
  };

  let widgetCount = 0;
  const widgetIds = new Set<string>();
  for (const page of doc.pages) {
    page.widgets.forEach((widget: DashboardWidget, index: number) => {
      if (widget.datasetId !== datasetId) return;
      widgetCount++;
      widgetIds.add(widget.id);
      const label = `page "${page.name}" · widget ${index + 1}`;
      for (const [role, fields] of Object.entries(widget.shelves) as [string, Field[]][]) {
        for (const field of fields) {
          if (field.calc) continue; // a calculated field: its own columns are checked through its expression
          if (field.paramId) {
            // The column is picked by a list parameter: every value the list offers must exist.
            for (const value of listParams.get(field.paramId) ?? []) add(value, `${label} (${role}, via a parameter)`, field.type === "measure");
            continue;
          }
          add(field.id || field.name, `${label} (${role})`, field.type === "measure");
        }
      }
    });
  }

  // Filters that apply to those widgets: all-page ones, the pages' own, and visual ones on their widgets.
  for (const filter of doc.globalFilters) {
    add(filter.field, "a filter on every page", filter.fieldType === "measure");
    add(filter.topNMeasure, "a top-N filter", true);
  }
  for (const page of doc.pages) {
    for (const filter of page.filterConditions) {
      if (filter.scope === "visual" && !(filter.widgetId && widgetIds.has(filter.widgetId))) continue;
      const where = filter.scope === "visual" ? `a filter on a widget of page "${page.name}"` : `a filter on page "${page.name}"`;
      add(filter.field, where, filter.fieldType === "measure");
      add(filter.topNMeasure, where, true);
    }
  }

  for (const calc of calcs) {
    for (const name of expressionFieldNames(calc.expression)) add(name, `calculated field "${calc.name}"`);
  }

  return { widgetCount, columns: [...uses.values()].sort((a, b) => a.column.localeCompare(b.column)) };
}

export interface FieldCheckColumn {
  name: string;
  /** "float64" | "int64" | "string" | … as the data engine reports it. */
  type: string;
}

export interface FieldCheck {
  ok: boolean;
  missing: ColumnUse[];
  /** Measures the new data holds as text. */
  notNumeric: ColumnUse[];
  checked: number;
}

const NUMERIC_TYPES = new Set(["float64", "int64", "float", "int", "number", "numeric", "double", "integer"]);

export function checkDashboardFields(refs: DashboardFieldRefs, columns: FieldCheckColumn[]): FieldCheck {
  const byName = new Map(columns.map((c) => [c.name, c]));
  const missing: ColumnUse[] = [];
  const notNumeric: ColumnUse[] = [];
  for (const use of refs.columns) {
    const column = byName.get(use.column);
    if (!column) missing.push(use);
    else if (use.measure && !NUMERIC_TYPES.has(column.type.toLowerCase())) notNumeric.push(use);
  }
  return { ok: missing.length === 0 && notNumeric.length === 0, missing, notNumeric, checked: refs.columns.length };
}

export function describeFieldProblems(check: FieldCheck): string {
  const parts: string[] = [];
  for (const use of check.missing) parts.push(`"${use.column}" is missing (read by ${use.usedBy.join("; ")})`);
  for (const use of check.notNumeric) parts.push(`"${use.column}" holds text but is used as a measure (${use.usedBy.join("; ")})`);
  return parts.join(". ");
}

/** Identifies the layout: which fields and settings the dashboard is made of, ignoring nothing —
 *  any edit to the saved document changes it, so a refresh can tell whether the layout moved on. */
export async function dashboardLayoutHash(doc: DashboardDocument): Promise<string> {
  const { hashBlob } = await import("@/lib/dataHub/storage/hash");
  const { stableStringify } = await import("@/lib/stableStringify");
  return hashBlob(new Blob([stableStringify(doc)], { type: "application/json" }));
}

/** The datasets the saved dashboard's widgets read, in the order they first appear. */
export function dashboardDatasetIds(projectId: string): string[] {
  const doc = loadDashboardDocument(projectId);
  if (!doc) return [];
  const ids: string[] = [];
  for (const page of doc.pages) for (const widget of page.widgets) if (widget.datasetId && !ids.includes(widget.datasetId)) ids.push(widget.datasetId);
  return ids;
}
