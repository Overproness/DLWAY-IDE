import type { DataHubCell, DataSource, ParsedDataset } from "@/lib/dataHub/types";
import { useAccountStore } from "@/lib/account-store";
import { assertWholeReadable, openCursorForSource, type DatasetCursor } from "@/lib/dataHub/cursor";

export interface ResolvedDatasetSample {
  parsed: ParsedDataset;
  /** Real row count when known (cursor-backed); otherwise parsed.rows.length. */
  totalRows: number;
  sourceKind: "file" | "databaseQuery";
}

// Read granularity for readCursorFully below — not a row cap, just how many rows are pulled per
// seek-and-parse before yielding back to the event loop. Same value Dashboard's
// aggregateCursorDataset (components/studio/dashboard/aggregateCursor.tsx) already uses for the
// same reason: big enough to make real progress per chunk, small enough that no single chunk's
// parse work blocks the UI thread long enough to feel like a freeze.
const CURSOR_READ_CHUNK_SIZE = 5000;

/**
 * Reads a cursor's *entire* row range in yielding chunks — the same chunk-and-yield technique
 * Dashboard's aggregateCursorDataset already uses for its full-dataset aggregates — instead of
 * one blocking read or an arbitrary small sample. Each chunk is fetched via the cursor's existing
 * byte-offset seek (`getRows`, cheap — never re-reads the whole file), appended, then control is
 * yielded back to the browser (`setTimeout(0)`) before the next chunk, so a very large file is
 * read without the tab ever appearing to hang. The result is still assembled as one in-memory
 * array at the end — every PrepFlow transform and Model Builder codegen path operates on a
 * materialized DataFrame today, so this is bounded by actual browser memory, not by an artificial
 * ceiling below it. (Making the transforms themselves operate incrementally per chunk, so nothing
 * is ever fully materialized even mid-pipeline, is a much larger follow-up — most of the ~90
 * transforms would need fit() rewritten as a mergeable, order-independent accumulator, which
 * isn't safe to do mechanically for anything statistic-based like exact median/mode.)
 */
export async function readCursorFully(
  cursor: Pick<DatasetCursor, "totalRows" | "getRows">,
  onProgress?: (rowsRead: number, totalRows: number) => void,
): Promise<DataHubCell[][]> {
  const rows: DataHubCell[][] = [];
  const total = cursor.totalRows;
  for (let start = 0; start < total; start += CURSOR_READ_CHUNK_SIZE) {
    const end = Math.min(start + CURSOR_READ_CHUNK_SIZE, total);
    rows.push(...(await cursor.getRows(start, end)));
    onProgress?.(end, total);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return rows;
}

/** Fetches a sampled preview for a live-database-backed source via the studio API. */
export async function fetchDatabasePreview(
  connectionId: string,
  tableRef: unknown,
  limit: number,
): Promise<ParsedDataset> {
  const token = await useAccountStore.getState().getValidToken();
  if (!token) throw new Error("Sign in is required to fetch a database preview.");
  const response = await fetch(
    `/api/studio/database/connections/${connectionId}/preview`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ tableRef, limit, format: "json" }),
    },
  );
  if (!response.ok) throw new Error(`Preview request failed with ${response.status}`);
  return (await response.json()) as ParsedDataset;
}

/**
 * Resolves a Data Hub DataSource into a sampled {headers, rows} + real row count, handling all
 * three storage shapes (inline-ready, cursor-backed on OPFS, query-backed-but-unfetched
 * database source). Shared by useDatasetBridge and useAttachedDatasetsBridge (every Source node
 * on the PrepFlow canvas resolves through here), so this logic exists in one place instead of
 * being duplicated per consumer.
 */
export async function resolveDataSourceSample(
  source: DataSource,
  onProgress?: (rowsRead: number, totalRows: number) => void,
): Promise<ResolvedDatasetSample | null> {
  const sourceKind = source.sourceKind ?? (source.queryBacked ? "databaseQuery" : "file");

  if (source.access === "cursor") {
    // Full read, not a sample — see readCursorFully's doc comment above for the chunking
    // technique and its limits. A table the data engine reads because the page cannot hold it is not read whole.
    assertWholeReadable(source, "PrepFlow");
    const cursor = await openCursorForSource(source);
    const rows = await readCursorFully(cursor, onProgress);
    return { parsed: { headers: cursor.headers, rows }, totalRows: cursor.totalRows, sourceKind };
  }

  const parsed = source.parsed ?? { headers: source.headers ?? [], rows: source.rows ?? [] };
  if (parsed.headers.length && parsed.rows.length) {
    return { parsed, totalRows: parsed.rows.length, sourceKind };
  }

  if (source.queryBacked && source.connectionId && source.tableRef) {
    // Live DB query sources still go through a bounded preview here: PrepFlow's graph runner has
    // no batched-query execution path the way Model Builder's training codegen does
    // (dlway.datasetBatches() — see tfCodeGenerator.ts) — paging an arbitrarily large live query
    // through every transform step would need that same batching built into graphRunner.ts,
    // which is separate follow-up work, not a gap in this function.
    const dbParsed = await fetchDatabasePreview(source.connectionId, source.tableRef, 5000);
    return { parsed: dbParsed, totalRows: dbParsed.rows.length, sourceKind };
  }

  return null;
}
