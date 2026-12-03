// TS-side (generation-time) data helpers shared by chart generators.
import { sequenceKeys } from "@/lib/formula/binning";
import type { ChartDataRow } from "../types";

/** Items whose labels all stand for places in one sequence (bins such as 0–5, 6–11, 12–17; months; weekdays), in that order. Null when any label does
 *  not, so the caller keeps its own order. A blank label goes last, whichever way the rest run. Ties keep their order. */
function inSequence<T>(items: readonly T[], labelOf: (item: T) => string, direction: 1 | -1 = 1): T[] | null {
  const keys = sequenceKeys(items.map(labelOf));
  if (!keys) return null;
  return items
    .map((item, position) => ({ item, key: keys[position], position }))
    .sort((a, b) => {
      if (a.key === b.key) return a.position - b.position;
      if (a.key === Number.POSITIVE_INFINITY) return 1;
      if (b.key === Number.POSITIVE_INFINITY) return -1;
      return (a.key - b.key) * direction;
    })
    .map((entry) => entry.item);
}

/**
 * Orders category rows before the chart is generated. Sorting here (at
 * generation time) rather than in the emitted D3 code keeps every generator's
 * runtime logic untouched; they just receive pre-sorted `data`. Four modes:
 *  - "asc"/"desc" — the PowerBI/Tableau "sort by field value" control: order
 *    by the measure(s) in `sortKey` (summed if more than one).
 *  - "axis-asc"/"axis-desc" — Tableau's separate "sort axis" control: order
 *    by the category/dimension itself (`row.name`), e.g. a Year column
 *    ascending/descending — numerically when every value parses as a
 *    number, lexicographically otherwise.
 *  - "custom" — a user-defined category sequence (Tableau's manual sort),
 *    falling back to array order for any category not present in the list.
 */
export function applySortOrder(
  data: ChartDataRow[],
  sortKey: string | string[] | undefined,
  sortOrder: "none" | "asc" | "desc" | "axis-asc" | "axis-desc" | "custom" | undefined,
  customOrder?: string[],
): ChartDataRow[] {
  // With no sort chosen, bins, months and weekdays still come in their own order rather than the order they first appear in the data.
  if (!sortOrder || sortOrder === "none") return inSequence(data, (row) => String(row.name)) ?? data;
  if (sortOrder === "custom") {
    if (!customOrder || customOrder.length === 0) return data;
    const rank = new Map(customOrder.map((v, i) => [v, i]));
    return [...data].sort((a, b) => {
      const ra = rank.has(String(a.name)) ? rank.get(String(a.name))! : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(String(b.name)) ? rank.get(String(b.name))! : Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  }
  if (sortOrder === "axis-asc" || sortOrder === "axis-desc") {
    const dir = sortOrder === "axis-asc" ? 1 : -1;
    const sequence = inSequence(data, (row) => String(row.name), dir);
    if (sequence) return sequence;
    const allNumeric = data.every((row) => row.name !== "" && !isNaN(Number(row.name)));
    return [...data].sort((a, b) => {
      if (allNumeric) return (Number(a.name) - Number(b.name)) * dir;
      return String(a.name).localeCompare(String(b.name), undefined, { numeric: true }) * dir;
    });
  }
  if (!sortKey) return data;
  const keys = Array.isArray(sortKey) ? sortKey : [sortKey];
  if (keys.length === 0) return data;
  const total = (row: ChartDataRow) => keys.reduce((s, k) => s + (Number(row[k]) || 0), 0);
  return [...data].sort((a, b) => {
    const av = total(a);
    const bv = total(b);
    return sortOrder === "asc" ? av - bv : bv - av;
  });
}

/**
 * Same four sort modes as applySortOrder, but for a crosstab's COLUMN axis
 * (matrix/highlight-table/heatmap's `keys` array — pivoted values from the
 * Color shelf) instead of its rows. This is what lets a matrix's row axis
 * (e.g. Continent) and column axis (e.g. Year) be sorted independently, like
 * Tableau/PowerBI's separate row/column sort controls on a crosstab.
 */
export function applyColumnSortOrder(
  keys: string[],
  data: ChartDataRow[],
  sortOrder: "none" | "asc" | "desc" | "axis-asc" | "axis-desc" | "custom" | undefined,
  customOrder?: string[],
): string[] {
  if (!sortOrder || sortOrder === "none") return inSequence(keys, (key) => key) ?? keys;
  if (sortOrder === "custom") {
    if (!customOrder || customOrder.length === 0) return keys;
    const rank = new Map(customOrder.map((v, i) => [v, i]));
    return [...keys].sort((a, b) => {
      const ra = rank.has(a) ? rank.get(a)! : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b) ? rank.get(b)! : Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  }
  if (sortOrder === "axis-asc" || sortOrder === "axis-desc") {
    const dir = sortOrder === "axis-asc" ? 1 : -1;
    const sequence = inSequence(keys, (key) => key, dir);
    if (sequence) return sequence;
    const allNumeric = keys.every((k) => k !== "" && !isNaN(Number(k)));
    return [...keys].sort((a, b) => (allNumeric ? (Number(a) - Number(b)) * dir : a.localeCompare(b, undefined, { numeric: true }) * dir));
  }
  const total = (k: string) => data.reduce((s, row) => s + (Number(row[k]) || 0), 0);
  return [...keys].sort((a, b) => {
    const av = total(a);
    const bv = total(b);
    return sortOrder === "asc" ? av - bv : bv - av;
  });
}
