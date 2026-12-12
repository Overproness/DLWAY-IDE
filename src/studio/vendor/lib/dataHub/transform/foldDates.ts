// Steps that work on dates written as text, as SQL (the formula language reads a date from text, lib/formula/textDate.ts): Time between dates. It gives the same table as the step in memory
// (lib/ml/preprocessing/transforms/wrangle/wrangleTools.ts); live proof in __tests__/live/dateDifferenceFold.live.test.ts.
//
// The formula language reads "2021-03-05", "2021-3-5 10:11", "3/5/2021", an optional zone it then ignores, and gives empty for the rest; a year below 100 is a quirk of `Date.UTC`. A date column
// the engine holds as a DATE or TIMESTAMP reaches the step in memory as a number of milliseconds, which it does not read at all (every row is empty), so the fold does not stand in for that. It answers
// only for two text columns whose cells are each empty or one of the two plain layouts, a real day of a year from 1000, optionally followed by a time of day:
//   YYYY-MM-DD   or   YYYY-MM-DD hh:mm[:ss]   (a "T" in place of the space is the same),
// and it refuses a step that counts to today (the date of today is the page's own, in its time zone), a unit the step does not know, or a column that is not there.

import { quoteIdent } from "../engine/sql";
import { describe, text, type Folder, type Params } from "./foldWrangle";

const PLAIN_DATE = String.raw`^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2})?)?$`;
const UNITS = ["day", "week", "month", "quarter", "year", "hour", "minute"];

/** A name no column has: `base`, then `base 2`, `base 3` (as the step does). */
function freeName(used: readonly string[], base: string): string {
  const taken = new Set(used);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

const blank = (c: string): string => `(${c} IS NULL OR regexp_matches(${c}, '^[ \\t\\n\\v\\f\\r]*$'))`;
/** The moment a plain cell says, with no time zone. */
const stamp = (c: string): string => `CAST(replace(${c}, 'T', ' ') AS TIMESTAMP)`;

const foldDateDifference: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const startName = Array.isArray(p.startColumn) ? text(p.startColumn[0]) : text(p.startColumn);
  const endName = Array.isArray(p.endColumn) ? text(p.endColumn[0]) : text(p.endColumn);
  const d = await describe(engine, fromSql);
  if (startName === "" || endName === "" || !d.names.includes(startName) || !d.names.includes(endName) || d.names.includes("_rn")) return null;
  if (d.types[startName] !== "VARCHAR" || d.types[endName] !== "VARCHAR") return null;
  const unit = text(p.unit, "day");
  if (!UNITS.includes(unit)) return null;
  const calendar = text(p.monthCount) === "calendar" && ["month", "quarter", "year"].includes(unit);
  const a = quoteIdent(startName);
  const b = quoteIdent(endName);
  // every cell the fold reads is empty or one plain, real moment
  const real = (c: string) =>
    `COALESCE(regexp_matches(${c}, ${"'" + PLAIN_DATE + "'"}) AND TRY_CAST(replace(${c}, 'T', ' ') AS TIMESTAMP) IS NOT NULL AND ` +
    `strftime(${stamp(c)}, '%Y-%m-%d %H:%M') = substr(${c}, 1, 10) || ' ' || coalesce(nullif(substr(${c}, 12, 5), ''), '00:00'), FALSE)`;
  const unreadable = await engine.query(`SELECT count(*) FROM (${fromSql}) WHERE (NOT ${blank(a)} AND NOT (${real(a)})) OR (NOT ${blank(b)} AND NOT (${real(b)}))`);
  if (Number(unreadable.rows[0]?.[0] ?? 0) > 0) return null;
  // from the earlier moment to the later one, with the sign of the order they are in
  const t0 = `(CASE WHEN __b < __a THEN __b ELSE __a END)`;
  const t1 = `(CASE WHEN __b < __a THEN __a ELSE __b END)`;
  const sign = `(CASE WHEN __b < __a THEN -1 ELSE 1 END)`;
  const span = (ms: number) => `(${sign} * (CAST(epoch_ms(${t1}) - epoch_ms(${t0}) AS BIGINT) // ${ms}))`;
  const months = `((year(${t1}) - year(${t0})) * 12 + (month(${t1}) - month(${t0})))`;
  const whole = `(${months} - (CASE WHEN ${t0} + to_months(CAST(${months} AS INTEGER)) > ${t1} THEN 1 ELSE 0 END))`;
  const per = unit === "quarter" ? 3 : unit === "year" ? 12 : 1;
  const calendarCount =
    unit === "month" ? months : unit === "quarter" ? `((year(${t1}) * 4 + (month(${t1}) - 1) // 3) - (year(${t0}) * 4 + (month(${t0}) - 1) // 3))` : `(year(${t1}) - year(${t0}))`;
  const value =
    unit === "minute" ? span(60_000)
    : unit === "hour" ? span(3_600_000)
    : unit === "day" ? span(86_400_000)
    : unit === "week" ? span(7 * 86_400_000)
    : calendar ? `(${sign} * ${calendarCount})`
    : `(${sign} * (${whole} // ${per}))`;
  const name = freeName(d.names, text(p.outputName) || `${unit}s from ${startName} to ${endName}`);
  const inner = `SELECT *, row_number() OVER () AS _rn, (CASE WHEN ${blank(a)} THEN NULL ELSE ${stamp(a)} END) AS __a, (CASE WHEN ${blank(b)} THEN NULL ELSE ${stamp(b)} END) AS __b FROM (${fromSql})`;
  const select = [...d.names.map(quoteIdent), `CAST(${value} AS BIGINT) AS ${quoteIdent(name)}`];
  const sql = `SELECT ${select.join(", ")} FROM (${inner}) ORDER BY _rn`;
  const empty = await engine.query(`SELECT count(*) FROM (${inner}) WHERE __a IS NULL OR __b IS NULL`);
  const missing = Number(empty.rows[0]?.[0] ?? 0);
  return { sql, notes: [`Counted ${unit}s${missing > 0 ? `; ${missing} row${missing === 1 ? "" : "s"} have no readable date and are empty` : ""}`] };
};

export const DATE_FOLDERS: Record<string, Folder> = {
  "date-difference": foldDateDifference,
};
