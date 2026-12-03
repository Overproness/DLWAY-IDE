// What the Transform window's View tab changes about how the grid is drawn, without changing the data: a bar of how full each column is, the whitespace
// that is easy to miss, and the first columns held in place while the rest scroll. Pure, so the rules can be tested without a screen.

import type { GridColumn, GridColumnQuality } from "@/components/studio/grid/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { kindForColumnType, readsAs } from "@/lib/ml/preprocessing/readsAs";
import { columnDistribution, type ColumnDistribution } from "./columnDistribution";

export interface ViewOptions {
  /** A thin bar under each column's name showing how much of it is filled. */
  quality: boolean;
  /** Spaces at an end, double spaces, tabs and line breaks drawn as marks. */
  whitespace: boolean;
  /** How many of the first columns stay in place while the others scroll. */
  frozen: number;
  /** A small chart of what each column holds under its name. */
  distribution: boolean;
}

export const DEFAULT_VIEW: ViewOptions = { quality: false, whitespace: false, frozen: 0, distribution: false };

const empty = (v: unknown): boolean => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));

/** For each column of a table: the share of its cells that are empty, and, of the cells that are filled, the share that are different from each other. */
export function columnQualities(df: DataFrame): Record<string, GridColumnQuality> {
  const out: Record<string, GridColumnQuality> = {};
  for (const column of df.columns) {
    let filled = 0;
    let invalid = 0;
    const seen = new Set<unknown>();
    // A column of numbers (or dates, or true/false) with something else in it: those cells are counted apart, as the cells the Remove errors tool would take away.
    const kind = kindForColumnType(column.type);
    for (const value of column.values) {
      if (empty(value)) continue;
      filled++;
      seen.add(value);
      if (kind && !readsAs(value, kind, column.type === "datetime")) invalid++;
    }
    out[column.name] = {
      nullFraction: df.rowCount === 0 ? 0 : 1 - filled / df.rowCount,
      distinctFraction: filled === 0 ? 0 : seen.size / filled,
      ...(invalid > 0 ? { invalidFraction: invalid / df.rowCount } : {}),
    };
  }
  return out;
}

/** Freezing every column would leave nothing to scroll, so at most all but one; never fewer than none. */
export function clampFrozen(frozen: number, columnCount: number): number {
  return Math.max(0, Math.min(Math.trunc(Number.isFinite(frozen) ? frozen : 0), Math.max(0, columnCount - 1)));
}

/** What each column of a table holds, as a small chart: see columnDistribution.ts. A column with nothing in it has none. */
export function columnDistributions(df: DataFrame): Record<string, ColumnDistribution> {
  const out: Record<string, ColumnDistribution> = {};
  for (const column of df.columns) {
    const d = columnDistribution(column.values, column.type);
    if (d) out[column.name] = d;
  }
  return out;
}

/** The grid's columns with the view applied: the first `frozen` held on the left, and the quality and the distribution of each when they are to be drawn. The columns given are not changed. */
export function withView(columns: readonly GridColumn[], frozen: number, quality: Record<string, GridColumnQuality> | null, distributions?: Record<string, ColumnDistribution> | null): GridColumn[] {
  const count = clampFrozen(frozen, columns.length);
  return columns.map((column, i) => ({
    ...column,
    ...(i < count ? { pinned: "left" as const } : {}),
    ...(quality && quality[column.key] ? { quality: quality[column.key] } : {}),
    ...(distributions && distributions[column.key] ? { distribution: distributions[column.key] } : {}),
  }));
}
