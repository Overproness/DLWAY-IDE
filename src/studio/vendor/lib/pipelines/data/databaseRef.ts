// What a database refresh step needs to know without touching the network: how a table is named, what its settings must hold, and
// what makes two readings the same. Pure, so the step's summary and settings can use it without loading the reading code.

/** A table, view or collection of a saved connection — the shape DLWAY's database routes name one by. */
export interface DatabaseTableRef {
  engine: string;
  kind: "table" | "view" | "collection";
  database?: string;
  schema?: string;
  name: string;
  displayName?: string;
}

/** Read only the rows past where the last run got to, by a column that only grows. */
export interface DatabaseIncremental {
  /** A timestamp, date or number column that rises as rows are added or changed (an updated-at, an id). */
  column: string;
  /** How far back before the last position to start reading again, to catch rows that arrive late: minutes for a date or timestamp, the column's own units for a number. */
  overlap?: number;
}

export interface DatabaseRefreshSettings {
  connectionId: string;
  table: DatabaseTableRef;
  restartToken?: number;
  incremental?: DatabaseIncremental;
}

export const DEFAULT_DATABASE_ROWS = 100_000;
/** More than this is not held in a browser tab as rows. */
export const MAX_DATABASE_ROWS = 500_000;
/** The most rows the server hands over in one request. */
export const DATABASE_PAGE_ROWS = 5000;

/** How a table is written to a person: database.schema.name unless it has a display name of its own. */
export function tableLabel(table: Pick<DatabaseTableRef, "database" | "schema" | "name" | "displayName">): string {
  return table.displayName?.trim() || [table.database, table.schema, table.name].filter(Boolean).join(".");
}

/** Why these settings can't read anything, or null when they can. */
export function databaseSettingsProblem(settings: Pick<DatabaseRefreshSettings, "connectionId" | "table">): string | null {
  if (!settings.connectionId.trim()) return "Choose a database connection.";
  if (!settings.table.name.trim() || !settings.table.engine.trim()) return "Choose a table.";
  return null;
}

/** What the reading is of: the connection and the table, and the request to publish again. The row limit isn't part of it — a
 *  different limit that reads different rows is caught by their content. */
export function databaseSignature(settings: DatabaseRefreshSettings): string {
  const { engine, kind, database, schema, name } = settings.table;
  // The column that marks the position is part of what the reading is of; the overlap and the key it is read in order by are not (they change how, not what).
  return JSON.stringify({ db: settings.connectionId, table: { engine, kind, database: database ?? null, schema: schema ?? null, name }, restart: settings.restartToken ?? 0, ...(settings.incremental ? { incremental: settings.incremental.column } : {}) });
}
