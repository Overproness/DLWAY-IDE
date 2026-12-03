import type { DataFrame } from "../../../../lib/ml/preprocessing/types";
import { resolveFormatSpec, type ColumnFormatSpec } from "../../../../lib/ml/preprocessing/columnFormat";
import { compareCellValues, matchesPredicate } from "../cellCompare";
import type { GridColumn, GridDataSource, GridPage, GridPredicate, GridSortKey } from "../types";

function columnsFromDataFrame(df: DataFrame): GridColumn[] {
  const formats = (df.metadata?.columnFormats as Record<string, ColumnFormatSpec> | undefined) ?? {};
  return df.columns.map((c) => {
    const format = formats[c.name];
    // A percentage left to "decide from the data" is decided on these rows.
    return { key: c.name, label: c.name, type: c.type, ...(format ? { format: resolveFormatSpec(format, c.values) } : {}) };
  });
}

function identityOrder(rowCount: number): number[] {
  return Array.from({ length: rowCount }, (_, i) => i);
}

/** `order[i]` is the underlying DataFrame row index shown at grid row `i`; null means identity
 *  (no sort/filter applied yet) so the common case allocates nothing. */
function buildSource(id: string, df: DataFrame, order: number[] | null): GridDataSource {
  const totalRows = order ? order.length : df.rowCount;
  const columns = columnsFromDataFrame(df);

  return {
    id,
    totalRows,
    columns,
    async getPage(offset: number, limit: number): Promise<GridPage> {
      const end = Math.min(offset + limit, totalRows);
      const rows = [];
      for (let i = offset; i < end; i++) {
        const rowIndex = order ? order[i] : i;
        rows.push(df.columns.map((c) => c.values[rowIndex] ?? null));
      }
      return { offset, rows };
    },
    sort(keys: GridSortKey[]): GridDataSource | undefined {
      if (keys.length === 0) return buildSource(id, df, null);
      const base = order ?? identityOrder(df.rowCount);
      const byName = new Map(df.columns.map((c) => [c.name, c]));
      const sorted = [...base].sort((a, b) => {
        for (const key of keys) {
          const col = byName.get(key.column);
          if (!col) continue;
          const cmp = compareCellValues(col.values[a] ?? null, col.values[b] ?? null);
          if (cmp !== 0) return key.desc ? -cmp : cmp;
        }
        return 0;
      });
      return buildSource(`${id}:sorted`, df, sorted);
    },
    filter(predicate: GridPredicate): GridDataSource | undefined {
      const col = df.columns.find((c) => c.name === predicate.column);
      if (!col) return undefined;
      const base = order ?? identityOrder(df.rowCount);
      const filtered = base.filter((rowIndex) => matchesPredicate(col.values[rowIndex] ?? null, predicate));
      return buildSource(`${id}:filtered`, df, filtered);
    },
  };
}

/** Wraps a materialized, columnar DataFrame (lib/ml/preprocessing/types.ts) as a GridDataSource.
 *  Sort/filter are synchronous in-memory permutations — cheap for PrepFlow's preview sizes,
 *  not intended for multi-million-row frames (use engineSource for those once chunk 5 lands). */
export function dataFrameSource(id: string, df: DataFrame): GridDataSource {
  return buildSource(id, df, null);
}
