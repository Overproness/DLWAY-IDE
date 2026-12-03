import type { DataHubCell } from "./types";

/** Above this approximate size, a parsed dataset is too big to persist inline in the
 * localStorage project manifest — the full data spills to OPFS instead (see DataHub's
 * emitToRegistry), and only a preview is kept in the manifest. */
export const INLINE_MANIFEST_CAP_BYTES = 256 * 1024;
export const INLINE_SPILL_PREVIEW_ROWS = 50;

/** Cheap proxy for serialized JSON size — avoids JSON.stringify-ing potentially large arrays just to measure them. */
export function approxInlineSizeBytes(headers: string[], rows: DataHubCell[][]): number {
  return (
    headers.join("").length +
    rows.reduce((sum, row) => sum + row.join("").length + 8, 0)
  );
}

export function shouldSpillInline(headers: string[], rows: DataHubCell[][]): boolean {
  return approxInlineSizeBytes(headers, rows) > INLINE_MANIFEST_CAP_BYTES;
}
