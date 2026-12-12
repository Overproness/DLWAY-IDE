// Steps that read a whole table and report on it, written as SQL (plan 19 P step 4c): Correct P-values, Sessionize, Lorenz Curve, Correlation Matrix (Pearson, as a matrix), Survival Curve
// (Kaplan-Meier) and Vector magnitude. Each gives the same table as the step in memory (lib/ml/preprocessing/transforms/analysis/analysisTools.ts and sequenceTools.ts); live proof in __tests__/live/statsFold.live.test.ts.
//
// What makes one refuse (the step then runs in memory, as with every folder): a table with a column called like one the folders use (`_rn` and the like); a column the step reads through
// JavaScript's reading of text (numbers written as text, dates written as text); a decimal column that holds NaN or an infinity; Spearman and Kendall correlations, the list of pairs with
// p-values (they need the t distribution), and a method of correcting p-values the step does not name. The sums are worked out by the engine in its own order, so a total can differ from the
// step's in the last digit (the live tests hold them to 1e-9 relative).

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { describe, numberOf, numeric, onlyAscii, text, type Described, type Folder, type Params } from "./foldWrangle";
import type { EngineHandle } from "../engine/types";

const OWN_NAMES = new Set(["_rn", "_p", "_k", "_m", "_s", "_x", "_new", "_sess", "_pos", "_prev", "_gap", "_n", "_total"]);
const reserved = (d: Described): boolean => d.names.some((n) => OWN_NAMES.has(n));
const one = async (engine: EngineHandle, sql: string): Promise<unknown[]> => (await engine.query(sql)).rows[0] ?? [];
/** The names of an analysis step's list parameter, as the step reads it: only a list counts. */
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === "string" && x !== "") : []);
/** A number written so reading it back gives the same double. */
const dbl = (v: number): string => `CAST(${quoteLiteral(String(v))} AS DOUBLE)`;

/** True when none of these decimal columns holds NaN or an infinity (a whole-number column cannot). */
async function allFinite(engine: EngineHandle, fromSql: string, d: Described, columns: readonly string[]): Promise<boolean> {
  const floating = columns.filter((c) => d.kinds[c]?.floating);
  if (floating.length === 0) return true;
  return Number((await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${floating.map((c) => `NOT isfinite(${quoteIdent(c)})`).join(" OR ")}`))[0] ?? 0) === 0;
}

const isNumberColumn = (d: Described, name: string): boolean => d.kinds[name]?.kind === "number" || d.kinds[name]?.kind === "integer";

// ---- Correct P-values -----------------------------------------------------------------------------------------------------------------------

const P_METHODS = new Set(["bonferroni", "holm", "benjamini-hochberg", "benjamini-yekutieli"]);

const foldAdjustPValues: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  // The step reads the name with String(): a list of one is its name.
  const raw = Array.isArray(p.pColumn) ? (p.pColumn.length === 1 ? text(p.pColumn[0]) : null) : text(p.pColumn);
  const method = text(p.method, "holm");
  const alpha = numberOf(p.alpha, 0.05);
  if (!raw || !d.names.includes(raw) || reserved(d) || !P_METHODS.has(method) || !isNumberColumn(d, raw) || !(await allFinite(engine, fromSql, d, [raw]))) return null;
  const x = numeric(raw, d.kinds[raw]);
  if (x === null) return null;
  const m = Number((await one(engine, `SELECT count(${x}) FROM (${fromSql})`))[0] ?? 0);
  // Benjamini-Yekutieli multiplies by 1 + 1/2 + ... + 1/m, added in order as the step does.
  const c = method === "benjamini-yekutieli" ? Array.from({ length: m }, (_, i) => 1 / (i + 1)).reduce((s, v) => s + v, 0) : 1;
  const w = "PARTITION BY (_p IS NULL)";
  const up = `${w} ORDER BY _k ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`;
  const down = `${w} ORDER BY _k DESC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`;
  const adjusted =
    method === "bonferroni"
      ? `least(1, _p * ${dbl(m)})`
      : method === "holm"
        ? `least(1, max((${dbl(m)} - CAST(_k AS DOUBLE) + 1) * _p) OVER (${up}))`
        : `least(1, min(((${dbl(c * m)}) * _p) / CAST(_k AS DOUBLE)) OVER (${down}))`;
  const name = raw;
  const taken = new Set([`${name}_adjusted`, `${name}_significant`]);
  const kept = d.names.filter((n) => !taken.has(n)).map(quoteIdent);
  const ranked = `SELECT *, row_number() OVER (${w} ORDER BY _p, _rn) AS _k FROM (SELECT *, row_number() OVER () AS _rn, ${x} AS _p FROM (${fromSql}))`;
  const inner = `SELECT *, CASE WHEN _p IS NULL THEN NULL ELSE ${adjusted} END AS _x FROM (${ranked})`;
  const sql = `SELECT ${[...kept, `_x AS ${quoteIdent(`${name}_adjusted`)}`, `(_x <= ${dbl(alpha)}) AS ${quoteIdent(`${name}_significant`)}`].join(", ")} FROM (${inner}) ORDER BY _rn`;
  return { sql, notes: [`${m} p-values corrected (${method})`] };
};

// ---- Sessionize -------------------------------------------------------------------------------------------------------------------------------

const foldSessionize: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const time = listOf(p.timeColumn)[0];
  const users = listOf(p.userColumns);
  const unit = text(p.unit, "minutes");
  const perUnit = unit === "seconds" ? 1 : unit === "hours" ? 3600 : 60;
  const gap = numberOf(p.gap, 30);
  const session = text(p.sessionColumn, "session_id") || "session_id";
  const [since, inSession] = [`${unit}_since_previous`, "event_in_session"];
  if (!time || !d.names.includes(time) || users.some((u) => !d.names.includes(u)) || reserved(d) || !(gap > 0)) return null;
  // The new columns are added after the table's own: one named like another would be two columns of one name.
  if (new Set([session, inSession, since]).size < 3 || [session, inSession, since].some((n) => d.names.includes(n))) return null;
  // A who is read as the text of its JSON: text, true / false and whole numbers are the same in SQL (a decimal's NaN would join the empty cells).
  if (users.some((u) => !["text", "boolean", "integer", "number"].includes(d.kinds[u]?.kind ?? "") || d.kinds[u]?.floating)) return null;
  let seconds: string;
  if (/^(DATE|TIMESTAMP|TIMESTAMP_S|TIMESTAMP_MS)$/.test(d.types[time] ?? "")) {
    // A moment is milliseconds on the page: one with a part of a millisecond is read its own way there.
    if (d.types[time] === "TIMESTAMP" && Number((await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE date_part('microsecond', ${quoteIdent(time)}) % 1000 <> 0`))[0] ?? 0) > 0) return null;
    seconds = `(CAST(epoch_ms(CAST(${quoteIdent(time)} AS TIMESTAMP)) AS DOUBLE) / 1000)`;
  } else if (isNumberColumn(d, time) && (await allFinite(engine, fromSql, d, [time]))) seconds = `(CAST(${quoteIdent(time)} AS DOUBLE) * ${perUnit})`;
  else return null;
  const by = users.map(quoteIdent);
  const partition = `PARTITION BY ${[...by, "(_s IS NULL)"].join(", ")}`;
  const order = `ORDER BY _s, _rn`;
  const all = d.names.map(quoteIdent);
  const l1 = `SELECT *, row_number() OVER () AS _rn, ${seconds} AS _s FROM (${fromSql})`;
  const l2 = `SELECT *, lag(_s) OVER (${partition} ${order}) AS _prev FROM (${l1})`;
  const l3 = `SELECT *, _s - _prev AS _gap, CASE WHEN _s IS NULL THEN 0 WHEN _prev IS NULL THEN 1 WHEN _s - _prev > ${dbl(gap * perUnit)} THEN 1 ELSE 0 END AS _new FROM (${l2})`;
  const l4 = `SELECT *, sum(_new) OVER (${partition} ${order} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS _sess FROM (${l3})`;
  const l5 = `SELECT *, row_number() OVER (${[partition, "_sess"].join(", ")} ${order}) AS _pos FROM (${l4})`;
  const counted = await one(engine, `SELECT coalesce(sum(_new), 0), (SELECT count(*) FROM (SELECT DISTINCT ${[...by, "1"].join(", ")} FROM (${l3}) WHERE _s IS NOT NULL)) FROM (${l3})`);
  const [total, streams] = [Number(counted[0] ?? 0), Number(counted[1] ?? 0)];
  const sql = `SELECT ${[...all, `CASE WHEN _s IS NULL THEN NULL ELSE CAST(_sess AS BIGINT) END AS ${quoteIdent(session)}`, `CASE WHEN _s IS NULL THEN NULL ELSE CAST(_pos AS BIGINT) END AS ${quoteIdent(inSession)}`, `CASE WHEN _s IS NULL OR _prev IS NULL THEN NULL ELSE _gap / ${perUnit} END AS ${quoteIdent(since)}`].join(", ")} FROM (${l5}) ORDER BY _rn`;
  return { sql, notes: [`${total} session${total === 1 ? "" : "s"} for ${streams} ${users.length ? "user" : "stream"}${streams === 1 ? "" : "s"}`] };
};

// ---- Lorenz Curve -----------------------------------------------------------------------------------------------------------------------------

const foldLorenz: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const raw = Array.isArray(p.valueColumn) ? text(p.valueColumn[0]) : text(p.valueColumn);
  const output = text(p.output, "curve");
  if (!raw || !d.names.includes(raw) || reserved(d) || !isNumberColumn(d, raw) || (output !== "curve" && output !== "summary")) return null;
  const x = numeric(raw, d.kinds[raw]);
  if (x === null) return null;
  // The step stops with a message for amounts below 0 and for no numbers at all: left to it.
  const facts = await one(engine, `SELECT count(${x}), min(${x}), coalesce(sum(CAST(${x} AS DOUBLE)), 0) FROM (${fromSql})`);
  const n = Number(facts[0] ?? 0);
  if (n === 0 || Number(facts[1]) < 0) return null;
  const amounts = `SELECT CAST(${x} AS DOUBLE) AS _x FROM (${fromSql}) WHERE ${x} IS NOT NULL`;
  const sorted = `SELECT _x, CAST(row_number() OVER (ORDER BY _x) AS BIGINT) AS _k FROM (${amounts})`;
  const total = `(SELECT sum(_x) FROM (${amounts}))`;
  // The Gini coefficient: 2 * sum(rank * amount) / (n * total) - (n + 1) / n, and 0 for a total of 0.
  const gini = `(CASE WHEN ${total} = 0 THEN 0 ELSE (2 * (SELECT sum(CAST(_k AS DOUBLE) * _x) FROM (${sorted}))) / (${dbl(n)} * ${total}) - ${dbl(n + 1)} / ${dbl(n)} END)`;
  const giniValue = Number((await one(engine, `SELECT ${gini}`))[0]);
  const notes = [`Gini ${giniValue.toFixed(4)}`];
  if (output === "summary") {
    const share = (from: number, to: number): string => {
      const [lo, hi] = [Math.round(from * n), Math.round(to * n)];
      return `(CASE WHEN ${total} = 0 THEN CAST(0 AS DOUBLE) ELSE coalesce((SELECT sum(_x) FROM (${sorted}) WHERE _k > ${lo} AND _k <= ${hi}), 0) / ${total} END)`;
    };
    return {
      sql: `SELECT CAST(${n} AS BIGINT) AS "rows", ${total} AS "total", ${gini} AS "gini", ${share(0.9, 1)} AS "top_10_share", ${share(0, 0.5)} AS "bottom_50_share"`,
      notes,
    };
  }
  const population = `(CAST(_k AS DOUBLE) / ${dbl(n)})`;
  const share = `(CASE WHEN ${total} = 0 THEN ${population} ELSE sum(_x) OVER (ORDER BY _k ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) / ${total} END)`;
  return {
    sql: `SELECT _k AS "rank", _x AS "amount", ${population} AS "cumulative_population", ${share} AS "cumulative_share", ${population} AS "equality_line" FROM (${sorted}) ORDER BY _k`,
    notes,
  };
};

// ---- Correlation Matrix -----------------------------------------------------------------------------------------------------------------------

const foldCorrelationMatrix: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const method = text(p.method, "pearson");
  if (method !== "pearson" || text(p.layout, "matrix") !== "matrix" || reserved(d)) return null;
  const chosen = listOf(p.columns);
  let columns: string[];
  if (chosen.length > 0) {
    if (chosen.some((c) => !d.names.includes(c) || !isNumberColumn(d, c))) return null;
    columns = chosen;
  } else {
    // Every column the step reads as numbers: whole numbers and decimals; a true / false column and a text column that might be numbers written out stay with the step in memory.
    columns = d.names.filter((n) => isNumberColumn(d, n));
    for (const n of d.names.filter((c) => !columns.includes(c))) {
      const type = d.types[n] ?? "";
      if (/^(DATE|TIMESTAMP|TIMESTAMP_S|TIMESTAMP_MS|TIMESTAMP_NS|TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE)$/.test(type)) continue;
      if (d.kinds[n]?.kind !== "text") return null;
      const quoted = quoteIdent(n);
      const surely = await one(engine, `SELECT count(*) FILTER (WHERE ${quoted} IS NOT NULL), count(*) FILTER (WHERE ${quoted} IS NOT NULL AND trim(${quoted}) <> '' AND NOT regexp_matches(${quoted}, '^[0-9eE+\\-., ]*$')) FROM (${fromSql})`);
      // A column with a cell that cannot be a number is not numbers; one with none of those might be, and the step would count it.
      if (Number(surely[0]) > 0 && Number(surely[1]) === 0) return null;
    }
  }
  if (columns.length < 2 || columns.some((c) => c === "column") || new Set(columns).size !== columns.length) return null;
  if (!(await allFinite(engine, fromSql, d, columns))) return null;
  const xs = columns.map((c) => numeric(c, d.kinds[c]));
  if (xs.some((x) => x === null)) return null;
  const pairs: string[] = [];
  const cell = (i: number, j: number): string => {
    if (i === j) return "CAST(1 AS DOUBLE)";
    const [a, b] = [xs[Math.min(i, j)], xs[Math.max(i, j)]];
    // A correlation needs three rows where both are there; a column that does not vary gives none.
    return `(CASE WHEN count(*) FILTER (WHERE ${a} IS NOT NULL AND ${b} IS NOT NULL) < 3 THEN NULL ELSE corr(${a}, ${b}) END)`;
  };
  for (let i = 0; i < columns.length; i++) for (let j = 0; j < columns.length; j++) pairs.push(`${cell(i, j)} AS _c${i}_${j}`);
  const stats = `SELECT ${pairs.join(", ")} FROM (${fromSql})`;
  const rows = columns.map((name, i) => `SELECT ${[`${quoteLiteral(name)} AS "column"`, ...columns.map((c, j) => `CASE WHEN isfinite(_c${i}_${j}) THEN _c${i}_${j} END AS ${quoteIdent(c)}`)].join(", ")}, ${i} AS _o FROM (${stats})`);
  return { sql: `SELECT ${[`"column"`, ...columns.map(quoteIdent)].join(", ")} FROM (${rows.join(" UNION ALL ")}) ORDER BY _o`, notes: [`pearson correlation of ${columns.length} columns`] };
};

// ---- Survival Curve ----------------------------------------------------------------------------------------------------------------------------

const KM_COLUMNS = new Set(["time", "at_risk", "events", "censored", "survival", "std_error", "ci_lower", "ci_upper"]);
/** The words an event column may say (the step's `truthy`). */
const EVENT_WORDS = ["true", "yes", "y", "1", "event", "died", "churned"];
const NO_EVENT_WORDS = ["false", "no", "n", "0", "censored", "alive", "active"];
const taken = (d: Described): boolean => d.names.some((n) => n === "_rn" || n.startsWith("__"));
/** A column whose cells tell groups apart the same way in SQL as their text does in memory: text, true / false and whole numbers. */
const groupable = (d: Described, name: string): boolean => /^(VARCHAR|BOOLEAN|TINYINT|SMALLINT|INTEGER|INT|BIGINT|UTINYINT|USMALLINT|UINTEGER)$/.test(d.types[name] ?? "");

const foldKaplanMeier: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const [duration, event, group] = [listOf(p.durationColumn)[0], listOf(p.eventColumn)[0], listOf(p.groupColumn)[0]];
  if (!duration || !event || taken(d) || !d.names.includes(duration) || !d.names.includes(event) || (group !== undefined && (!d.names.includes(group) || KM_COLUMNS.has(group)))) return null;
  if (!isNumberColumn(d, duration) || !(await allFinite(engine, fromSql, d, [duration]))) return null;
  if (group !== undefined && !groupable(d, group)) return null;
  // The event, as the step reads it: a true / false, a number other than 0, or one of its words (read for plain ASCII text only).
  const ev = quoteIdent(event);
  const kind = d.kinds[event];
  let isEvent: string;
  if (kind?.kind === "boolean") isEvent = ev;
  else if (kind?.kind === "number" || kind?.kind === "integer") isEvent = `(${ev} <> 0)`;
  else if (kind?.kind === "text" && (await onlyAscii(engine, fromSql, [event]))) {
    const word = `lower(regexp_replace(${ev}, '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g'))`;
    const list = (words: string[]): string => words.map(quoteLiteral).join(", ");
    isEvent = `(CASE WHEN ${ev} IS NULL OR ${ev} = '' THEN NULL WHEN ${word} IN (${list(EVENT_WORDS)}) THEN TRUE WHEN ${word} IN (${list(NO_EVENT_WORDS)}) THEN FALSE END)`;
  } else return null;
  const x = numeric(duration, d.kinds[duration]);
  if (x === null) return null;
  const key = group !== undefined ? `coalesce(CAST(${quoteIdent(group)} AS VARCHAR), '(blank)')` : `'(blank)'`;
  const rows = `SELECT row_number() OVER () AS __rn, ${key} AS __g, ${x} AS __t, ${isEvent} AS __e FROM (${fromSql})`;
  const times = `SELECT __g, __t, count(*) AS __n, CAST(sum(CASE WHEN __e THEN 1 ELSE 0 END) AS BIGINT) AS __d FROM (${rows}) WHERE __t IS NOT NULL AND __e IS NOT NULL GROUP BY __g, __t`;
  const risk = `SELECT *, sum(__n) OVER (PARTITION BY __g ORDER BY __t ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS __r FROM (${times})`;
  const factors = `SELECT *, CASE WHEN __d > 0 THEN 1 - CAST(__d AS DOUBLE) / CAST(__r AS DOUBLE) END AS __f, CASE WHEN __d > 0 AND __r - __d > 0 THEN CAST(__d AS DOUBLE) / (CAST(__r AS DOUBLE) * CAST(__r - __d AS DOUBLE)) ELSE 0 END AS __w FROM (${risk})`;
  const running = `SELECT *, coalesce(product(__f) OVER cum, 1) AS __s, sum(__w) OVER cum AS __gw FROM (${factors}) WINDOW cum AS (PARTITION BY __g ORDER BY __t ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`;
  const interval = (sign: string): string => `exp(-exp(ln(-ln(__s)) ${sign} 1.959964 * (sqrt(__gw) / abs(ln(__s)))))`;
  const curve = `SELECT __g, __t, __n, __r, __d, __n - __d AS __c, __s, __s * sqrt(__gw) AS __se, CASE WHEN __s > 0 AND __s < 1 AND __gw > 0 THEN ${interval("+")} ELSE __s END AS __lo, CASE WHEN __s > 0 AND __s < 1 AND __gw > 0 THEN ${interval("-")} ELSE __s END AS __hi FROM (${running})`;
  const order = `SELECT __g, min(__rn) AS __o FROM (${rows}) GROUP BY __g`;
  const columns = [
    ...(group !== undefined ? [`__g AS ${quoteIdent(group)}`] : []),
    `__t AS "time"`,
    `CAST(__r AS BIGINT) AS "at_risk"`,
    `CAST(__d AS BIGINT) AS "events"`,
    `CAST(__c AS BIGINT) AS "censored"`,
    `__s AS "survival"`,
    `__se AS "std_error"`,
    `__lo AS "ci_lower"`,
    `__hi AS "ci_upper"`,
  ];
  const sql = `SELECT ${columns.join(", ")} FROM (${curve}) JOIN (${order}) USING (__g) ORDER BY __o, __t`;
  // What the step says for each curve: the rows it used and the first time the curve is at or below a half.
  const summary = await engine.query(`SELECT __g, CAST(sum(__n) AS BIGINT), min(CASE WHEN __s <= 0.5 THEN __t END) FROM (${curve}) JOIN (${order}) USING (__g) GROUP BY __g, __o ORDER BY __o`);
  const notes = summary.rows.map((r) => `${group !== undefined ? `${String(r[0])}: ` : ""}${Number(r[1])} rows, median survival ${r[2] === null || r[2] === undefined ? "not reached" : String(Number(r[2]))}`);
  return { sql, notes };
};

// ---- Vector magnitude ----------------------------------------------------------------------------------------------------------------------------

const foldSignalMagnitude: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  // The step reads a name or a list of names.
  const nameList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
  const channels = nameList(p.columns);
  const out = text(p.outputColumn, "magnitude").trim();
  if (channels.length < 2 || out === "" || taken(d) || !channels.every((c) => d.names.includes(c) && isNumberColumn(d, c))) return null;
  const x = channels.map((c) => numeric(c, d.kinds[c]));
  if (x.some((v) => v === null)) return null;
  const remove = p.removeMean === true;
  let partition = "";
  if (remove) {
    const raw = nameList(p.sessionColumn)[0] ?? (typeof p.sessionColumn === "string" ? p.sessionColumn : "");
    const name = raw || (d.names.includes("session") ? "session" : "");
    if (name && d.names.includes(name)) {
      // A session is told apart by its text: empty cells are the text "".
      if (!groupable(d, name)) return null;
      partition = `PARTITION BY ${d.types[name] === "VARCHAR" ? `coalesce(${quoteIdent(name)}, '')` : quoteIdent(name)}`;
    }
  }
  const means = remove ? x.map((v, k) => `coalesce(avg(${v}) OVER (${partition}), 0) AS __m${k}`) : [];
  const terms = x.map((v, k) => (remove ? `((${v} - __m${k}) * (${v} - __m${k}))` : `(${v} * ${v})`));
  const finite = x.map((v) => `${v} IS NOT NULL`).join(" AND ");
  const kept = d.names.filter((n) => n !== out).map(quoteIdent);
  const inner = `SELECT *, row_number() OVER () AS _rn FROM (${fromSql})`;
  const withMeans = remove ? `SELECT *, ${means.join(", ")} FROM (${inner})` : inner;
  const sql = `SELECT ${[...kept, `(CASE WHEN ${finite} THEN sqrt(${terms.join(" + ")}) END) AS ${quoteIdent(out)}`].join(", ")} FROM (${withMeans}) ORDER BY _rn`;
  return { sql, notes: [`Combined ${channels.join(", ")} into ${out}${remove ? " (averages removed first)" : ""}.`] };
};

export const STATS_FOLDERS: Record<string, Folder> = {
  "adjust-p-values": foldAdjustPValues,
  sessionize: foldSessionize,
  "lorenz-curve": foldLorenz,
  "correlation-matrix": foldCorrelationMatrix,
  "kaplan-meier": foldKaplanMeier,
  "signal-magnitude": foldSignalMagnitude,
};
