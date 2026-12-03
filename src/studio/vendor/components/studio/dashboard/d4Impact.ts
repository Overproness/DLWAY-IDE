// Which visuals of a dashboard may show different numbers since decision D4: a division by 0 or text in a sum is an empty cell now (it was 0), an empty cell is left out of an
// average or a count (it was counted as 0). The dashboard shows the list once, the first time it opens, so nobody has to find the change by comparing numbers with last week's.
// The check works the formulas out on the rows the dashboard has loaded and counts the cases D4 changed (lib/formula/engine.ts `probeD4`); it needs no record of the old numbers.

import { augmentRecordsWithCalculatedFields, calculatedFieldColumnId, compileMeasures, evaluateMeasure, probeD4, type D4Hits } from "./calculatedFields";
import type { CalculatedField, DashboardPage, DashboardWidget, Field } from "./types";

export interface D4Finding {
  pageId: string;
  pageName: string;
  widgetId: string;
  /** The visual's title, or what it shows when it has none. */
  visual: string;
  /** In words, what in it changed. */
  reasons: string[];
}

/** Rows looked at per dataset: enough to meet the cases, few enough to stay instant. */
const SAMPLE_ROWS = 3000;
const BLANK_SENSITIVE = new Set(["avg", "min", "max", "median", "count"]);

const blank = (v: unknown) => v === null || v === undefined || v === "";
const n = (value: number) => value.toLocaleString();
const rows = (count: number) => `${n(count)} row${count === 1 ? "" : "s"}`;

/** In words, what changed. `perRow` is false for a measure, which is worked out once on the whole table: there is no count of rows to give. */
function reasonsOf(hits: D4Hits, perRow: boolean): string[] {
  const out: string[] = [];
  const where = (count: number) => (perRow ? ` in ${rows(count)}` : "");
  if (hits.divisionsByZero > 0) out.push(`divides by 0${where(hits.divisionsByZero)}: that is an empty value now, it was 0`);
  if (hits.textInArithmetic > 0) out.push(`uses text where a number is needed${where(hits.textInArithmetic)}: that is an empty value now, it was 0`);
  if (hits.blanksInArithmetic > 0) out.push(`does arithmetic on empty cells${where(hits.blanksInArithmetic)}: the result is empty now, empty counted as 0 before`);
  if (hits.blanksSkipped > 0) out.push(`averages or counts a column with ${n(hits.blanksSkipped)} empty cell${hits.blanksSkipped === 1 ? "" : "s"}: they are left out now, they counted as 0`);
  return out;
}

const allFields = (widget: DashboardWidget): Field[] => Object.values(widget.shelves ?? {}).flat() as Field[];

function titleOf(widget: DashboardWidget): string {
  if (widget.marks?.title) return widget.marks.title;
  const names = allFields(widget).slice(0, 3).map((f) => f.name);
  return names.length > 0 ? `${widget.chartType} of ${names.join(", ")}` : widget.chartType;
}

export function findD4Impact(input: {
  pages: readonly DashboardPage[];
  calculatedFields: readonly CalculatedField[];
  /** The rows of each dataset the dashboard has loaded. A dataset that has not loaded (or has no rows here) is skipped. */
  records: (datasetId: string) => Record<string, unknown>[] | null;
}): D4Finding[] {
  const widgets = input.pages.flatMap((page) => page.widgets.map((widget) => ({ page, widget })));
  const datasetIds = [...new Set(widgets.map((w) => w.widget.datasetId).filter((id): id is string => !!id))];

  // Per dataset: what each formula field did, and which columns have empty cells.
  const formulaReasons = new Map<string, string[]>(); // calc field id -> reasons
  const blanksIn = new Map<string, Map<string, number>>(); // dataset -> column -> empty cells
  for (const datasetId of datasetIds) {
    const all = input.records(datasetId);
    if (!all || all.length === 0) continue;
    const sample = all.slice(0, SAMPLE_ROWS);
    const counts = new Map<string, number>();
    for (const row of sample) for (const [column, value] of Object.entries(row)) if (blank(value)) counts.set(column, (counts.get(column) ?? 0) + 1);
    blanksIn.set(datasetId, counts);
    const fields = input.calculatedFields.filter((cf) => cf.datasetId === datasetId);
    // A formula may use the ones before it, so each one is worked out with the others up to it; what it adds is its own.
    let before: D4Hits = { divisionsByZero: 0, textInArithmetic: 0, blanksInArithmetic: 0, blanksSkipped: 0 };
    fields.forEach((cf, i) => {
      const upTo = fields.slice(0, i + 1) as CalculatedField[];
      const measures = compileMeasures(upTo);
      const measure = measures.byId.get(calculatedFieldColumnId(cf.id));
      let own: D4Hits;
      if (measure) {
        // A measure is worked out once on the whole table.
        own = probeD4(() => evaluateMeasure(measure.ast, sample, measures.byName, () => all)).hits;
      } else {
        // Any other formula once per row, with the formulas before it that are not measures; what it adds to theirs is its own.
        const rowFields = upTo.filter((f) => !measures.byId.has(calculatedFieldColumnId(f.id)));
        const cumulative = probeD4(() => augmentRecordsWithCalculatedFields(sample, rowFields)).hits;
        own = {
          divisionsByZero: cumulative.divisionsByZero - before.divisionsByZero,
          textInArithmetic: cumulative.textInArithmetic - before.textInArithmetic,
          blanksInArithmetic: cumulative.blanksInArithmetic - before.blanksInArithmetic,
          blanksSkipped: cumulative.blanksSkipped - before.blanksSkipped,
        };
        before = cumulative;
      }
      const reasons = reasonsOf(own, !measure);
      if (reasons.length > 0) formulaReasons.set(cf.id, reasons.map((r) => `${cf.name} ${r}`));
    });
  }

  const findings: D4Finding[] = [];
  for (const { page, widget } of widgets) {
    if (!widget.datasetId) continue;
    const reasons: string[] = [];
    for (const field of allFields(widget)) {
      const cf = input.calculatedFields.find((c) => c.datasetId === widget.datasetId && (field.id === calculatedFieldColumnId(c.id) || (field.calc && field.name === c.name)));
      if (cf) {
        reasons.push(...(formulaReasons.get(cf.id) ?? []));
      } else if (field.type === "measure" && field.agg && BLANK_SENSITIVE.has(field.agg)) {
        const empty = blanksIn.get(widget.datasetId)?.get(field.name) ?? blanksIn.get(widget.datasetId)?.get(field.id) ?? 0;
        if (empty > 0) reasons.push(`${field.name}: ${field.agg === "count" ? "the count" : `the ${field.agg === "avg" ? "average" : field.agg === "median" ? "median" : field.agg === "min" ? "smallest value" : "largest value"}`} leaves out ${n(empty)} empty cell${empty === 1 ? "" : "s"} now (they counted as 0 before)`);
      }
    }
    const unique = [...new Set(reasons)];
    if (unique.length > 0) findings.push({ pageId: page.id, pageName: page.name, widgetId: widget.id, visual: titleOf(widget), reasons: unique });
  }
  return findings;
}
