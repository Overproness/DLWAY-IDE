import { resolveFormatSpec, type ColumnFormatSpec } from "../../../../lib/ml/preprocessing/columnFormat";
import type { CellValue, GridColumn, GridDataSource, GridPage } from "../types";

/** Wraps an already-in-memory headers/rows array (the shape most Data Hub preview surfaces
 *  already produce) as a GridDataSource. No sort/filter support — the array is a snapshot, not
 *  a live backend. `formats` are the display formats saved with the dataset version (a currency, a percentage), by column name. */
export function arraySource(id: string, headers: string[], rows: CellValue[][], formats?: Record<string, ColumnFormatSpec>): GridDataSource {
  const columns: GridColumn[] = headers.map((h, i) => {
    const format = formats?.[h];
    // A percentage left to "decide from the data" is decided on these rows.
    return { key: h, label: h, ...(format ? { format: resolveFormatSpec(format, rows.map((r) => r[i])) } : {}) };
  });
  return {
    id,
    totalRows: rows.length,
    columns,
    async getPage(offset: number, limit: number): Promise<GridPage> {
      return { offset, rows: rows.slice(offset, offset + limit) };
    },
    sort() {
      return undefined;
    },
    filter() {
      return undefined;
    },
  };
}
