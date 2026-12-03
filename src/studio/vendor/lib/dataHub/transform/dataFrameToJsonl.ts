// JSON Lines serializer — one JSON object per row, mirroring dataFrameToCsv.ts's own shape and
// scope (pure, dependency-free, no Arrow dependency). Closes the Manifest tab's own disclosed
// "Parquet/JSONL export not built yet" note for the JSONL half — Parquet still needs a live
// DuckDB engine this export path has no other reason to depend on, a real, separate, still-open
// cost not paid here.

import type { DataFrame } from "../../ml/preprocessing/types";

export function dataFrameToJsonl(df: DataFrame): string {
  const lines: string[] = [];
  for (let i = 0; i < df.rowCount; i++) {
    const row: Record<string, unknown> = {};
    for (const col of df.columns) row[col.name] = col.values[i] ?? null;
    lines.push(JSON.stringify(row));
  }
  // Unlike CSV (which always has at least a header line), a zero-row JSONL export has nothing
  // meaningful to emit — a lone blank line isn't valid JSON and could trip up a strict
  // line-by-line JSONL reader that doesn't skip empty lines.
  return lines.length > 0 ? lines.join("\n") + "\n" : "";
}
