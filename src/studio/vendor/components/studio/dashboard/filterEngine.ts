// dashboard/filterEngine.ts
// Pure data-filtering logic shared by the Filters well, slicers, and
// cross-filtering. Kept separate from Dashboard.tsx so the row-level vs.
// aggregate-level filter distinction (see applyTopNFilters) is easy to reason
// about and unit-test in isolation.
import type { ChartDataRow } from "./chartGenerators/types";
import type { DashboardParameter, DashboardWidget, FilterCondition, RelativeDate } from "./types";
import { dayNumber } from "./chartGenerators/shared/dates";
import { groupedValue } from "./fieldGrouping";
import { compareText } from "@/lib/text/compareText";

/** Filters that can be evaluated per-row, before aggregation. `now` is the moment "today" is counted from, for relative dates. */
export function applyRowFilters(
  records: Record<string, unknown>[],
  conditions: FilterCondition[],
  now: Date = new Date(),
): Record<string, unknown>[] {
  const rowLevel = conditions.filter((c) => c.op !== "top_n");
  if (rowLevel.length === 0) return records;
  const prepared = rowLevel.map((c) => ({ c, test: compileCondition(c, now) }));
  return records.filter((row) => prepared.every(({ c, test }) => test(c.grouping ? groupedValue(row[c.field], c.grouping) : row[c.field], row)));
}

const isBlank = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "") || (typeof v === "number" && Number.isNaN(v));

/** A wildcard pattern as a test: * is any run of characters, ? is one; the match is not case sensitive and covers the whole text. */
export function wildcardTest(pattern: string): (text: string) => boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  const re = new RegExp(`^${source}$`, "i");
  return (text) => re.test(text);
}

const DAY = 864e5;
const utcDay = (y: number, m: number, d: number): number => Math.floor(Date.UTC(y, m, d) / DAY);

/** The first and last day (as day numbers since 1970, both included) of a relative date, counted from `now`. */
export function relativeRange(rel: RelativeDate, now: Date): [number, number] {
  const today = utcDay(now.getFullYear(), now.getMonth(), now.getDate());
  const n = Math.max(1, Math.floor(rel.amount) || 1);
  const startOf = (offsetUnits: number): number => {
    const d = new Date(today * DAY);
    switch (rel.unit) {
      case "day": return today + offsetUnits;
      case "week": return today - ((d.getUTCDay() + 6) % 7) + offsetUnits * 7;
      case "month": return utcDay(d.getUTCFullYear(), d.getUTCMonth() + offsetUnits, 1);
      case "quarter": return utcDay(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3 + offsetUnits * 3, 1);
      default: return utcDay(d.getUTCFullYear() + offsetUnits, 0, 1);
    }
  };
  if (rel.mode === "this") return [startOf(0), startOf(1) - 1];
  if (rel.mode === "to_date") return [startOf(0), today];
  if (rel.mode === "last") return [startOf(-n), startOf(0) - 1];
  return [startOf(1), startOf(n + 1) - 1];
}

function compileCondition(c: FilterCondition, now: Date): (raw: unknown, row: Record<string, unknown>) => boolean {
  switch (c.op) {
    case "in":
      return (raw) => (c.values ?? []).some((v) => String(v) === String(raw));
    case "not_in":
      return (raw) => !(c.values ?? []).some((v) => String(v) === String(raw));
    case "contains": {
      const needle = String(c.values?.[0] ?? "").toLowerCase();
      return (raw) => needle.length === 0 || String(raw ?? "").toLowerCase().includes(needle);
    }
    case "starts_with": {
      const needle = String(c.values?.[0] ?? "").toLowerCase();
      return (raw) => needle.length === 0 || String(raw ?? "").toLowerCase().startsWith(needle);
    }
    case "ends_with": {
      const needle = String(c.values?.[0] ?? "").toLowerCase();
      return (raw) => needle.length === 0 || String(raw ?? "").toLowerCase().endsWith(needle);
    }
    case "wildcard": {
      const test = wildcardTest(String(c.values?.[0] ?? "*"));
      return (raw) => test(String(raw ?? ""));
    }
    case "is_blank":
      return (raw) => isBlank(raw);
    case "not_blank":
      return (raw) => !isBlank(raw);
    case "gt":
      return (raw) => Number(raw) > (c.numValue ?? 0);
    case "gte":
      return (raw) => Number(raw) >= (c.numValue ?? 0);
    case "lt":
      return (raw) => Number(raw) < (c.numValue ?? 0);
    case "lte":
      return (raw) => Number(raw) <= (c.numValue ?? 0);
    case "between": {
      const lo = Math.min(c.numValue ?? 0, c.numValue2 ?? c.numValue ?? 0), hi = Math.max(c.numValue ?? 0, c.numValue2 ?? c.numValue ?? 0);
      return (raw) => !isBlank(raw) && Number(raw) >= lo && Number(raw) <= hi;
    }
    case "date_range": {
      const lo = Math.min(c.numValue ?? 0, c.numValue2 ?? c.numValue ?? 0), hi = Math.max(c.numValue ?? 0, c.numValue2 ?? c.numValue ?? 0);
      return (raw) => {
        if (isBlank(raw)) return false;
        const day = dayNumber(raw);
        return day !== null && day >= lo && day <= hi;
      };
    }
    case "relative_date": {
      if (!c.relative) return () => true;
      const [from, to] = relativeRange(c.relative, now);
      return (raw) => {
        if (isBlank(raw)) return false;
        const day = dayNumber(raw);
        return day !== null && day >= from && day <= to;
      };
    }
    case "compare_field": {
      const other = c.otherField;
      const op = c.compareOp ?? "eq";
      return (raw, row) => {
        if (!other) return true;
        const b = row[other];
        if (isBlank(raw) || isBlank(b)) return false;
        const na = Number(raw), nb = Number(b);
        const sign = Number.isFinite(na) && Number.isFinite(nb) ? Math.sign(na - nb) : compareText(String(raw), String(b));
        return op === "eq" ? sign === 0 : op === "neq" ? sign !== 0 : op === "gt" ? sign > 0 : op === "gte" ? sign >= 0 : op === "lt" ? sign < 0 : sign <= 0;
      };
    }
    default:
      return () => true;
  }
}

/** Top-N filters rank the *aggregated* rows, so they run after grouping. */
export function applyTopNFilters(data: ChartDataRow[], conditions: FilterCondition[]): ChartDataRow[] {
  const topNConditions = conditions.filter((c) => c.op === "top_n" && c.topN);
  if (topNConditions.length === 0) return data;
  let rows = data;
  for (const c of topNConditions) {
    const measure = c.topNMeasure ?? Object.keys(rows[0] ?? {}).find((k) => k !== "name");
    if (!measure) continue;
    const sign = c.topNDirection === "bottom" ? -1 : 1;
    const ties = c.topNTies ?? "data";
    const value = (r: ChartDataRow): number => Number(r[measure]) || 0;
    const ranked = [...rows].sort((a, b) => sign * (value(b) - value(a)) || (ties === "name" ? compareText(String(a.name), String(b.name)) : 0));
    let kept = c.topN as number;
    // "all": every row tied with the last one that fits stays, so the list can be longer than N
    if (ties === "all" && kept >= 1 && kept < ranked.length) while (kept < ranked.length && value(ranked[kept]) === value(ranked[kept - 1])) kept++;
    rows = ranked.slice(0, kept);
    const rest = ranked.slice(kept);
    // the rows left out are not dropped but added up into one more row, so the bars still add up to the total
    if (c.topNOther && rest.length > 0) {
      const other: ChartDataRow = { name: c.topNOther };
      for (const key of Object.keys(ranked[0])) {
        if (key !== "name" && typeof ranked[0][key] === "number") other[key] = rest.reduce((sum, r) => sum + (Number(r[key]) || 0), 0);
      }
      rows = [...rows, other];
    }
  }
  return rows;
}

/** The rows a slicer offers its values from: every row of the table, or — when the slicer is set to relevant values only — the rows that pass `conditions` (the filters on the page other than the slicer's own). */
export function slicerRecords(
  widget: Pick<DashboardWidget, "marks">,
  records: Record<string, unknown>[],
  conditions: FilterCondition[],
): Record<string, unknown>[] {
  // with states shown, every value is listed (the slicer greys the ones the others leave out), so the full list is what it needs
  return widget.marks.slicerRelevantOnly && !widget.marks.slicerStates ? applyRowFilters(records, conditions) : records;
}

/** Top-N conditions bound to a number parameter take N from the parameter's current value. */
export function resolveTopNParameters(conditions: FilterCondition[], parameters: DashboardParameter[]): FilterCondition[] {
  if (!conditions.some((c) => c.topNParamId)) return conditions;
  return conditions.map((c) => {
    if (!c.topNParamId) return c;
    const n = Math.floor(Number(parameters.find((p) => p.id === c.topNParamId && p.kind === "number")?.currentValue));
    return Number.isFinite(n) && n > 0 ? { ...c, topN: n } : c;
  });
}

/** Merges visual-scoped + page-scoped + all-pages conditions relevant to one widget. */
export function conditionsForWidget(
  widgetId: string,
  pageConditions: FilterCondition[],
  allPagesConditions: FilterCondition[],
  /** The dataset the widget reads: a filter scoped to a dataset applies to every visual on it, on any page. */
  datasetId?: string | null,
): FilterCondition[] {
  const visualAndPage = pageConditions.filter(
    (c) => c.scope === "page" || (c.scope === "visual" && c.widgetId === widgetId) || (c.scope === "visuals" && (c.widgetIds ?? []).includes(widgetId)),
  );
  const everywhere = allPagesConditions.filter((c) => c.scope !== "dataset" && c.scope !== "visuals" && c.scope !== "visual");
  const ofDataset = [...allPagesConditions, ...pageConditions].filter((c) => c.scope === "dataset" && !!datasetId && c.datasetId === datasetId);
  return [...everywhere, ...ofDataset, ...visualAndPage];
}

/** Distinct values for a field, sorted by frequency — powers slicers and the
 *  Filters well's value picker. Capped so a high-cardinality/free-text column
 *  doesn't render thousands of checkboxes. */
// Answers by records array and field: the same distinct values are asked for on every render, and on a wide table of tens of
// thousands of rows counting them again each time slowed every interaction. A dataset's records are never changed in place.
const distinctMemo = new WeakMap<object, Map<string, (string | number)[]>>();

export function getDistinctValues(
  records: Record<string, unknown>[],
  field: string,
  limit = 200,
): (string | number)[] {
  let byField = distinctMemo.get(records);
  if (!byField) distinctMemo.set(records, (byField = new Map()));
  const key = `${limit}\u0000${field}`;
  const hit = byField.get(key);
  // a copy each time, so a caller that sorts or edits its list cannot change the kept one
  if (hit) return hit.slice();
  const out = countDistinct(records, field, limit);
  byField.set(key, out);
  return out.slice();
}

function countDistinct(records: Record<string, unknown>[], field: string, limit: number): (string | number)[] {
  const counts = new Map<string | number, number>();
  for (const row of records) {
    const raw = row[field];
    const v = typeof raw === "number" ? raw : String(raw ?? "");
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([v]) => v);
}
