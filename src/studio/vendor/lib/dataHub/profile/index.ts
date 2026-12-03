// Dispatches between the DuckDB-backed profiler (lib/dataHub/engine/profile.ts) and the original
// JS one (lib/dataHub/eda.ts) — both produce the same ColumnProfile[] shape, so callers and
// EDAPanel.tsx don't need to know which one ran. Which branch a given dataset should take (has a
// Parquet asset vs. inline preview array) is a decision that belongs to whatever wires this into
// a live dataset — not yet wired, since nothing produces a Parquet asset in the live app yet
// (chunk 5's engine isn't hooked into ingest). Both source shapes are accepted explicitly instead
// so this dispatcher is usable the moment that wiring lands, without changing its own signature.

import type { ColumnProfile } from "../eda";
import { profileTable } from "../eda";
import { profileTableSql } from "../engine/profile";
import type { EngineColumn, EngineHandle } from "../engine/types";
import type { DataHubCell } from "../types";
import { profileTypedTable } from "./localTable";

export interface DuckDbProfileSource {
  kind: "duckdb";
  engine: EngineHandle;
  /** FROM-clause table reference — a duckdbReader(...) expression or a real table name. */
  tableSql: string;
  columns: EngineColumn[];
  /** Profile only the first this-many rows (a quick look), not the whole table. */
  sampleRows?: number;
}

export interface JsProfileSource {
  kind: "js";
  headers: string[];
  rows: DataHubCell[][];
  /** Known types and complete rows: use full-table, SQL-compatible statistics. */
  columns?: EngineColumn[];
  /** Profile only the first this-many rows (a quick look), not all of them. */
  sampleRows?: number;
}

export type ProfileSource = DuckDbProfileSource | JsProfileSource;

export async function profileDataset(source: ProfileSource): Promise<ColumnProfile[]> {
  const limit = source.sampleRows && source.sampleRows > 0 ? Math.floor(source.sampleRows) : 0;
  if (source.kind === "duckdb") {
    return profileTableSql(source.engine, limit ? `(SELECT * FROM ${source.tableSql} LIMIT ${limit})` : source.tableSql, source.columns);
  }
  const rows = limit ? source.rows.slice(0, limit) : source.rows;
  return source.columns ? profileTypedTable(source.headers, rows, source.columns) : profileTable(source.headers, rows);
}
