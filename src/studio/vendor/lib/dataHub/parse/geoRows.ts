import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

export interface GeoFeatureLike {
  type: string;
  geometry?: unknown;
  properties?: Record<string, unknown> | null;
}

function flattenProps(props: Record<string, unknown>, prefix = ""): Record<string, DataHubCell> {
  const flat: Record<string, DataHubCell> = {};
  for (const [key, value] of Object.entries(props ?? {})) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(flat, flattenProps(value as Record<string, unknown>, name));
    } else if (value == null) {
      flat[name] = "";
    } else if (typeof value === "object") {
      flat[name] = JSON.stringify(value);
    } else if (typeof value === "boolean") {
      flat[name] = value ? "true" : "false";
    } else {
      flat[name] = value as DataHubCell;
    }
  }
  return flat;
}

/** Flattens GeoJSON-style features into rows: one column per property, plus a `geometry` column holding GeoJSON geometry as a string. */
export function featuresToTable(features: GeoFeatureLike[]): ParsedTable {
  const flatRows: Record<string, DataHubCell>[] = features.map((f) => ({
    ...flattenProps(f.properties ?? {}),
    geometry: JSON.stringify(f.geometry ?? null),
  }));
  const propHeaders = Array.from(
    new Set(flatRows.flatMap((r) => Object.keys(r).filter((k) => k !== "geometry"))),
  );
  const headers = [...propHeaders, "geometry"];
  const rows = flatRows.map((r) => headers.map((h) => r[h] ?? ""));
  return { headers, rows };
}
