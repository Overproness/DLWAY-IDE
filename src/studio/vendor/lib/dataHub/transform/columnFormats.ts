// Which display formats a recipe leaves on its result, so Apply can save them with the new version. A Format step never
// changes a value, so when a recipe runs as SQL there is no table in memory to carry the format on (the JavaScript path
// carries it in DataFrame.metadata). Both paths therefore get the answer the same way: read it off the steps.
//
// Only the steps that change which column a format belongs to are followed — Format itself, Rename, and Choose columns.
// A format on a column that no longer exists in the result is dropped.

import { formatSpecFromParams } from "../../ml/preprocessing/transforms/structural/formatColumn";
import { resolveFormatSpec, type ColumnFormatSpec } from "../../ml/preprocessing/columnFormat";
import type { DataFrame, PipelineStep } from "../../ml/preprocessing/types";
import { quoteIdent } from "../engine/sql";
import type { EngineHandle } from "../engine/types";

export type ColumnFormats = Record<string, ColumnFormatSpec>;

export function deriveColumnFormats(steps: readonly PipelineStep[], outputColumns: readonly string[], base: ColumnFormats = {}): ColumnFormats {
  let formats: ColumnFormats = { ...base };
  for (const step of steps) {
    if (!step.enabled) continue;
    const params = step.params as Record<string, unknown>;
    switch (step.transformId) {
      case "format-column": {
        const column = typeof params.column === "string" ? params.column : "";
        if (!column) break;
        const spec = formatSpecFromParams(params);
        if (spec) formats[column] = spec;
        else delete formats[column];
        break;
      }
      case "rename-column": {
        const renames = (Array.isArray(params.renames) ? params.renames : []) as { oldName?: string; newName?: string }[];
        const next: ColumnFormats = { ...formats };
        for (const { oldName, newName } of renames) {
          if (!oldName || !newName || oldName === newName || !(oldName in formats)) continue;
          delete next[oldName];
          next[newName] = formats[oldName];
        }
        formats = next;
        break;
      }
      case "column-select": {
        const columns = new Set(Array.isArray(params.columns) ? (params.columns as string[]) : []);
        if (columns.size === 0) break;
        formats = Object.fromEntries(Object.entries(formats).filter(([name]) => (params.action === "keep" ? columns.has(name) : !columns.has(name))));
        break;
      }
    }
  }
  const present = new Set(outputColumns);
  return Object.fromEntries(Object.entries(formats).filter(([name]) => present.has(name)));
}

/** The same table carrying `formats` in its metadata, which is where the grid reads them. The table itself is returned when there are no
 *  formats to add, so a caller memoizing on it keeps its identity. A format already on the table (a Format step that ran) wins. */
export function withColumnFormats(df: DataFrame, formats: ColumnFormats | undefined): DataFrame {
  if (!formats || Object.keys(formats).length === 0) return df;
  const names = new Set(df.columns.map((c) => c.name));
  const usable = Object.fromEntries(Object.entries(formats).filter(([name]) => names.has(name)));
  if (Object.keys(usable).length === 0) return df;
  const existing = (df.metadata?.columnFormats as ColumnFormats | undefined) ?? {};
  return { ...df, metadata: { ...df.metadata, columnFormats: { ...usable, ...existing } } };
}

/** A percentage format that was left to "decide from the data" needs the finished column to decide. On the SQL path no
 *  table is in memory, so it is asked of the saved file. Anything that can't be asked is left as "auto": a reader then
 *  decides from the rows it has. `tableSql` is a FROM-clause reference to the result (already registered with the engine). */
export async function resolveAutoPercentages(engine: EngineHandle, tableSql: string, formats: ColumnFormats): Promise<ColumnFormats> {
  const open = Object.entries(formats).filter(([, spec]) => spec.kind === "percentage" && spec.percentageStored === "auto");
  if (open.length === 0) return formats;
  const resolved = { ...formats };
  for (const [column, spec] of open) {
    try {
      const result = await engine.query(`SELECT max(abs(TRY_CAST(${quoteIdent(column)} AS DOUBLE))) AS m FROM ${tableSql}`);
      const largest = Number(result.rows[0]?.[0] ?? 0);
      resolved[column] = resolveFormatSpec(spec, Number.isFinite(largest) ? [largest] : []);
    } catch {
      // keep "auto"
    }
  }
  return resolved;
}
