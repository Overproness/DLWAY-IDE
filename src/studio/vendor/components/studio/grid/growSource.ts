// components/studio/grid/growSource.ts
// A table that grows as rows are typed below it: the source with one empty row after the last, where typing a value starts a new row.
import type { GridDataSource, GridPage } from "./types";

export function withNewRow(source: GridDataSource): GridDataSource {
  if (source.totalRows < 0) return source;
  return {
    ...source,
    id: `${source.id}:grow`,
    totalRows: source.totalRows + 1,
    async getPage(offset: number, limit: number, signal?: AbortSignal): Promise<GridPage> {
      const real = Math.max(0, Math.min(limit, source.totalRows - offset));
      const page = real > 0 ? await source.getPage(offset, real, signal) : { offset, rows: [] };
      const rows = [...page.rows];
      if (offset <= source.totalRows && offset + limit > source.totalRows) rows.push(source.columns.map(() => null));
      return { offset, rows };
    },
    sort: () => undefined,
    filter: () => undefined,
  };
}
