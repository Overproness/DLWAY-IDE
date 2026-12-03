// dashboard/usedFields.ts
// Which columns of each dataset a dashboard really uses: the fields on the shelves of its visuals (slicers included), the fields its filters read, the columns its calculated fields are written from (and the calculated
// fields those use), the field a list parameter takes its values from, and the fields a drill-through page is entered by. The rest are unused: the field list can leave them out of sight, and an extract can be made
// without them — a smaller table to load and keep.
import { expressionFieldNames } from "@/lib/formula/engine";
import { ROWS_FIELD_ID } from "./aggFns";
import { calculatedFieldColumnId } from "./calculatedFields";
import { parseGroupedFieldId } from "./fieldGrouping";
import type { CalculatedField, DashboardPage, DashboardParameter, Field, FilterCondition, ShelfState } from "./types";

type Used = Map<string, Set<string>>;

const SHELVES: (keyof ShelfState)[] = ["columns", "rows", "color", "size", "shape", "detail", "tooltip", "playAxis"];

/** The columns an expression reads, following calculated fields it names. */
function columnsOf(expression: string, calculated: readonly CalculatedField[], seen: Set<string>): string[] {
  const out: string[] = [];
  for (const name of expressionFieldNames(expression)) {
    const calc = calculated.find((c) => c.name === name);
    if (calc) {
      if (seen.has(calc.id)) continue;
      seen.add(calc.id);
      out.push(...columnsOf(calc.expression, calculated, seen));
    } else {
      out.push(name);
    }
  }
  return out;
}

function columnsOfField(field: Field, calculated: readonly CalculatedField[]): string[] {
  if (field.id === ROWS_FIELD_ID) return [];
  const calc = calculated.find((c) => calculatedFieldColumnId(c.id) === field.id);
  if (calc) return columnsOf(calc.expression, calculated, new Set([calc.id]));
  return [parseGroupedFieldId(field.id)?.field ?? field.id];
}

const add = (used: Used, datasetId: string | null | undefined, column: string | null | undefined): void => {
  if (!datasetId || !column) return;
  let set = used.get(datasetId);
  if (!set) used.set(datasetId, (set = new Set()));
  set.add(column);
};

function conditionColumns(c: FilterCondition, calculated: readonly CalculatedField[]): string[] {
  const base = parseGroupedFieldId(c.field)?.field ?? c.field;
  const calc = calculated.find((x) => calculatedFieldColumnId(x.id) === base);
  const own = calc ? columnsOf(calc.expression, calculated, new Set([calc.id])) : [base];
  return [...own, ...(c.otherField ? [c.otherField] : []), ...(c.topNMeasure ? [c.topNMeasure] : [])];
}

/** For each dataset the dashboard reads, the columns something in the dashboard uses. */
export function fieldsInUse(pages: readonly DashboardPage[], globalFilters: readonly FilterCondition[], calculated: readonly CalculatedField[], parameters: readonly DashboardParameter[] = []): Used {
  const used: Used = new Map();
  for (const page of pages) {
    const datasets = [...new Set(page.widgets.map((w) => w.datasetId).filter((id): id is string => !!id))];
    for (const widget of page.widgets) {
      for (const shelf of SHELVES) for (const field of widget.shelves[shelf] ?? []) for (const column of columnsOfField(field, calculated)) add(used, widget.datasetId, column);
    }
    // a filter reads the columns of the visuals it reaches: a filter of a visual, the visuals picked, a dataset, or the whole page
    const widgetsById = new Map(page.widgets.map((w) => [w.id, w]));
    for (const c of page.filterConditions) {
      const targets = c.scope === "visual" && c.widgetId ? [widgetsById.get(c.widgetId)?.datasetId] : c.scope === "visuals" ? (c.widgetIds ?? []).map((id) => widgetsById.get(id)?.datasetId) : c.scope === "dataset" ? [c.datasetId] : datasets;
      for (const column of conditionColumns(c, calculated)) for (const d of targets) add(used, d, column);
    }
    for (const field of page.drillthroughFields ?? []) for (const d of datasets) add(used, d, field);
  }
  const everyDataset = [...new Set(pages.flatMap((p) => p.widgets.map((w) => w.datasetId)).filter((id): id is string => !!id))];
  for (const c of globalFilters) for (const column of conditionColumns(c, calculated)) for (const d of c.scope === "dataset" ? [c.datasetId] : everyDataset) add(used, d, column);
  for (const p of parameters) if (p.listFromField) add(used, p.listFromField.datasetId, p.listFromField.field);
  return used;
}

/** The columns of a dataset that nothing uses. */
export function unusedColumns(headers: readonly string[], used: ReadonlySet<string> | undefined): string[] {
  return headers.filter((h) => !used?.has(h));
}

export interface ExtractPlan {
  keep: string[];
  drop: string[];
  /** Roughly how much of the table's cells the extract keeps, from the columns alone (a column counts as much as another). */
  keptShare: number;
}

/** The columns of an extract: the ones in use, plus any the person wants to keep anyway (a key, an id). */
export function extractPlan(headers: readonly string[], used: ReadonlySet<string> | undefined, alsoKeep: readonly string[] = []): ExtractPlan {
  const keepSet = new Set([...(used ?? []), ...alsoKeep]);
  const keep = headers.filter((h) => keepSet.has(h));
  return { keep, drop: headers.filter((h) => !keepSet.has(h)), keptShare: headers.length === 0 ? 1 : keep.length / headers.length };
}
