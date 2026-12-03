// dashboard/aggregateCursor.ts
import type { CursorDataSource, DataHubCell } from "@/lib/dataHub/types";
import { openCursorForSource } from "@/lib/dataHub/cursor";
import { cellOf } from "./aggFns";

const CHUNK_SIZE = 5000;

export interface AggregateResult {
  chartData: { name: string; [measure: string]: number | string }[];
  rowsProcessed: number;
  totalRows: number;
}

export async function aggregateCursorDataset(
  source: CursorDataSource,
  groupByField: string,
  measureFields: string[],
  onProgress?: (processed: number, total: number) => void,
  signal?: AbortSignal,
): Promise<AggregateResult> {
  const cursor = await openCursorForSource(source);
  const total = cursor.totalRows;
  const grouped = new Map<string, Record<string, number>>();

  for (let start = 0; start < total; start += CHUNK_SIZE) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const end = Math.min(start + CHUNK_SIZE, total);
    const rows = await cursor.getRows(start, end); // seeks via RowIndex, doesn't load whole file

    for (const row of rows) {
      const rec: Record<string, DataHubCell> = {};
      cursor.headers.forEach((h, i) => { rec[h] = row[i]; });

      const key = String(rec[groupByField] ?? "");
      if (!grouped.has(key)) {
        const init: Record<string, number> = {};
        measureFields.forEach((m) => { init[m] = 0; });
        grouped.set(key, init);
      }
      const g = grouped.get(key)!;
      measureFields.forEach((m) => { g[m] += Number(cellOf(rec, m)) || 0; });
    }

    onProgress?.(end, total);
    // yield to the event loop between chunks so the UI stays responsive
    await new Promise((r) => setTimeout(r, 0));
  }

  const chartData = Array.from(grouped.entries()).map(([name, vals]) => ({
    name,
    ...vals,
  }));

  return { chartData, rowsProcessed: total, totalRows: total };
}