// Pure, dependency-free. Serializes a PipelineRunner result back to bytes for storage when the
// JS-fallback execution path was taken (the SQL-folded path already produces Parquet directly
// via the engine). CSV, not Arrow IPC — every value type already has an obvious, lossless text
// form, and it keeps this file free of any Arrow dependency.

import type { DataFrame } from "../../ml/preprocessing/types";

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// A date-time is held as milliseconds; written as that number it would be read back as a plain number (or nothing), so it is written as the date it is.
function cellText(type: string, value: unknown): unknown {
  if (type === "datetime" && typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? value : d.toISOString();
  }
  return value;
}

export function dataFrameToCsv(df: DataFrame): string {
  const header = df.columns.map((c) => escapeCsvCell(c.name)).join(",");
  const lines = [header];
  for (let i = 0; i < df.rowCount; i++) {
    lines.push(df.columns.map((c) => escapeCsvCell(cellText(c.type, c.values[i]))).join(","));
  }
  return lines.join("\n") + "\n";
}
