import type { DatabaseRowsResult } from "./types";

export async function rowsToArrowIPC(result: DatabaseRowsResult): Promise<Uint8Array> {
  const arrow = await import("apache-arrow");
  const arrays: Record<string, (string | number)[]> = {};
  result.headers.forEach((header) => {
    arrays[header] = result.records.map((record) => record[header] ?? "");
  });
  const table = arrow.tableFromArrays(arrays);
  const ipc = arrow.tableToIPC(table, "stream");
  return ipc instanceof Uint8Array ? ipc : new Uint8Array(ipc as ArrayBuffer);
}

export function databaseRowsToJson(result: DatabaseRowsResult) {
  return {
    headers: result.headers,
    rows: result.rows,
    records: result.records,
    columns: result.columns,
    rowCountEstimate: result.rowCountEstimate ?? null,
    nextOffset: result.nextOffset ?? null,
    paging: result.paging ?? null,
  };
}
