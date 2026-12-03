// Import mode for a database table (design artboard 15b: "live · query folding ⚡ / snapshot").
//
//  - live:     the current behavior — a small preview is persisted, but the DataSource is marked
//              queryBacked so Dashboard / CodeEditor / the training worker stream the *full* table
//              live through the 15-minute HMAC token. The persisted rows are just a fast preview.
//  - snapshot: a bounded copy — up to SNAPSHOT_MAX_ROWS rows are fetched and persisted, and the
//              DataSource is NOT queryBacked, so every consumer reads the copied rows. Static and
//              versioned, no live token dependency (so it also survives a reload cleanly, unlike
//              a live import whose token dies — see mergeDataRegistry.ts).
//
// This app can't fold arbitrary transforms down to the source (only the aggregate GROUP-BY
// pushdown), so "live query folding" is really "live streaming, transformed locally" — the pill
// label follows 15b's wording, the behavior is the honest version.

export type DatabaseImportMode = "live" | "snapshot";

/** Cap for a snapshot copy — enough to be a real working dataset, bounded so a huge table can't
 *  blow the OPFS blob / manifest. A table larger than this still snapshots, just truncated (the
 *  UI says so). */
export const SNAPSHOT_MAX_ROWS = 25_000;

const LIVE_PREVIEW_ROWS = 200;

export interface ResolvedImportMode {
  /** Row limit to request from the /preview route. */
  previewLimit: number;
  /** Whether the resulting DataSource keeps the live query-backed token path. */
  queryBacked: boolean;
}

export function resolveImportMode(mode: DatabaseImportMode): ResolvedImportMode {
  if (mode === "snapshot") {
    return { previewLimit: SNAPSHOT_MAX_ROWS, queryBacked: false };
  }
  return { previewLimit: LIVE_PREVIEW_ROWS, queryBacked: true };
}
