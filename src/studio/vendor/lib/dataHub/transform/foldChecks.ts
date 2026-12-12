// The steps that check a table written as SQL: Assert not null, Assert value range and Assert unique values. The rows are the same whether the check holds or not (the step in memory
// hands the table back with a verdict), so the folder gives the table as it is and the verdict: the same PASS and FAIL lines the step writes (`notes`) and whether it held
// (`assertionPassed`), worked out by the engine from counts of the rows that break the rule. A graph then stops at a failed check set to "error" and goes on with one set to "warn",
// as in memory (lib/ml/preprocessing/transforms/validation/assertNotNull.ts, assertRange.ts, assertUnique.ts). Live proof in __tests__/live/checksFold.live.test.ts.
//
// What makes one refuse (the step then runs in memory): a range checked on a column that is not text, true/false or a number; a column named like a property every JavaScript object has
// (the step in memory keeps its columns in a list, so this is only about the engine's helper column `_rn`); a table that has a column called `_rn`.

import { quoteIdent } from "../engine/sql";
import { describe, numbered, type Described, type Folder, type Params } from "./foldWrangle";
import type { EngineHandle } from "../engine/types";
import type { FoldResult } from "./compileSql";

const one = async (engine: EngineHandle, sql: string): Promise<unknown[]> => (await engine.query(sql)).rows[0] ?? [];

/** Select items given names of their own: two items of one text (the whole count and a column's, when only one column is checked) would otherwise be one column to some readers. */
const named = (items: string[]): string => items.map((item, i) => `${item} AS _c${i}`).join(", ");

/** The columns a check was told to read: the chosen ones, or `every` when none is chosen. Null when the list holds anything but names. */
function chosenColumns(value: unknown, every: string[]): string[] | null {
  if (value === undefined || value === null) return every;
  if (!Array.isArray(value) || value.some((c) => typeof c !== "string")) return null;
  return (value as string[]).length > 0 ? (value as string[]) : every;
}

const rowsLine = (breaking: number): string => `${breaking.toLocaleString()} row${breaking === 1 ? "" : "s"} break${breaking === 1 ? "s" : ""} this rule now.`;
const missingLine = (name: string): string => `FAIL: column "${name}" is not in the table, so it cannot be checked`;
const passThrough = (fromSql: string): string => `SELECT * FROM (${fromSql})`;
const reserved = (d: Described): boolean => d.names.includes("_rn");

/** A cell the step counts as empty: nothing, or empty text. */
const blank = (column: string, d: Described): string => (d.kinds[column]?.kind === "text" ? `(${quoteIdent(column)} IS NULL OR ${quoteIdent(column)} = '')` : `(${quoteIdent(column)} IS NULL)`);

// ---- Assert not null ----------------------------------------------------------------------------------------------------------------------

const foldAssertNotNull: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  if (reserved(d)) return null;
  const columns = chosenColumns(p.columns, d.names);
  if (columns === null) return null;
  const state = { columns, failureMode: (p.failureMode as string | undefined) ?? "warn" };
  const present = columns.filter((c) => d.names.includes(c));
  const counted = present.length === 0 ? [0] : await one(engine, `SELECT ${named([`count(*) FILTER (WHERE ${present.map((c) => blank(c, d)).join(" OR ")})`, ...present.map((c) => `count(*) FILTER (WHERE ${blank(c, d)})`)])} FROM (${fromSql})`);
  const notes: string[] = [];
  let passed = true;
  const breaking = Number(counted[0] ?? 0);
  let at = 1;
  for (const column of columns) {
    if (!d.names.includes(column)) {
      notes.push(missingLine(column));
      passed = false;
      continue;
    }
    const empty = Number(counted[at++] ?? 0);
    if (empty > 0) {
      notes.push(`FAIL: "${column}" has ${empty} empty cell${empty === 1 ? "" : "s"}`);
      passed = false;
    }
  }
  if (passed) notes.push(`PASS: ${columns.length} column${columns.length === 1 ? " has" : "s have"} no empty cells`);
  notes.push(rowsLine(breaking));
  return { sql: passThrough(fromSql), state, notes, assertionPassed: passed } satisfies FoldResult;
};

// ---- Assert value range -------------------------------------------------------------------------------------------------------------------

const hasNumber = (v: unknown): v is number => typeof v === "number" && !Number.isNaN(v);

const foldAssertRange: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  if ((p.min !== undefined && p.min !== null && !hasNumber(p.min)) || (p.max !== undefined && p.max !== null && !hasNumber(p.max))) return null;
  if (p.inclusive !== undefined && p.inclusive !== null && typeof p.inclusive !== "boolean") return null;
  const [min, max] = [hasNumber(p.min) ? p.min : undefined, hasNumber(p.max) ? p.max : undefined];
  const inclusive = (p.inclusive as boolean | undefined) ?? true;
  if (min !== undefined && !Number.isFinite(min)) return null;
  if (max !== undefined && !Number.isFinite(max)) return null;
  const d = await describe(engine, fromSql);
  if (reserved(d)) return null;
  const numberColumns = d.names.filter((n) => d.kinds[n]?.kind === "number" || d.kinds[n]?.kind === "integer");
  const columns = chosenColumns(p.columns, numberColumns);
  if (columns === null) return null;
  const state = { columns, min, max, inclusive };
  const bound = (v: number): string => `CAST('${String(v)}' AS DOUBLE)`;
  // A number the step reads: not empty, and not NaN (NaN is a number that is outside nothing).
  const reads = (c: string): string => (d.kinds[c]?.floating ? `(${quoteIdent(c)} IS NOT NULL AND NOT isnan(${quoteIdent(c)}))` : `(${quoteIdent(c)} IS NOT NULL)`);
  const outside = (c: string): string => {
    const x = `CAST(${quoteIdent(c)} AS DOUBLE)`;
    const parts: string[] = [];
    if (min !== undefined) parts.push(inclusive ? `${x} < ${bound(min)}` : `${x} <= ${bound(min)}`);
    if (max !== undefined) parts.push(inclusive ? `${x} > ${bound(max)}` : `${x} >= ${bound(max)}`);
    return parts.length === 0 ? "false" : `(${reads(c)} AND (${parts.join(" OR ")}))`;
  };
  const checked = columns.filter((c) => d.names.includes(c) && numberColumns.includes(c));
  const kindName = (c: string): string | null => (d.kinds[c]?.kind === "text" ? "text" : d.kinds[c]?.kind === "boolean" ? "boolean" : null);
  for (const c of columns) if (d.names.includes(c) && !numberColumns.includes(c) && kindName(c) === null) return null;
  const counted = checked.length === 0 ? [0] : await one(engine, `SELECT ${named([`count(*) FILTER (WHERE ${checked.map(outside).join(" OR ")})`, ...checked.flatMap((c) => [`count(*) FILTER (WHERE ${outside(c)})`, `first(${quoteIdent(c)} ORDER BY _rn) FILTER (WHERE ${outside(c)})`])])} FROM (${numbered(fromSql)})`);
  const notes: string[] = [];
  let passed = true;
  let at = 1;
  for (const column of columns) {
    if (!d.names.includes(column)) {
      notes.push(missingLine(column));
      passed = false;
      continue;
    }
    if (!numberColumns.includes(column)) {
      notes.push(`FAIL: "${column}" holds ${kindName(column)}, not numbers, so it cannot be checked against a range`);
      passed = false;
      continue;
    }
    const violations = Number(counted[at++] ?? 0);
    const example = counted[at++];
    if (violations > 0) {
      notes.push(`FAIL: "${column}" has ${violations} out-of-range value(s) (e.g. ${Number(example)})`);
      passed = false;
    } else {
      notes.push(`PASS: "${column}" within [${min ?? "-∞"}, ${max ?? "+∞"}]`);
    }
  }
  notes.push(rowsLine(Number(counted[0] ?? 0)));
  return { sql: passThrough(fromSql), state, notes, assertionPassed: passed };
};

// ---- Assert unique values -----------------------------------------------------------------------------------------------------------------

const foldAssertUnique: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  if (p.compoundKey !== undefined && p.compoundKey !== null && typeof p.compoundKey !== "boolean") return null;
  const compound = (p.compoundKey as boolean | undefined) ?? false;
  const d = await describe(engine, fromSql);
  if (reserved(d)) return null;
  const columns = chosenColumns(p.columns, d.names);
  if (columns === null) return null;
  const state = { columns, compoundKey: compound };
  const present = columns.filter((c) => d.names.includes(c));
  // A kind of column the engine may not tell apart the way JavaScript does (a list, a struct): the step stays in memory.
  if (present.some((c) => d.kinds[c] === null && !/^(DATE|TIMESTAMP|TIME)/.test(d.types[c] ?? ""))) return null;
  const filled = (c: string): string => `(NOT ${blank(c, d)})`;
  const notes: string[] = [];
  let passed = true;
  for (const column of columns) {
    if (!d.names.includes(column)) {
      notes.push(missingLine(column));
      passed = false;
    }
  }
  let breaking = 0;
  if (compound) {
    if (present.length > 0) {
      const key = present.map(quoteIdent).join(", ");
      const complete = present.map(filled).join(" AND ");
      // A row whose key an earlier row has already; a row with an empty part is a repeat of nothing.
      const found = await one(engine, `SELECT count(*) FILTER (WHERE ${complete} AND _place > 1) FROM (SELECT *, row_number() OVER (PARTITION BY ${key} ORDER BY _rn) AS _place FROM (${numbered(fromSql)}))`);
      breaking = Number(found[0] ?? 0);
      if (breaking > 0) {
        notes.push(`FAIL: ${breaking} repeated key${breaking === 1 ? "" : "s"} across [${present.join(", ")}]`);
        passed = false;
      } else notes.push(`PASS: the combination of [${present.join(", ")}] never repeats`);
    }
  } else if (present.length > 0) {
    const flags = present.map((c, i) => `(${filled(c)} AND row_number() OVER (PARTITION BY ${quoteIdent(c)} ORDER BY _rn) > 1) AS _dup${i}`);
    const found = await one(
      engine,
      `SELECT ${named([`count(*) FILTER (WHERE ${present.map((_, i) => `_dup${i}`).join(" OR ")})`, ...present.map((_, i) => `count(*) FILTER (WHERE _dup${i})`)])} FROM (SELECT ${flags.join(", ")} FROM (${numbered(fromSql)}))`,
    );
    breaking = Number(found[0] ?? 0);
    present.forEach((column, i) => {
      const dups = Number(found[i + 1] ?? 0);
      if (dups > 0) {
        notes.push(`FAIL: "${column}" has ${dups} repeated value${dups === 1 ? "" : "s"}`);
        passed = false;
      } else notes.push(`PASS: "${column}" has no value twice`);
    });
  }
  notes.push(rowsLine(breaking));
  return { sql: passThrough(fromSql), state, notes, assertionPassed: passed };
};

export const CHECK_FOLDERS: Record<string, Folder> = {
  "assert-not-null": foldAssertNotNull,
  "assert-range": foldAssertRange,
  "assert-unique": foldAssertUnique,
};
