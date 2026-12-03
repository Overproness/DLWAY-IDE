// dashboard/recommendedPivots.ts
// Recommended pivots, as Excel offers when a table is selected: a handful of pivots that would show something about the data, each with the reason it was picked — a measure by a field whose items
// differ a lot, a measure over time (the dates grouped by the part that gives a readable number of periods), two fields crossed, or a count of rows when there is nothing to add up. Chosen by rules over the
// rows, so the same data always gives the same list. A suggestion becomes a matrix of the dashboard with its fields in place (pivotWidget).
import { aggregateCells } from "./aggFns";
import { grainLabel, type DateGrain } from "./fieldGrouping";
import { looksLikeDates } from "./qa/schema";
import { createShelfState, DEFAULT_MARKS, type AggFn, type DashboardWidget, type Field, type FieldGrouping } from "./types";
import { ROWS_FIELD, ROWS_FIELD_ID } from "./aggFns";

export interface PivotFieldInput {
  id: string;
  name: string;
  type: "dimension" | "measure";
  agg?: AggFn;
}

export interface PivotSuggestion {
  id: string;
  title: string;
  /** Why it is worth a look, in a sentence with the numbers that make it so. */
  why: string;
  score: number;
  /** The field down the side (with how its dates or items are grouped), the field across the top, and the number summed. */
  rowField: string;
  grouping?: FieldGrouping;
  columnField?: string;
  measure: { id: string; agg: AggFn };
}

const KEY_NAME = /(^|[_\s-])(id|key|code|uuid|guid|no|number|zip|postal)$/i;

const share = (n: number): string => `${Math.round(n * 100)}%`;
const nice = (n: number): string => (Math.abs(n) >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(Math.round(n * 100) / 100));

interface Group {
  key: string;
  cells: unknown[];
}

function groupsOf(records: readonly Record<string, unknown>[], by: (row: Record<string, unknown>) => string | null, measure: string): Group[] {
  const map = new Map<string, unknown[]>();
  for (const row of records) {
    const key = by(row);
    if (key === null) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(measure === ROWS_FIELD_ID ? 1 : row[measure]);
  }
  return [...map.entries()].map(([key, cells]) => ({ key, cells }));
}

/** How unevenly a measure is spread over the groups: the standard deviation of the totals over their mean, kept between 0 and 1 (0 when every group is the same). */
function unevenness(totals: readonly number[]): number {
  if (totals.length < 2) return 0;
  const mean = totals.reduce((s, v) => s + v, 0) / totals.length;
  if (mean === 0) return 0;
  const sd = Math.sqrt(totals.reduce((s, v) => s + (v - mean) * (v - mean), 0) / totals.length);
  return 1 - Math.exp(-Math.abs(sd / mean));
}

/** The part of a date that gives between 4 and 24 periods over the span of the rows; null when no part does (a single day, or no dates). */
export function readableGrain(values: readonly unknown[]): DateGrain | null {
  const present = values.filter((v) => v !== null && v !== undefined && v !== "");
  for (const grain of ["year", "quarter", "month", "week", "day"] as DateGrain[]) {
    const periods = new Set(present.map((v) => grainLabel(v, grain)).filter((x): x is string => x !== null));
    if (periods.size >= 4 && periods.size <= 24) return grain;
  }
  // a short history: the days, if there are few enough, or the months when two or three are all there is
  for (const grain of ["month", "day"] as DateGrain[]) {
    const periods = new Set(present.map((v) => grainLabel(v, grain)).filter((x): x is string => x !== null));
    if (periods.size >= 2 && periods.size <= 24) return grain;
  }
  return null;
}

export function recommendPivots(records: readonly Record<string, unknown>[], fields: readonly PivotFieldInput[], options: { limit?: number } = {}): PivotSuggestion[] {
  const limit = options.limit ?? 6;
  const sample = records.length > 5000 ? records.slice(0, 5000) : records;
  if (sample.length < 2) return [];
  const numeric = (id: string): boolean => {
    const cells = sample.map((r) => r[id]).filter((v) => v !== null && v !== undefined && v !== "");
    return cells.length > 0 && cells.every((v) => typeof v === "number" && Number.isFinite(v));
  };
  const spread = (id: string): number => new Set(sample.map((r) => r[id]).filter((v) => typeof v === "number")).size;
  const measures = fields.filter((f) => f.id !== ROWS_FIELD_ID && numeric(f.id) && spread(f.id) > 1 && !looksLikeDates(sample.map((r) => r[f.id])) && !KEY_NAME.test(f.name)).map((f) => ({ id: f.id, name: f.name, agg: (f.type === "measure" ? f.agg : undefined) ?? ("sum" as AggFn) }));
  const labelOfMeasure = (m: { name: string; agg: AggFn }): string => (m.agg === "avg" ? `Average ${m.name}` : m.agg === "sum" ? m.name : `${m.agg} of ${m.name}`);

  const dimensions = fields
    .filter((f) => f.id !== ROWS_FIELD_ID && !measures.some((m) => m.id === f.id) && !(f.type === "measure"))
    .map((f) => {
      const column = sample.map((r) => r[f.id]);
      const distinct = new Set(column.filter((v) => v !== null && v !== undefined && v !== "").map(String)).size;
      const date = looksLikeDates(column);
      return { ...f, distinct, date, idLike: !date && (KEY_NAME.test(f.name) || (distinct > 20 && distinct / sample.length > 0.8)) };
    });
  // a numeric field named like a key (a customer number) is a dimension, not a number to add up
  for (const f of fields) {
    if (f.id !== ROWS_FIELD_ID && numeric(f.id) && KEY_NAME.test(f.name) && !dimensions.some((d) => d.id === f.id)) {
      const distinct = new Set(sample.map((r) => String(r[f.id]))).size;
      dimensions.push({ ...f, distinct, date: false, idLike: true });
    }
  }
  const usable = dimensions.filter((d) => !d.idLike && !d.date && d.distinct >= 2 && d.distinct <= 20);
  const dates = dimensions.filter((d) => d.date);
  const out: PivotSuggestion[] = [];

  const summary = measures[0] ?? null;
  const measuresToTry = measures.slice(0, 3);

  // a measure by a field: the items that differ most are the ones worth seeing
  for (const dim of usable) {
    for (const m of measuresToTry) {
      const groups = groupsOf(sample, (r) => (r[dim.id] === null || r[dim.id] === undefined || r[dim.id] === "" ? null : String(r[dim.id])), m.id);
      if (groups.length < 2) continue;
      const totals = groups.map((g) => aggregateCells(g.cells, m.agg));
      const sum = totals.reduce((s, v) => s + v, 0);
      const best = totals.indexOf(Math.max(...totals));
      const top = sum > 0 && m.agg === "sum" ? totals[best] / sum : 0;
      const bonus = top >= 0.5 ? 0.12 : 0;
      const score = (0.55 * unevenness(totals) + 0.3 / (1 + (groups.length - 2) / 8) + bonus) * (m === measures[0] ? 1 : 0.9);
      out.push({
        id: `${m.id}-by-${dim.id}`,
        title: `${labelOfMeasure(m)} by ${dim.name}`,
        why: top >= 0.5 ? `${groups[best].key} is ${share(top)} of ${m.name}` : `${m.name} ranges from ${nice(Math.min(...totals))} to ${nice(Math.max(...totals))} across the ${groups.length} items of ${dim.name}`,
        score,
        rowField: dim.id,
        measure: { id: m.id, agg: m.agg },
      });
    }
  }

  // a measure over time, by the part of the date that gives a readable number of periods
  for (const dim of dates) {
    const grain = readableGrain(sample.map((r) => r[dim.id]));
    if (!grain || !summary) continue;
    const groups = groupsOf(sample, (r) => grainLabel(r[dim.id], grain), summary.id);
    const totals = groups.map((g) => aggregateCells(g.cells, summary.agg));
    out.push({
      id: `${summary.id}-over-${dim.id}`,
      title: `${labelOfMeasure(summary)} by ${dim.name} (${grain === "month" ? "months" : grain === "quarter" ? "quarters" : grain === "year" ? "years" : grain === "week" ? "weeks" : "days"})`,
      why: `${groups.length} ${grain === "day" ? "days" : `${grain}s`}; ${summary.name} peaks at ${nice(Math.max(...totals))} and is lowest at ${nice(Math.min(...totals))}`,
      score: 0.8,
      rowField: dim.id,
      grouping: { grain },
      measure: { id: summary.id, agg: summary.agg },
    });
  }

  // two fields crossed, when the grid stays small enough to read
  const small = usable.filter((d) => d.distinct <= 8);
  if (summary) {
    for (let i = 0; i < small.length; i++) {
      for (let j = i + 1; j < small.length; j++) {
        const cells = small[i].distinct * small[j].distinct;
        if (cells > 40) continue;
        out.push({
          id: `${summary.id}-by-${small[i].id}-and-${small[j].id}`,
          title: `${labelOfMeasure(summary)} by ${small[i].name} and ${small[j].name}`,
          why: `${small[i].distinct} × ${small[j].distinct} items, ${summary.name} in each cell`,
          score: 0.4 - cells / 400,
          rowField: small[i].id,
          columnField: small[j].id,
          measure: { id: summary.id, agg: summary.agg },
        });
      }
    }
  }

  // nothing to add up: how many rows there are in each item
  if (measures.length === 0) {
    for (const dim of usable) {
      const groups = groupsOf(sample, (r) => (r[dim.id] === null || r[dim.id] === undefined || r[dim.id] === "" ? null : String(r[dim.id])), ROWS_FIELD_ID);
      const counts = groups.map((g) => g.cells.length);
      out.push({
        id: `count-by-${dim.id}`,
        title: `Number of rows by ${dim.name}`,
        why: `${groups.length} items; ${groups[counts.indexOf(Math.max(...counts))].key} has the most rows (${Math.max(...counts)})`,
        score: 0.3 + 0.3 * unevenness(counts),
        rowField: dim.id,
        measure: { id: ROWS_FIELD_ID, agg: "count" },
      });
    }
  }

  // the best of each field first; ties go to the order the fields come in
  const taken = new Set<string>();
  const ranked = out
    .map((s, order) => ({ s, order }))
    .sort((a, b) => b.s.score - a.s.score || a.order - b.order)
    .map((x) => x.s)
    .filter((s) => {
      const key = `${s.rowField}|${s.columnField ?? ""}`;
      if (taken.has(key)) return false;
      taken.add(key);
      return true;
    });
  return ranked.slice(0, limit);
}

/** The matrix a suggestion stands for, with its fields in place. */
export function pivotWidget(suggestion: PivotSuggestion, fields: readonly PivotFieldInput[], at: { id: string; datasetId: string; x?: number; y?: number; width?: number; height?: number }): DashboardWidget {
  const field = (id: string): Field => {
    const f = fields.find((x) => x.id === id);
    return { id, name: f?.name ?? id, type: "dimension" };
  };
  const measureField: Field = suggestion.measure.id === ROWS_FIELD_ID
    ? { ...ROWS_FIELD, agg: "count" }
    : { id: suggestion.measure.id, name: fields.find((f) => f.id === suggestion.measure.id)?.name ?? suggestion.measure.id, type: "measure", agg: suggestion.measure.agg };
  const shelves = createShelfState();
  shelves.columns = [{ ...field(suggestion.rowField), ...(suggestion.grouping ? { grouping: suggestion.grouping } : {}) }];
  shelves.rows = [measureField];
  if (suggestion.columnField) shelves.color = [field(suggestion.columnField)];
  return {
    id: at.id,
    chartType: "matrix",
    datasetId: at.datasetId,
    shelves,
    marks: { ...DEFAULT_MARKS, title: suggestion.title },
    x: at.x ?? 20,
    y: at.y ?? 20,
    width: at.width ?? 520,
    height: at.height ?? 320,
  } as DashboardWidget;
}
