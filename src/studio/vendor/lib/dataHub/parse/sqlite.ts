import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import type { DataHubCell } from "../types";
import { runtimeAssetUrl } from "@/lib/ai/runtime-assets";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
  tableNames: string[];
}

/** The version of the sql.js wasm the web loads from the CDN. It must be the same minor version as the installed package: `__tests__/dataHub/sqlJsVersion.test.ts` fails when they drift apart (the desktop app hit that, decision D-34). */
export const SQLJS_VERSION = "1.14.1";
const SQLJS_CDN_BASE = `https://cdn.jsdelivr.net/npm/sql.js@${SQLJS_VERSION}/dist/`;
const DEFAULT_ROW_LIMIT = 100_000;

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

/** Lets tests point at the locally installed wasm instead of the CDN. */
export function resetSqlJsForTests(): void {
  sqlJsPromise = null;
}

function loadSqlJs(locateFile?: (file: string) => string): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs(locateFile ? { locateFile } : { locateFile: (f) => runtimeAssetUrl(SQLJS_CDN_BASE + f) });
  }
  return sqlJsPromise;
}

function listTables(db: Database): string[] {
  const result = db.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
  return result[0]?.values.map((row) => String(row[0])) ?? [];
}

function coerceValue(value: unknown): DataHubCell {
  if (typeof value === "number") return value;
  if (value == null) return "";
  if (value instanceof Uint8Array) return `<${value.length} bytes>`;
  return String(value);
}

function assertReadOnlySelect(query: string): string {
  const trimmed = query.trim().replace(/;+\s*$/, "");
  if (!/^select\s/i.test(trimmed)) throw new Error("Only SELECT queries are supported.");
  if (trimmed.includes(";")) throw new Error("Only a single statement is supported.");
  return trimmed;
}

export interface ParseSqliteOptions {
  tableName?: string;
  query?: string;
  rowLimit?: number;
  locateFile?: (file: string) => string;
}

/** Opens a SQLite database file and reads one table (or a read-only SELECT query). */
export async function parseSqlite(
  buffer: ArrayBuffer,
  options?: ParseSqliteOptions,
): Promise<ParsedTable> {
  const SQL = await loadSqlJs(options?.locateFile);
  const db = new SQL.Database(new Uint8Array(buffer));
  try {
    const tableNames = listTables(db);
    let sql: string;
    if (options?.query) {
      sql = assertReadOnlySelect(options.query);
    } else {
      const table = options?.tableName ?? tableNames[0];
      if (!table) return { headers: [], rows: [], tableNames };
      const quoted = table.replace(/"/g, '""');
      sql = `SELECT * FROM "${quoted}" LIMIT ${options?.rowLimit ?? DEFAULT_ROW_LIMIT}`;
    }
    // db.exec() omits a statement's result entirely when it produces zero rows,
    // which would silently drop headers for an empty table — use a prepared
    // statement instead, since getColumnNames() works before any step().
    const stmt = db.prepare(sql);
    try {
      const headers = stmt.getColumnNames();
      const rows: DataHubCell[][] = [];
      while (stmt.step()) {
        rows.push(stmt.get().map(coerceValue));
      }
      return { headers, rows, tableNames };
    } finally {
      stmt.free();
    }
  } finally {
    db.close();
  }
}
