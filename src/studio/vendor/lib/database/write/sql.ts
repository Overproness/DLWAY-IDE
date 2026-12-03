// The statements that put rows into a table, for each engine a pipeline can write to. Pure: they build text and a list of values and run nothing, so what is sent to a database
// can be read and tested without one.
//
// Every identifier (schema, table, column) is quoted for its engine, and every VALUE is a parameter — nothing a pipeline holds is ever pasted into the text of a statement. The
// names themselves are only ever columns that were checked against what the table really has (see execute.ts).

import type { WriteTarget } from "./policy";

export type WriteDialect = "postgres" | "mysql" | "mssql";
export type Cell = string | number | boolean | null;
export interface Statement {
  sql: string;
  params: Cell[];
}

export function quoteIdent(dialect: WriteDialect, id: string): string {
  if (dialect === "mysql") return `\`${id.replaceAll("`", "``")}\``;
  if (dialect === "mssql") return `[${id.replaceAll("]", "]]")}]`;
  return `"${id.replaceAll('"', '""')}"`;
}

/** schema.table, quoted. For MySQL the "schema" is the database. */
export function qualifiedName(dialect: WriteDialect, target: WriteTarget): string {
  return [target.schema, target.name]
    .filter((part): part is string => !!part)
    .map((part) => quoteIdent(dialect, part))
    .join(".");
}

const placeholder = (dialect: WriteDialect, n: number): string => (dialect === "postgres" ? `$${n}` : dialect === "mssql" ? `@p${n}` : "?");

/** The most parameters one statement may carry: SQL Server stops at 2,100; the others are far above what is useful. */
const MAX_PARAMS: Record<WriteDialect, number> = { postgres: 60_000, mysql: 60_000, mssql: 2_000 };
/** A VALUES list may hold at most 1,000 rows on SQL Server; the others take more but gain nothing from it. */
const MAX_VALUE_ROWS = 1_000;
/** Terms in one OR chain when counting which keys already exist. */
const MAX_KEY_TERMS = 200;

/** How many rows go into one INSERT / MERGE so the statement stays within what the engine accepts. */
export function rowsPerStatement(dialect: WriteDialect, columnCount: number): number {
  return Math.max(1, Math.min(MAX_VALUE_ROWS, Math.floor(MAX_PARAMS[dialect] / Math.max(1, columnCount))));
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function valuesList(dialect: WriteDialect, rows: Cell[][]): { text: string; params: Cell[] } {
  const params: Cell[] = [];
  const text = rows
    .map(
      (row) =>
        `(${row
          .map((cell) => {
            params.push(cell);
            return placeholder(dialect, params.length);
          })
          .join(", ")})`,
    )
    .join(", ");
  return { text, params };
}

const identList = (dialect: WriteDialect, names: string[]): string => names.map((name) => quoteIdent(dialect, name)).join(", ");

/** INSERT of these rows. */
export function insertStatement(dialect: WriteDialect, target: WriteTarget, columns: string[], rows: Cell[][]): Statement {
  const { text, params } = valuesList(dialect, rows);
  return { sql: `INSERT INTO ${qualifiedName(dialect, target)} (${identList(dialect, columns)}) VALUES ${text}`, params };
}

/**
 * Replace the row with the same key, add the rest. The key has to be unique in the table (checked before this is built): ON CONFLICT and ON DUPLICATE KEY act on a unique
 * index, and a key that isn't one would quietly add duplicates instead of replacing.
 */
export function upsertStatement(dialect: WriteDialect, target: WriteTarget, columns: string[], keyColumns: string[], rows: Cell[][]): Statement {
  const { text, params } = valuesList(dialect, rows);
  const table = qualifiedName(dialect, target);
  const keys = new Set(keyColumns);
  const updatable = columns.filter((column) => !keys.has(column));
  if (dialect === "postgres") {
    const action = updatable.length > 0 ? `DO UPDATE SET ${updatable.map((c) => `${quoteIdent(dialect, c)} = EXCLUDED.${quoteIdent(dialect, c)}`).join(", ")}` : "DO NOTHING";
    return { sql: `INSERT INTO ${table} (${identList(dialect, columns)}) VALUES ${text} ON CONFLICT (${identList(dialect, keyColumns)}) ${action}`, params };
  }
  if (dialect === "mysql") {
    // With nothing but key columns there is nothing to change; assigning a key to itself makes the statement a no-op for a row that exists.
    const assignments = (updatable.length > 0 ? updatable : [keyColumns[0]]).map((c) =>
      updatable.length > 0 ? `${quoteIdent(dialect, c)} = VALUES(${quoteIdent(dialect, c)})` : `${quoteIdent(dialect, c)} = ${quoteIdent(dialect, c)}`,
    );
    return { sql: `INSERT INTO ${table} (${identList(dialect, columns)}) VALUES ${text} ON DUPLICATE KEY UPDATE ${assignments.join(", ")}`, params };
  }
  const on = keyColumns.map((c) => `target.${quoteIdent(dialect, c)} = source.${quoteIdent(dialect, c)}`).join(" AND ");
  const matched = updatable.length > 0 ? ` WHEN MATCHED THEN UPDATE SET ${updatable.map((c) => `target.${quoteIdent(dialect, c)} = source.${quoteIdent(dialect, c)}`).join(", ")}` : "";
  const sourceValues = columns.map((c) => `source.${quoteIdent(dialect, c)}`).join(", ");
  return {
    sql: `MERGE INTO ${table} WITH (HOLDLOCK) AS target USING (VALUES ${text}) AS source (${identList(dialect, columns)}) ON ${on}${matched} WHEN NOT MATCHED THEN INSERT (${identList(dialect, columns)}) VALUES (${sourceValues});`,
    params,
  };
}

/** Remove every row of the table (not TRUNCATE, which MySQL won't undo with a rollback). */
export function deleteAllStatement(dialect: WriteDialect, target: WriteTarget): Statement {
  return { sql: `DELETE FROM ${qualifiedName(dialect, target)}`, params: [] };
}

/** How many of the table's rows have one of these keys — the rows an upsert would replace rather than add. */
export function existingKeysStatement(dialect: WriteDialect, target: WriteTarget, keyColumns: string[], keyRows: Cell[][]): Statement {
  const params: Cell[] = [];
  const terms = keyRows.map(
    (row) =>
      `(${keyColumns
        .map((column, i) => {
          params.push(row[i]);
          return `${quoteIdent(dialect, column)} = ${placeholder(dialect, params.length)}`;
        })
        .join(" AND ")})`,
  );
  return { sql: `SELECT COUNT(*) AS n FROM ${qualifiedName(dialect, target)} WHERE ${terms.join(" OR ")}`, params };
}

/** How many key rows go into one existence check. */
export function keyRowsPerCheck(dialect: WriteDialect, keyCount: number): number {
  return Math.max(1, Math.min(MAX_KEY_TERMS, Math.floor(MAX_PARAMS[dialect] / Math.max(1, keyCount))));
}
