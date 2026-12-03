// dashboard/writeback.ts
// Write-back from a dashboard: a table the viewer edits (a target, a forecast, an override) and saves back to a dataset. Pure: it says whether a person may save, checks every edit against the
// table (only the columns the author made editable, a value that fits the column, a row that exists), and gives the table that results with a list of what changed. Saving it as a new version
// of the dataset, with the check that nobody saved in between, is writebackSave.ts.
import type { CellValue, ColumnType, DataFrame } from "@/lib/ml/preprocessing/types";

export interface WritebackConfig {
  /** The columns that say which row is which (a region, an order id). */
  keyColumns: string[];
  /** The columns the viewer may change. The keys never are. */
  editableColumns: string[];
  /** Whether a viewer can add a row. */
  allowNewRows?: boolean;
  /** The people or roles who may save. Nobody listed: anyone who can open the dashboard. */
  editors?: string[];
}

export interface WritebackEdit {
  key: Record<string, CellValue>;
  column: string;
  value: unknown;
}

export interface WritebackChange {
  kind: "cell" | "row";
  key: Record<string, CellValue>;
  column?: string;
  from?: CellValue;
  to: CellValue;
}

export type WritebackPlan =
  | { ok: true; df: DataFrame; changes: WritebackChange[]; unchanged: number }
  | { ok: false; message: string; problems: string[] };

const norm = (s: string): string => s.trim().toLowerCase();

/** Whether this person, with these roles, may save. */
export function mayWriteBack(config: Pick<WritebackConfig, "editors">, person: string, roles: readonly string[] = []): boolean {
  const editors = (config.editors ?? []).map(norm).filter(Boolean);
  if (editors.length === 0) return true;
  const mine = new Set([norm(person), ...roles.map(norm)]);
  return editors.some((e) => mine.has(e));
}

/** A value the viewer typed, as the column holds it. An empty entry clears the cell. */
export function coerceValue(value: unknown, type: ColumnType): { ok: true; value: CellValue } | { ok: false; reason: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === "string" && value.trim() === "") return { ok: true, value: null };
  switch (type) {
    case "float64":
    case "int64": {
      const n = typeof value === "number" ? value : Number(String(value).trim().replace(/,/g, ""));
      if (!Number.isFinite(n)) return { ok: false, reason: `“${String(value)}” is not a number` };
      if (type === "int64" && !Number.isInteger(n)) return { ok: false, reason: `“${String(value)}” is not a whole number` };
      return { ok: true, value: n };
    }
    case "boolean": {
      if (typeof value === "boolean") return { ok: true, value };
      const t = norm(String(value));
      if (["true", "yes", "y", "1"].includes(t)) return { ok: true, value: true };
      if (["false", "no", "n", "0"].includes(t)) return { ok: true, value: false };
      return { ok: false, reason: `“${String(value)}” is not yes or no` };
    }
    case "datetime": {
      const ms = typeof value === "number" ? value : Date.parse(String(value));
      return Number.isFinite(ms) ? { ok: true, value: ms } : { ok: false, reason: `“${String(value)}” is not a date` };
    }
    default:
      return { ok: true, value: typeof value === "string" ? value : String(value) };
  }
}

const keyText = (cells: readonly CellValue[]): string => JSON.stringify(cells.map((c) => (c === null || c === undefined ? null : String(c))));

/** What the viewer's edits make of the table, or why they can't be saved. All or nothing: one bad entry and nothing is written. */
export function planWriteback(df: DataFrame, config: WritebackConfig, edits: readonly WritebackEdit[], newRows: readonly Record<string, unknown>[] = []): WritebackPlan {
  const problems: string[] = [];
  const columns = new Map(df.columns.map((c) => [c.name, c]));
  for (const k of config.keyColumns) if (!columns.has(k)) problems.push(`The key column “${k}” is not in the table.`);
  if (config.keyColumns.length === 0) problems.push("Pick the key column that says which row is which.");
  if (problems.length > 0) return { ok: false, message: problems[0], problems };
  const editable = new Set(config.editableColumns.filter((c) => !config.keyColumns.includes(c)));

  const where = new Map<string, number[]>();
  for (let r = 0; r < df.rowCount; r++) {
    const text = keyText(config.keyColumns.map((k) => columns.get(k)!.values[r]));
    where.set(text, [...(where.get(text) ?? []), r]);
  }

  // The last entry for a cell is the one that counts.
  const latest = new Map<string, WritebackEdit>();
  for (const edit of edits) latest.set(`${keyText(config.keyColumns.map((k) => edit.key[k] ?? null))}\u0000${edit.column}`, edit);

  const out = df.columns.map((c) => ({ ...c, values: [...c.values] }));
  const byName = new Map(out.map((c) => [c.name, c]));
  const changes: WritebackChange[] = [];
  let unchanged = 0;

  for (const edit of latest.values()) {
    const col = columns.get(edit.column);
    if (!col) { problems.push(`There is no column “${edit.column}”.`); continue; }
    if (!editable.has(edit.column)) { problems.push(`“${edit.column}” can't be edited here.`); continue; }
    const rows = where.get(keyText(config.keyColumns.map((k) => edit.key[k] ?? null)));
    const label = config.keyColumns.map((k) => String(edit.key[k] ?? "")).join(" / ");
    if (!rows) { problems.push(`There is no row “${label}” in the table any more.`); continue; }
    if (rows.length > 1) { problems.push(`More than one row is called “${label}”, so the key doesn't pick one.`); continue; }
    const coerced = coerceValue(edit.value, col.type);
    if (!coerced.ok) { problems.push(`${edit.column} for ${label}: ${coerced.reason}.`); continue; }
    const row = rows[0];
    const was = col.values[row] ?? null;
    if (was === coerced.value || String(was) === String(coerced.value)) { unchanged++; continue; }
    byName.get(edit.column)!.values[row] = coerced.value;
    changes.push({ kind: "cell", key: Object.fromEntries(config.keyColumns.map((k) => [k, columns.get(k)!.values[row] ?? null])), column: edit.column, from: was, to: coerced.value });
  }

  let added = 0;
  for (const values of newRows) {
    if (!config.allowNewRows) { problems.push("Adding rows isn't allowed on this table."); break; }
    const cells: CellValue[] = [];
    let valid = true;
    for (const c of df.columns) {
      const coerced = coerceValue(values[c.name], c.type);
      if (!coerced.ok) { problems.push(`${c.name} of the new row: ${coerced.reason}.`); valid = false; break; }
      if (!editable.has(c.name) && !config.keyColumns.includes(c.name) && coerced.value !== null) { problems.push(`“${c.name}” can't be filled in on a new row.`); valid = false; break; }
      cells.push(coerced.value);
    }
    if (!valid) continue;
    const text = keyText(config.keyColumns.map((k) => cells[df.columns.findIndex((c) => c.name === k)]));
    if (config.keyColumns.some((k) => cells[df.columns.findIndex((c) => c.name === k)] === null)) { problems.push("A new row needs a value for every key column."); continue; }
    if (where.has(text)) { problems.push(`A row “${config.keyColumns.map((k) => String(values[k] ?? "")).join(" / ")}” is already in the table.`); continue; }
    where.set(text, [df.rowCount + added]);
    out.forEach((c, i) => c.values.push(cells[i]));
    added++;
    changes.push({ kind: "row", key: Object.fromEntries(config.keyColumns.map((k) => [k, cells[df.columns.findIndex((c) => c.name === k)]])), to: null });
  }

  if (problems.length > 0) return { ok: false, message: problems[0], problems };
  return { ok: true, df: { rowCount: df.rowCount + added, columns: out }, changes, unchanged };
}

/** A line for the activity log and the version's label: "3 cells changed, 1 row added". */
export function describeChanges(changes: readonly WritebackChange[]): string {
  const cells = changes.filter((c) => c.kind === "cell").length;
  const rows = changes.length - cells;
  return [cells > 0 ? `${cells} cell${cells === 1 ? "" : "s"} changed` : "", rows > 0 ? `${rows} row${rows === 1 ? "" : "s"} added` : ""].filter(Boolean).join(", ") || "nothing changed";
}
