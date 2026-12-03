import type { AdapterPreviewOptions, DatabaseRowsResult } from "./types";
import { SNAPSHOT_MAX_ROWS } from "./snapshotMode";

/** Read a bounded copy through the batch API, never the 1,000-row preview API.
 * Prefer key order with a fixed upper bound; sources without keys use position.
 * One extra row distinguishes a complete copy at the cap from a truncated one. */
export async function readDatabaseSnapshot(
  query: (options: AdapterPreviewOptions) => Promise<DatabaseRowsResult>,
  maxRows = SNAPSHOT_MAX_ROWS,
): Promise<DatabaseRowsResult & { truncated: boolean; consistency: "key" | "offset" }> {
  let offset = 0;
  let keyset: AdapterPreviewOptions["keyset"] = {};
  let result: DatabaseRowsResult | null = null;
  const rows: DatabaseRowsResult["rows"] = [];
  let consistency: "key" | "offset" = "offset";
  while (rows.length <= maxRows) {
    const page = await query({ limit: Math.min(5000, maxRows + 1 - rows.length), offset, keyset });
    result ??= page;
    if (JSON.stringify(page.headers) !== JSON.stringify(result.headers)) throw new Error("The table's columns changed while reading the snapshot. Try again.");
    rows.push(...page.rows);
    if (page.paging?.consistency === "key") {
      consistency = "key";
      const after = page.paging.nextAfter;
      if (!after || rows.length > maxRows) break;
      if (JSON.stringify(after) === JSON.stringify(keyset?.after)) throw new Error("The database did not advance to the next page.");
      keyset = { columns: page.paging.keyColumns, after, upTo: page.paging.upTo ?? undefined };
    } else {
      if (page.nextOffset == null || rows.length > maxRows) break;
      if (!page.rows.length || page.nextOffset <= offset) throw new Error("The database did not advance to the next page.");
      offset = page.nextOffset;
      keyset = undefined;
    }
  }
  const selected = rows.slice(0, maxRows);
  return { ...result!, rows: selected, records: selected.map(row => Object.fromEntries(result!.headers.map((name, i) => [name, row[i]]))), nextOffset: null, truncated: rows.length > maxRows, consistency };
}
