// "Say what will happen": one plain line each for what a step did to the table it received, worked out from the two tables themselves rather than from the tool, so every tool
// gets it without writing anything: how many rows and columns it removed or added, whether it only moved rows around, and how many cells it changed, with one real example.
// It is about the rows in the preview, which may be a part of the table, and the form says so.

import type { CellValue, DataFrame } from "../../ml/preprocessing/types";

/** More new columns than this and the step says so: a pivot of a column with thousands of different values makes a table nobody can read. */
const MANY_COLUMNS = 50;

const n = (value: number) => value.toLocaleString();
const plural = (count: number, one: string, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;
const blank = (v: CellValue | undefined) => v === null || v === undefined || v === "";
const same = (a: CellValue | undefined, b: CellValue | undefined) => (blank(a) || blank(b) ? blank(a) && blank(b) : String(a) === String(b));
const list = (names: string[], max = 4) => (names.length <= max ? names.join(", ") : `${names.slice(0, max).join(", ")} and ${n(names.length - max)} more`);

function shown(v: CellValue | undefined): string {
  if (blank(v)) return "empty";
  const text = String(v);
  return `“${text.length > 24 ? `${text.slice(0, 23)}…` : text}”`;
}

/** The same values in a different order. */
function sameValues(a: readonly CellValue[], b: readonly CellValue[]): boolean {
  const counts = new Map<string, number>();
  for (const v of a) counts.set(blank(v) ? "\u0000" : String(v), (counts.get(blank(v) ? "\u0000" : String(v)) ?? 0) + 1);
  for (const v of b) {
    const key = blank(v) ? "\u0000" : String(v);
    const left = counts.get(key);
    if (!left) return false;
    counts.set(key, left - 1);
  }
  return true;
}

/** What a step did to the table it received, as sentences. Empty when it changed nothing worth saying. */
export function describeStepEffect(before: DataFrame, after: DataFrame): string[] {
  const lines: string[] = [];

  if (after.rowCount < before.rowCount) lines.push(`Removes ${plural(before.rowCount - after.rowCount, "row")} (${n(before.rowCount)} → ${n(after.rowCount)}).`);
  else if (after.rowCount > before.rowCount) lines.push(`Adds ${plural(after.rowCount - before.rowCount, "row")} (${n(before.rowCount)} → ${n(after.rowCount)}).`);

  const beforeNames = before.columns.map((c) => c.name);
  const afterNames = after.columns.map((c) => c.name);
  let removed = beforeNames.filter((c) => !afterNames.includes(c));
  let added = afterNames.filter((c) => !beforeNames.includes(c));
  let renamed = false;
  // Columns that kept their place and got another name are renamed, not removed and added.
  if (removed.length > 0 && removed.length === added.length && beforeNames.length === afterNames.length) {
    const renames: string[] = [];
    for (let i = 0; i < beforeNames.length; i++) if (beforeNames[i] !== afterNames[i] && removed.includes(beforeNames[i]) && added.includes(afterNames[i])) renames.push(`${beforeNames[i]} → ${afterNames[i]}`);
    if (renames.length === removed.length) {
      lines.push(`Renames ${plural(renames.length, "column")}: ${list(renames, 3)}.`);
      removed = [];
      added = [];
      renamed = true;
    }
  }
  if (removed.length > 0) lines.push(`Keeps ${n(beforeNames.length - removed.length)} of ${plural(beforeNames.length, "column")}; removes ${list(removed)}.`);
  if (added.length > 0) lines.push(`Adds ${plural(added.length, "column")}: ${list(added)}.${added.length > MANY_COLUMNS ? ` That is a lot of columns. Check that what the new columns come from has few different values.` : ""}`);
  if (!renamed && removed.length === 0 && added.length === 0 && beforeNames.length === afterNames.length && beforeNames.some((c, i) => c !== afterNames[i])) lines.push("Puts the columns in a new order.");

  // Cells: only when the rows line up one to one.
  if (before.rowCount === after.rowCount && before.rowCount > 0) {
    const beforeBy = new Map(before.columns.map((c) => [c.name, c]));
    const moved: string[] = [];
    const changed: { column: string; count: number; row: number }[] = [];
    for (const column of after.columns) {
      const was = beforeBy.get(column.name);
      if (!was) continue;
      let count = 0;
      let first = -1;
      for (let i = 0; i < column.values.length; i++) {
        if (!same(was.values[i], column.values[i])) {
          count++;
          if (first < 0) first = i;
        }
      }
      if (count === 0) continue;
      if (sameValues(was.values, column.values)) moved.push(column.name);
      else changed.push({ column: column.name, count, row: first });
    }
    if (changed.length > 0) {
      const total = changed.reduce((sum, c) => sum + c.count, 0);
      const example = changed[0];
      const was = beforeBy.get(example.column)!.values[example.row];
      const now = after.columns.find((c) => c.name === example.column)!.values[example.row];
      lines.push(`Changes ${plural(total, "cell")} in ${list(changed.map((c) => c.column))}. For example ${example.column}, row ${n(example.row + 1)}: ${shown(was)} → ${shown(now)}.`);
    } else if (moved.length > 0) lines.push("Puts the rows in a new order.");
  }
  return lines;
}
