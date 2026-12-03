// Shared virtualized-grid contract. Lives outside datahub/ and PrepFlowPanel/ so both surfaces
// (and, later, the Transform window) can render the same component over different backends —
// a materialized DataFrame, a byte-seeking DatasetCursor, or (chunk 5+) a DuckDB query.

import type { CellValue, ColumnType } from "../../../lib/ml/preprocessing/types";
import type { ColumnFormatSpec } from "../../../lib/ml/preprocessing/columnFormat";
import type { GridRange } from "./selection";
import type { ColumnDistribution } from "../../../lib/dataHub/transform/columnDistribution";

export type { CellValue };

export interface GridColumnQuality {
  /** Fraction of sampled/known values that are null, in [0, 1]. */
  nullFraction: number;
  /** Fraction of sampled/known values that are distinct, in [0, 1]. */
  distinctFraction: number;
  /** Fraction of the values that are filled but do not read as what the column holds (text in a column of numbers), in [0, 1]. */
  invalidFraction?: number;
}

export interface GridColumn {
  /** Stable identifier — matched against row cells by column index, not by this key. */
  key: string;
  label: string;
  type?: ColumnType;
  semanticType?: string;
  width?: number;
  pinned?: "left" | "right";
  quality?: GridColumnQuality;
  /** Set by a caller comparing this column set against an upstream one (e.g. PrepFlowGrid's
   *  before/after diff) — the grid itself never computes this. */
  diff?: "added" | "dropped" | "changed";
  /** How the column's values are shown (currency, percentage, a date pattern…). Display only: sorting, filtering
   *  and copying still work on the real values. */
  format?: ColumnFormatSpec;
  /** What the column holds, as a small chart under its name (the "Column distribution" view). */
  distribution?: ColumnDistribution;
}

export interface GridPage {
  /** Absolute row index of rows[0]. */
  offset: number;
  rows: CellValue[][];
}

export interface GridSortKey {
  column: string;
  desc: boolean;
}

export type GridPredicateOp = "eq" | "neq" | "contains" | "gt" | "gte" | "lt" | "lte" | "isNull" | "notNull" | "in";

export interface GridPredicate {
  column: string;
  op: GridPredicateOp;
  value?: CellValue;
  /** For "in": the values that keep a row (compared as text, so 5 and "5" are the same). */
  values?: CellValue[];
  /** For "in": empty cells are kept too. */
  includeBlank?: boolean;
}

/**
 * A pluggable data backend for DataGrid. `sort`/`filter` return a NEW GridDataSource rather than
 * mutating in place — that's what lets each adapter express its own capability honestly:
 * dataFrameSource returns a source over a permutation index, engineSource (chunk 5+) one wrapping
 * different SQL, and cursorSource returns undefined so the column menu can show
 * "Sort requires Parquet conversion" instead of a control that silently does nothing.
 */
export interface GridDataSource {
  /** Cache key. Changing it invalidates every page cached against the previous source. */
  readonly id: string;
  /** -1 if unknown (e.g. a still-building cursor). */
  readonly totalRows: number;
  readonly columns: GridColumn[];
  getPage(offset: number, limit: number, signal?: AbortSignal): Promise<GridPage>;
  sort(keys: GridSortKey[]): GridDataSource | undefined;
  filter(predicate: GridPredicate): GridDataSource | undefined;
}

/** What was right-clicked, for the menu a surface adds to the grid's own (DataGrid's `contextMenu`). */
export type GridMenuTarget =
  /** A cell. `range` is the selection, which holds the cell (a right-click inside a selection keeps it, outside it selects the cell); `columns` are the
   *  columns it spans, in the order drawn. */
  | { kind: "cell"; row: number; column: GridColumn; value: CellValue; range: GridRange; columns: GridColumn[] }
  | { kind: "column"; column: GridColumn }
  | { kind: "row"; row: number; range: GridRange };

export interface GridMenuItem {
  id: string;
  label: string;
  run(): void;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
  /** Items next to each other with the same name here are shown together under one entry of that name that opens them (Transform ▸ lowercase, UPPERCASE…). */
  submenu?: string;
}
