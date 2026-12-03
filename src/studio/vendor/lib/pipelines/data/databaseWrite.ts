// What a "Write to database" step needs to know without touching the network: how its settings read, what a dataset becomes when it is sent as rows, and how to say what was done.
// Pure, so the step's summary and settings form can use it without loading the code that talks to the server.

import { canWriteTo, WRITE_KINDS, type WriteKind } from "@/lib/database/write/policy";
import type { WriteCounts } from "@/lib/database/write/log";
import type { Cell } from "@/lib/database/write/sql";
import type { DataFrame } from "@/lib/ml/preprocessing/types";

/** The table a step writes to. For Postgres and SQL Server `schema` is the schema; for MySQL it is the database. */
export interface WriteTableRef {
  engine: string;
  schema?: string;
  name: string;
  displayName?: string;
}

export interface DatabaseWriteSettings {
  connectionId: string;
  table: WriteTableRef;
  kind: WriteKind;
  /** The columns that say which rows are the same row — for an upsert. */
  keyColumns?: string[];
}

export const WRITE_KIND_LABEL: Record<WriteKind, string> = {
  append: "Add the rows",
  upsert: "Update by key, add the rest",
  replace: "Replace the whole table",
};

export const WRITE_KIND_HELP: Record<WriteKind, string> = {
  append: "Every row is added. Writing the same rows twice adds them twice.",
  upsert:
    "A row whose key is already in the table replaces it; the others are added. The key has to be the table's primary key or a unique index. Writing the same rows twice changes nothing the second time.",
  replace:
    "Every existing row is removed and these rows put in their place, in one transaction, if anything fails, the old rows are still there. The one write that can't be undone by writing again.",
};

/** How the table is written to a person, and what is typed to confirm a write to it. */
export function writeTableLabel(table: Pick<WriteTableRef, "schema" | "name" | "displayName">): string {
  return table.schema ? `${table.schema}.${table.name}` : table.name;
}

/** Why these settings can't write anything, or null when they can. */
export function writeSettingsProblem(settings: DatabaseWriteSettings): string | null {
  if (!settings.connectionId.trim()) return "Choose a database connection.";
  if (!settings.table.name.trim() || !settings.table.engine.trim()) return "Choose the table to write to.";
  if (!canWriteTo(settings.table.engine)) return "A pipeline can write to Postgres, MySQL and SQL Server tables.";
  if (!(WRITE_KINDS as readonly string[]).includes(settings.kind)) return "Choose how the rows are written.";
  if (settings.kind === "upsert" && !(settings.keyColumns ?? []).some((c) => c.trim())) return "Name the key columns that say which rows are the same row.";
  return null;
}

/** A dataset as rows of plain values, in column order. A missing value, and a number that isn't one (NaN, infinity), go as empty. */
export function frameToWriteRows(df: DataFrame): { columns: string[]; rows: Cell[][] } {
  const columns = df.columns.map((column) => column.name);
  const rows: Cell[][] = [];
  for (let i = 0; i < df.rowCount; i++) {
    rows.push(
      df.columns.map((column) => {
        const value = column.values[i];
        if (value === undefined || value === null) return null;
        if (typeof value === "number") return Number.isFinite(value) ? value : null;
        return value;
      }),
    );
  }
  return { columns, rows };
}

/** What names this write, so asking again after a lost reply is recognised: the run and the step. */
export function writeIdFor(runId: string, nodeId: string): string {
  return `${runId}:${nodeId}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** One sentence for what a write did (or, for a preview, would do). */
export function describeWrite(kind: WriteKind, counts: WriteCounts, table: string, would = false): string {
  const rows = plural(counts.rows, "row");
  const tail = counts.duplicatesDropped > 0 ? ` (${plural(counts.duplicatesDropped, "row")} shared a key with a later row and were left out)` : "";
  if (kind === "append") return `${would ? "Would add" : "Added"} ${rows} to ${table}${tail}.`;
  if (kind === "replace") return `${would ? "Would replace" : "Replaced"} the ${plural(counts.deleted, "row")} of ${table} with ${rows}${tail}.`;
  return `${would ? "Would write" : "Wrote"} ${rows} to ${table}: ${counts.updated.toLocaleString()} ${would ? "replacing existing rows" : "replaced"}, ${counts.inserted.toLocaleString()} added${tail}.`;
}

/** What a write is about to do when nothing has counted it yet (no dry run): only the row count is known, so it says only what the kind of write does — never a breakdown it can't know. */
export function describePendingWrite(kind: WriteKind, rows: number, table: string): string {
  const n = plural(rows, "row");
  if (kind === "append") return `Would add ${n} to ${table}.`;
  if (kind === "replace") return `Would remove every row of ${table} and put ${n} in their place.`;
  return `Would write ${n} to ${table}: a row whose key is already there is replaced, the others are added.`;
}
