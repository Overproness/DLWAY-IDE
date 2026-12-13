// Automated Schema Discovery as a fold (lib/ml/preprocessing/transforms/structural/schemaDiscovery.ts, D-63, D-64, D-65 and D-66). The step works out what type each column is and gives the column that type: a column
// of numbers written as text becomes numbers, a whole-number column the step calls a decimal one a decimal column (it never calls anything an integer on its own: `inferColumnType` has no such
// answer, but a type the person gives can be), and the values are cast as the Data type casting step casts them (castType.ts), which is also the fold's SQL (compileSql.ts `foldCastType`, held to the
// step by the desktop's parity harness). A text that is read as a number but would not say the same as a number (a leading zero, a thousands separator, an exponent) is left as it is, and so is a
// column of true/false, which the inference takes for numbers; the step says which.
//
// Two kinds of column cannot be cast by the engine to say what the step says, so the fold writes the step's own values (the rows' own order, joined as a COLUMN step's result is: foldReport.ts `writePlan`):
//  - a column the person gives the text type: a number as text is "5" in the step and "5.0" in SQL (a DOUBLE cast to VARCHAR), so the values the step made are written as VARCHAR;
//  - a column called a date (D-65, D-66): the engine has no label to put on a text, so the column is written as the dates it holds (a DATE or a TIMESTAMP, foldStore.ts: each cell read as the moment the steps read
//    it as). A cell that is no date (a word, a number written as text, 30 February) is empty, as a value that fails any other cast is, and the step counts them in its notes; the fold writes the column the step made.
// There is no column called `unknown`: the engine cannot carry that label (a column of nothing is whatever type it was made with), so the step gives no column that type and leaves a column with nothing in it as it was.
//
// The step's own `fit` and `transform` decide, on the table read whole (to the limits of foldReport.ts): the fold compares the types they give with the types the engine reports and writes the cast for
// the columns that changed. It then asks the engine for the columns it cast and holds them to the step's own values, cell for cell, so a text the step reads one way and the engine another (a
// hexadecimal, a spelling of NaN) makes the step stay in memory instead of a table that differs. The step learns what type each column is: that is the state, which a fitted flow applies to another
// table instead of learning again (the step's `transform` on the table's columns gives the types, and the cast is the same SQL; no value is read, so the cast of that table is the cast step's).

import { quoteIdent } from "../engine/sql";
import { getTransform } from "../../ml/preprocessing/registry";
import type { DataFrame } from "../../ml/preprocessing/types";
import { foldStep } from "./compileSql";
import { MAX_READ_CELLS, MAX_READ_ROWS, tableOf, writePlan, type ColumnsPlan } from "./foldReport";
import { reportType } from "./foldStore";
import { engineResultToDataFrame } from "./loadDatasetSource";
import type { Folder, Params } from "./foldWrangle";

/** The same cell: the same type of value, a NaN as a NaN, -0 apart from 0. A number from the engine may be read as a whole number or a decimal, so numbers are compared as numbers. */
const sameCell = (a: unknown, b: unknown): boolean => (a === null || a === undefined ? b === null || b === undefined : typeof a === "number" || typeof b === "number" ? typeof a === typeof b && Object.is(a, b) : a === b);

const foldSchemaDiscovery: Folder = async (step, fromSql, engine, given) => {
  const t = getTransform("schema-discovery");
  if (!t) return null;
  const p = step.params as Params;
  const table = await tableOf(engine, fromSql);
  if (!table || table.length === 0 || new Set(table.map((c) => c.name)).size !== table.length) return null;

  // the table whole, when it is within what the page reads for a step; null when it is not or is not the table the engine describes
  const read = async (): Promise<DataFrame | null> => {
    const most = Math.min(MAX_READ_ROWS, Math.floor(MAX_READ_CELLS / table.length));
    const size = await engine.query(`SELECT count(*) FROM (SELECT 1 FROM (${fromSql}) LIMIT ${most + 1})`);
    if (Number(size.rows[0]?.[0] ?? 0) > most) return null;
    const whole = engineResultToDataFrame(await engine.query(`SELECT * FROM (${fromSql}) AS schema_step`));
    // the table the step is given is the table the engine describes
    if (whole.rowCount > most || whole.columns.length !== table.length || whole.columns.some((c, i) => c.name !== table[i].name || c.type !== table[i].type)) return null;
    return whole;
  };
  type Casts = Record<string, { targetType: string; onFailure: "null" }>;
  /** What the step does to each column whose type changes: the casts the engine can make (a number, a truth value), the columns it makes text of, and the columns it calls dates. Null when it does something else (a label the engine cannot carry). */
  interface Types { casts: Casts; own: string[] }
  const typesOf = (df: DataFrame): Types | null => {
    if (df.columns.length !== table.length) return null;
    const casts: Casts = {};
    const own: string[] = [];
    for (const column of table) {
      const after = df.columns.find((c) => c.name === column.name);
      if (!after) return null;
      if (after.type === column.type) continue;
      if (after.type === "datetime" || after.type === "string") own.push(column.name);
      else if (after.type !== "float64" && after.type !== "int64" && after.type !== "boolean") return null;
      else casts[column.name] = { targetType: after.type, onFailure: "null" };
    }
    return { casts, own };
  };
  const anyChange = (types: Types | null): boolean => types !== null && (Object.keys(types.casts).length > 0 || types.own.length > 0);

  let state: unknown;
  let made: { df: DataFrame; diagnostics: string[] };
  let frame: DataFrame | null = null;
  let types: Types | null;
  try {
    if (given) {
      // a state given is applied to the columns the table has: the step gives the types by name, which needs no value read
      state = given;
      made = t.transform({ columns: table.map((c) => ({ name: c.name, type: c.type, values: [] })), rowCount: 0 }, p as never, given as never);
      types = typesOf(made.df);
      if (anyChange(types)) {
        // what the cast does to the values (how many it cannot read, which the step says) is known from the values only, and so are the texts the step makes and the dates it reads: they are read, and the casts held to the engine's as when the step learns
        frame = await read();
        if (!frame) return null;
        made = t.transform(frame, p as never, given as never);
        types = typesOf(made.df);
      }
    } else {
      frame = await read();
      if (!frame) return null;
      const fitted = t.fitTransform(frame, p as never);
      state = fitted.state;
      made = fitted.result;
      types = typesOf(made.df);
    }
  } catch {
    return null;
  }
  if (!types) return null;
  const { casts, own: owned } = types;
  const changed = Object.keys(casts);
  const note = { notes: made.diagnostics, state: state as Record<string, unknown> };
  if (changed.length === 0 && owned.length === 0) return { sql: `SELECT ${table.map((c) => quoteIdent(c.name)).join(", ")} FROM (${fromSql}) AS schema_step`, ...note };

  // the casts, as the query of the Data type casting step
  const folded = changed.length > 0 ? foldStep(fromSql, { id: step.id, transformId: "cast-type", params: { columns: casts }, enabled: true }) : { sql: `SELECT * FROM (${fromSql}) AS schema_step` };
  if (!folded) return null;
  if (frame && changed.length > 0) {
    // what the engine makes of the columns is what the step made of them
    const cast = engineResultToDataFrame(await engine.query(`SELECT ${changed.map(quoteIdent).join(", ")} FROM (${folded.sql}) AS schema_cast`));
    if (cast.rowCount !== frame.rowCount) return null;
    for (const column of cast.columns) {
      const expected = made.df.columns.find((c) => c.name === column.name);
      if (!expected || expected.type !== (casts[column.name].targetType as string) || column.values.some((v, r) => !sameCell(v, expected.values[r]))) return null;
    }
  }
  if (owned.length === 0) return { sql: folded.sql, ...note };

  // the columns the step made text of or read as dates: its own values, written as VARCHAR or as the dates they are and joined on the rows' own order (a cell that is not what its column holds keeps the step in memory)
  if (!frame || frame.rowCount === 0) return null;
  const written = made.df.columns.filter((c) => owned.includes(c.name));
  const kinds = written.map((c) => reportType(c));
  if (kinds.some((k) => k === undefined)) return null;
  const slots = new Map(written.map((c, i) => [c.name, { slot: `c${i}`, type: kinds[i] as string }]));
  const plan: ColumnsPlan = {
    rowCount: frame.rowCount,
    changed: written,
    types: kinds as string[],
    select: table.map((c) => {
      const mine = slots.get(c.name);
      return mine ? `CAST(r.${mine.slot} AS ${mine.type}) AS ${quoteIdent(c.name)}` : `b.${quoteIdent(c.name)}`;
    }),
  };
  const sql = await writePlan(plan, folded.sql, engine);
  return sql === null ? null : { sql, ...note };
};

export const SCHEMA_FOLDERS: Record<string, Folder> = { "schema-discovery": foldSchemaDiscovery };
