// Seven more steps written as SQL (plan 19 P step 4c): Geo Calculate (distance, bearing and Web Mercator), Hashing Encoding, Random Under-Sampling, Random Over-Sampling, Normalize Values Within a
// Delimited Cell, Stopword Removal and IP Address Conversion. Each gives the same table as the step in memory (lib/ml/preprocessing/transforms/analysis/geoTools.ts, encoding/hashingEncode.ts,
// imbalance/randomUndersample.ts and randomOversample.ts, cleaning/normalizeDelimitedTokens.ts, text/removeStopwords.ts, specialized/ipConvert.ts); live proof in __tests__/live/specialFold.live.test.ts.
//
// What makes one refuse (the step then runs in memory, as with every folder): a table with a column called like one the folders use (`_rn`, or one that starts with two underscores), or
// that has a `split` column (a resampler then works on the train rows alone); an operation of Geo Calculate other than distance, bearing and Mercator; a latitude or longitude that is
// not a number column; a column hashed that is not plain ASCII text or true / false, more than 8 hash bits (256 columns for each column); a class column of decimals; more than a million
// rows or, for the draws of Over-Sampling, more than 100,000 copies. The two resamplers draw their rows from a shuffle that depends only on the rows' places and the seed, so the draw is worked
// out here (the engine is asked for the class counts and the places of the class's rows) and written into the query as one letter for each row.
//
// The two text steps cut a cell into words and look each one up, and JavaScript trims, lower-cases and splits on more kinds of space and letter than SQL: they refuse unless every cell of the column
// is plain ASCII (and, for Stopword Removal, holds no list written as JSON: a cell that starts with "["). Both learn only from their settings (a mapping, a list of words), so the state they
// give is the step's own fit() of the settings, or the one they were given.
//
// Trigonometry is the engine's own (the C library's) where the step's is JavaScript's: the last digit of a distance can differ, the live tests hold them to 1e-9 relative.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { makeLcg } from "../../ml/preprocessing/transforms/imbalance/smote";
import { getTransform } from "../../ml/preprocessing/registry";
import type { DataFrame } from "../../ml/preprocessing/types";
import { describe, numbered, numeric, onlyAscii, text, type Described, type Folder, type Params } from "./foldWrangle";
import type { EngineHandle } from "../engine/types";

const MAX_ROWS = 1_000_000;
const MAX_DRAW = 100_000;
const taken = (d: Described): boolean => d.names.some((n) => n === "_rn" || n.startsWith("__"));
const one = async (engine: EngineHandle, sql: string): Promise<unknown[]> => (await engine.query(sql)).rows[0] ?? [];
const dbl = (v: number): string => `CAST(${quoteLiteral(String(v))} AS DOUBLE)`;
const isNumberColumn = (d: Described, name: string): boolean => d.kinds[name]?.kind === "number" || d.kinds[name]?.kind === "integer";
/** A column whose cells tell classes apart the same way in SQL as in memory: text, true / false and whole numbers. */
const classy = (d: Described, name: string): boolean => /^(VARCHAR|BOOLEAN|TINYINT|SMALLINT|INTEGER|INT|BIGINT|UTINYINT|USMALLINT|UINTEGER)$/.test(d.types[name] ?? "");

// ---- Geo Calculate -----------------------------------------------------------------------------------------------------------------------------

const RAD = Math.PI / 180;
const UNITS: Record<string, { factor: number; label: string }> = { km: { factor: 1000, label: "km" }, mi: { factor: 1609.344, label: "mi" }, m: { factor: 1, label: "m" }, nmi: { factor: 1852, label: "nmi" } };
const MERCATOR_RADIUS = 6_378_137;
const EARTH_RADIUS_M = 6_371_008.8;

/** A number as the step reads a fixed place: a number or the text of one, else none. */
const optionalNumber = (v: unknown): number | null => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

const foldGeoCalculate: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const op = text(p.operation, "distance");
  if (op !== "distance" && op !== "bearing" && op !== "mercator") return null;
  const d = await describe(engine, fromSql);
  if (taken(d)) return null;
  const column = (key: string): string | null => {
    const name = text(p[key]);
    return name !== "" && d.names.includes(name) && isNumberColumn(d, name) ? name : null;
  };
  const [latName, lonName] = [column("latColumn"), column("lonColumn")];
  if (!latName || !lonName) return null;
  const [lat, lon] = [numeric(latName, d.kinds[latName]), numeric(lonName, d.kinds[lonName])];
  if (lat === null || lon === null) return null;
  const kept = (names: string[]): { keep: string[]; at: string } => ({ keep: d.names.filter((n) => !names.includes(n)).map(quoteIdent), at: "" });
  const R = dbl(RAD);
  const name = text(p.outputName);
  const unit = UNITS[text(p.unit, "km")] ?? UNITS.km;

  if (op === "mercator") {
    const forward = text(p.direction, "forward") === "forward";
    const prefix = name || (forward ? "mercator" : "wgs84");
    const [a, b] = forward ? [`${prefix}_x`, `${prefix}_y`] : [`${prefix}_lat`, `${prefix}_lon`];
    const { keep } = kept([a, b]);
    // A place: a latitude and a longitude inside the map.
    const place = `${lat} IS NOT NULL AND ${lon} IS NOT NULL AND ${lat} >= -90 AND ${lat} <= 90 AND ${lon} >= -180 AND ${lon} <= 180`;
    const sql = forward
      ? `SELECT ${[...keep, `(CASE WHEN ${place} THEN ${dbl(MERCATOR_RADIUS)} * ${lon} * ${R} END) AS ${quoteIdent(a)}`, `(CASE WHEN ${place} THEN ${dbl(MERCATOR_RADIUS)} * ln(tan(${dbl(Math.PI / 4)} + (greatest(-85.0511287798066, least(85.0511287798066, ${lat})) * ${R}) / 2)) END) AS ${quoteIdent(b)}`].join(", ")} FROM (SELECT *, row_number() OVER () AS _rn FROM (${fromSql})) ORDER BY _rn`
      : `SELECT ${[...keep, `(CASE WHEN ${lat} IS NOT NULL AND ${lon} IS NOT NULL THEN (2 * atan(exp(${lat} / ${dbl(MERCATOR_RADIUS)})) - ${dbl(Math.PI / 2)}) / ${R} END) AS ${quoteIdent(a)}`, `(CASE WHEN ${lat} IS NOT NULL AND ${lon} IS NOT NULL THEN (${lon} / ${dbl(MERCATOR_RADIUS)}) / ${R} END) AS ${quoteIdent(b)}`].join(", ")} FROM (SELECT *, row_number() OVER () AS _rn FROM (${fromSql})) ORDER BY _rn`;
    return { sql, notes: forward ? [] : ["The longitude column held x and the latitude column held y (metres)"] };
  }

  // distance and bearing: from each place to a second one, from two columns or a fixed place
  const [lat2Name, lon2Name] = [text(p.lat2Column), text(p.lon2Column)];
  let lat2: string;
  let lon2: string;
  if (lat2Name && lon2Name) {
    const [c2a, c2b] = [column("lat2Column"), column("lon2Column")];
    if (!c2a || !c2b) return null;
    [lat2, lon2] = [numeric(c2a, d.kinds[c2a]) ?? "", numeric(c2b, d.kinds[c2b]) ?? ""];
    if (lat2 === "" || lon2 === "") return null;
  } else {
    const [fixedLat, fixedLon] = [optionalNumber(p.fixedLat), optionalNumber(p.fixedLon)];
    [lat2, lon2] = fixedLat !== null && fixedLon !== null ? [dbl(fixedLat), dbl(fixedLon)] : ["CAST(NULL AS DOUBLE)", "CAST(NULL AS DOUBLE)"];
  }
  const outName = name || (op === "distance" ? `distance_${unit.label}` : "bearing");
  const first = `${lat} IS NOT NULL AND ${lon} IS NOT NULL AND ${lat} >= -90 AND ${lat} <= 90 AND ${lon} >= -180 AND ${lon} <= 180`;
  const usable = `(${first}) AND ${lat2} IS NOT NULL AND ${lon2} IS NOT NULL`;
  const value =
    op === "distance"
      ? `(2 * ${dbl(EARTH_RADIUS_M)} * asin(least(1, sqrt(sin(((${lat2} - ${lat}) * ${R}) / 2) * sin(((${lat2} - ${lat}) * ${R}) / 2) + cos(${lat} * ${R}) * cos(${lat2} * ${R}) * sin(((${lon2} - ${lon}) * ${R}) / 2) * sin(((${lon2} - ${lon}) * ${R}) / 2))))) / ${dbl(unit.factor)}`
      : `((atan2(sin(((${lon2} - ${lon}) * ${R})) * cos(${lat2} * ${R}), cos(${lat} * ${R}) * sin(${lat2} * ${R}) - sin(${lat} * ${R}) * cos(${lat2} * ${R}) * cos(((${lon2} - ${lon}) * ${R}))) / ${R}) + 360) % 360`;
  const { keep } = kept([outName]);
  const sql = `SELECT ${[...keep, `(CASE WHEN ${usable} THEN ${value} END) AS ${quoteIdent(outName)}`].join(", ")} FROM (SELECT *, row_number() OVER () AS _rn FROM (${fromSql})) ORDER BY _rn`;
  const counted = await one(engine, `SELECT count(*), count(*) FILTER (WHERE ${quoteIdent(outName)} IS NULL) FROM (${sql})`);
  return { sql, notes: [`${Number(counted[1] ?? 0)} of ${Number(counted[0] ?? 0)} rows have no usable place`] };
};

// ---- Hashing Encoding --------------------------------------------------------------------------------------------------------------------------

const foldHashingEncode: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const bits = p.numBits;
  if (typeof bits !== "number" || !Number.isInteger(bits) || bits < 4 || bits > 8 || taken(d)) return null;
  const bins = 2 ** bits;
  // The columns hashed: the ones named, or every text and true / false column.
  const listed = Array.isArray(p.columns) && p.columns.length > 0 ? new Set(p.columns as unknown[]) : null;
  const isText = (n: string): boolean => d.types[n] === "VARCHAR" || d.types[n] === "BOOLEAN";
  const targets = new Set<unknown>(listed ?? d.names.filter(isText));
  const hashed = d.names.filter((n) => targets.has(n));
  if (hashed.some((n) => !isText(n))) return null;
  const words = hashed.filter((n) => d.types[n] === "VARCHAR");
  if (!(await onlyAscii(engine, fromSql, words))) return null;
  // djb2 over the character codes with 32-bit arithmetic: h = ((h << 5) + h) ^ code, as JavaScript does it.
  const wrap = (x: string): string => `(xor((${x}) & 4294967295, 2147483648) - 2147483648)`;
  const hash = (n: string): string => {
    const s = d.types[n] === "BOOLEAN" ? `CAST(${quoteIdent(n)} AS VARCHAR)` : quoteIdent(n);
    const reduce = `list_reduce(list_prepend(CAST(5381 AS BIGINT), list_transform(string_split(${s}, ''), c -> CAST(ascii(c) AS BIGINT))), (h, c) -> xor(${wrap(`${wrap("h * 32")} + h`)}, c))`;
    return `CAST((CASE WHEN ${s} = '' THEN 5381 ELSE ${reduce} END) & 4294967295 AS BIGINT) % ${bins}`;
  };
  const inner = `SELECT *, ${hashed.map((n, i) => `${hash(n)} AS __h${i}`).join(", ")} FROM (${fromSql})`;
  const out: string[] = [];
  for (const n of d.names) {
    const at = hashed.indexOf(n);
    if (at < 0) out.push(quoteIdent(n));
    else for (let b = 0; b < bins; b++) out.push(`(CASE WHEN ${quoteIdent(n)} IS NULL THEN NULL WHEN __h${at} = ${b} THEN CAST(1 AS DOUBLE) ELSE CAST(0 AS DOUBLE) END) AS ${quoteIdent(`${n}_hash_${b}`)}`);
  }
  if (hashed.length === 0) return { sql: `SELECT ${out.join(", ")} FROM (${fromSql})`, notes: [`Hashing encoded ${targets.size} columns → ${bins} bins each`] };
  return { sql: `SELECT ${out.join(", ")} FROM (${inner})`, notes: [`Hashing encoded ${targets.size} columns → ${bins} bins each`] };
};

// ---- Random Under-Sampling and Over-Sampling ---------------------------------------------------------------------------------------------------

interface Classes {
  /** The classes in the order they first appear, with the number of rows of each. */
  list: { value: unknown; count: number }[];
  rows: number;
}

/** The classes of the target column, in order of first appearance, and the number of rows. Null when the step would read the column another way (see classy). */
async function classesOf(engine: EngineHandle, fromSql: string, d: Described, target: string): Promise<Classes | null> {
  if (!classy(d, target)) return null;
  const t = quoteIdent(target);
  const result = await engine.query(`SELECT ${t}, count(*), min(_rn) AS _first FROM (SELECT *, row_number() OVER () AS _rn FROM (${fromSql})) WHERE ${t} IS NOT NULL GROUP BY ${t} ORDER BY _first`);
  const rows = Number((await one(engine, `SELECT count(*) FROM (${fromSql})`))[0] ?? 0);
  return { list: result.rows.map((r) => ({ value: r[0], count: Number(r[1]) })), rows };
}

/** A class value as a SQL literal of the column's type. */
function classLiteral(value: unknown): string | null {
  if (typeof value === "string") return quoteLiteral(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null;
}

/** The places (counted from 0) of the rows of one class. */
async function placesOf(engine: EngineHandle, fromSql: string, target: string, value: unknown): Promise<number[] | null> {
  const literal = classLiteral(value);
  if (literal === null) return null;
  const result = await engine.query(`SELECT _rn - 1 FROM (SELECT ${quoteIdent(target)}, row_number() OVER () AS _rn FROM (${fromSql})) WHERE ${quoteIdent(target)} = ${literal} ORDER BY _rn`);
  return result.rows.map((r) => Number(r[0]));
}

/** What the two resamplers share: the target column the graph names, and whether the step must do nothing (no target, or none in the table). */
function resamplerTarget(p: Params, d: Described): { target: string | null; none: boolean } | null {
  if (d.names.some((n) => n === "split")) return null;
  const named = p._targetColumn;
  if (typeof named !== "string" || named === "" || !d.names.includes(named)) return { target: null, none: true };
  return { target: named, none: false };
}

const ratioOf = (p: Params): number | null => {
  const r = p.targetRatio ?? 1;
  return typeof r === "number" && Number.isFinite(r) && r > 0 ? r : null;
};
const seedOf = (p: Params): number | null => {
  const s = p.randomSeed ?? 42;
  return typeof s === "number" && Number.isFinite(s) ? s : null;
};

const foldRandomUndersample: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const found = resamplerTarget(p, d);
  const [ratio, seed] = [ratioOf(p), seedOf(p)];
  if (!found || taken(d) || ratio === null || seed === null) return null;
  const nothing = { sql: `SELECT * FROM (${fromSql})`, state: { majorityClass: "", targetCount: 0 }, notes: ["random-undersample: no-op at inference"] };
  if (found.none) return nothing;
  const classes = await classesOf(engine, fromSql, d, found.target!);
  if (!classes || classes.rows > MAX_ROWS || classes.list.length === 0) return null;
  let majority = classes.list[0];
  let smallest = Infinity;
  let largest = 0;
  for (const c of classes.list) {
    if (c.count > largest) {
      largest = c.count;
      majority = c;
    }
    if (c.count < smallest) smallest = c.count;
  }
  const targetCount = Math.round(smallest / ratio);
  const state = { majorityClass: majority.value, targetCount };
  if (!targetCount) return { ...nothing, state };
  const places = await placesOf(engine, fromSql, found.target!, majority.value);
  if (!places) return null;
  const rng = makeLcg(seed);
  for (let i = places.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [places[i], places[j]] = [places[j], places[i]];
  }
  // One letter for each row: 1 kept, 0 left out (a majority row that the shuffle did not keep).
  const letters = new Array<string>(classes.rows).fill("1");
  for (const i of places.slice(targetCount)) letters[i] = "0";
  const removed = places.length - Math.min(places.length, targetCount);
  return {
    sql: `SELECT ${d.names.map(quoteIdent).join(", ")} FROM (SELECT *, row_number() OVER () AS _rn FROM (${fromSql})) WHERE substr(${quoteLiteral(letters.join(""))}, CAST(_rn AS BIGINT), 1) = '1' ORDER BY _rn`,
    state,
    notes: [`Removed ${removed} majority-class (${String(majority.value)}) rows`],
  };
};

const foldRandomOversample: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const d = await describe(engine, fromSql);
  const found = resamplerTarget(p, d);
  const [ratio, seed] = [ratioOf(p), seedOf(p)];
  if (!found || taken(d) || ratio === null || seed === null) return null;
  const nothing = { sql: `SELECT * FROM (${fromSql})`, state: { minorityClass: "", targetCount: 0 }, notes: ["random-oversample: no-op at inference"] };
  if (found.none) return nothing;
  const classes = await classesOf(engine, fromSql, d, found.target!);
  if (!classes || classes.rows > MAX_ROWS) return null;
  let minority: { value: unknown; count: number } | undefined;
  let smallest = Infinity;
  let largest = 0;
  for (const c of classes.list) {
    if (c.count < smallest) {
      smallest = c.count;
      minority = c;
    }
    if (c.count > largest) largest = c.count;
  }
  const targetCount = Math.round(largest * ratio);
  const state = { minorityClass: minority?.value ?? "", targetCount };
  if (!targetCount || !minority) return { ...nothing, state };
  const needed = targetCount - minority.count;
  if (needed <= 0) return { sql: `SELECT * FROM (${fromSql})`, state, notes: ["random-oversample: minority already at target ratio"] };
  if (needed > MAX_DRAW) return null;
  const places = await placesOf(engine, fromSql, found.target!, minority.value);
  if (!places) return null;
  const rng = makeLcg(seed);
  const copies: string[] = [];
  for (let i = 0; i < needed; i++) copies.push(`(${i}, ${places[Math.floor(rng() * places.length)] + 1})`);
  const columns = d.names.map(quoteIdent).join(", ");
  const numbered = `SELECT *, row_number() OVER () AS _rn FROM (${fromSql})`;
  const sql =
    `SELECT ${columns} FROM (` +
    `SELECT ${columns}, 0 AS _a, _rn AS _b FROM (${numbered}) ` +
    `UNION ALL SELECT ${d.names.map((n) => `n.${quoteIdent(n)}`).join(", ")}, 1 AS _a, c._k AS _b FROM (VALUES ${copies.join(", ")}) AS c(_k, _rn) JOIN (${numbered}) AS n ON n._rn = c._rn` +
    `) ORDER BY _a, _b`;
  return { sql, state, notes: [`Duplicated ${needed} minority-class (${String(minority.value)}) rows`] };
};

// ---- Text steps: Normalize Values Within a Delimited Cell and Stopword Removal ---------------------------------------------------------------------

/** What JavaScript's trim() takes off the ends of ASCII text, and what its \s splits on. */
const SPACES = String.raw`[ \t\n\x0B\f\r]`;
const MAX_WORDS = 5_000;

/** What the step's own fit() learns from its settings, or the state the step was given: null when the settings make the step fail in memory (it then runs there and says why). */
function learned(step: { transformId: string; params: unknown }, given: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (given !== undefined) return given;
  const t = getTransform(step.transformId);
  if (!t) return null;
  const empty: DataFrame = { columns: [], rowCount: 0 };
  try {
    return t.fit(empty, step.params as never) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The text column a text step works on, as a name: only a text column of this table, and none of the names the folders use for themselves. */
async function textColumn(engine: EngineHandle, fromSql: string, name: unknown): Promise<{ d: Described; column: string } | null> {
  if (typeof name !== "string" || name === "") return null;
  const d = await describe(engine, fromSql);
  if (taken(d) || !d.names.includes(name) || d.types[name] !== "VARCHAR") return null;
  return { d, column: name };
}

/** The words of a cell as a list: cut at the delimiter and trimmed (a delimiter), or cut at runs of spaces (none); the empty ones gone, as the steps in memory do. */
const wordsOf = (v: string, delimiter: string | null): string =>
  delimiter === null
    ? `list_filter(string_split_regex(${v}, ${quoteLiteral(`${SPACES}+`)}), s -> s <> '')`
    : `list_filter(list_transform(string_split(${v}, ${quoteLiteral(delimiter)}), s -> regexp_replace(s, ${quoteLiteral(String.raw`^${SPACES}+|${SPACES}+$`)}, '', 'g')), s -> s <> '')`;

const foldNormalizeTokens: Folder = async (step, fromSql, engine, given) => {
  const state = learned(step, given);
  if (state === null) return null;
  const { column, delimiter, outputDelimiter, map, unmappedBehavior, dedupe } = state;
  if (typeof delimiter !== "string" || delimiter === "" || typeof outputDelimiter !== "string") return null;
  if (typeof map !== "object" || map === null || Array.isArray(map)) return null;
  const pairs = Object.entries(map as Record<string, unknown>);
  if (pairs.length > MAX_WORDS || pairs.some(([, to]) => typeof to !== "string")) return null;
  const found = await textColumn(engine, fromSql, column);
  if (!found) return null;
  const v = quoteIdent(found.column);
  // Every cell is ASCII, and none has a word the step in memory finds in an object's own members (`constructor`, `__proto__`: it reads them as mapped).
  const outside = quoteLiteral(String.raw`[^\x{0}-\x{7f}]`);
  const bad = await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE regexp_matches(${v}, ${outside}) OR regexp_matches(lower(${v}), 'constructor|__proto__')`);
  if (Number(bad[0] ?? 0) > 0) return null;

  const lookup = (word: string): string =>
    pairs.length === 0 ? "CAST(NULL AS VARCHAR)" : `(CASE lower(${word}) ${pairs.map(([from, to]) => `WHEN ${quoteLiteral(from)} THEN ${quoteLiteral(to as string)}`).join(" ")} END)`;
  const words = wordsOf(v, delimiter);
  const mapped = unmappedBehavior === "leave_as_is" ? `list_transform(${words}, s -> coalesce(${lookup("s")}, s))` : `list_transform(list_filter(${words}, s -> ${lookup("s")} IS NOT NULL), s -> ${lookup("s")})`;
  const kept = dedupe ? `list_filter(__m0, (x, i) -> list_position(__m0, x) = i)` : "__m0";
  const select = found.d.names.map((n) => (n === found.column ? `(CASE WHEN ${v} IS NULL THEN NULL ELSE array_to_string(__m, ${quoteLiteral(outputDelimiter)}) END) AS ${quoteIdent(n)}` : quoteIdent(n)));
  const sql = `SELECT ${select.join(", ")} FROM (SELECT *, ${kept} AS __m FROM (SELECT *, ${mapped} AS __m0 FROM (${fromSql})))`;
  const count = await one(engine, `SELECT count(${v}), coalesce(sum(len(list_filter(${words}, s -> ${lookup("s")} IS NOT NULL))), 0) FROM (${fromSql})`);
  return { sql, state, notes: [`Normalized ${Number(count[1] ?? 0)} token(s) across ${Number(count[0] ?? 0)} cell(s) in "${found.column}"`] };
};

const foldRemoveStopwords: Folder = async (step, fromSql, engine, given) => {
  const state = learned(step, given);
  if (state === null || !Array.isArray(state.stopSet)) return null;
  const stops = Array.from(new Set(state.stopSet.filter((w): w is string => typeof w === "string")));
  if (stops.length > MAX_WORDS) return null;
  const found = await textColumn(engine, fromSql, (step.params as Params).column);
  if (!found) return null;
  const json = state.outputFormat === "array-json";
  const v = quoteIdent(found.column);
  // Plain ASCII (for the JSON output, no character JSON writes another way than the step does), and no cell that is already a list written as JSON: the step reads those another way.
  const odd = quoteLiteral(json ? String.raw`[^\x09-\x0d\x20-\x7e]` : String.raw`[^\x{0}-\x{7f}]`);
  const bad = await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE regexp_matches(${v}, ${odd}) OR starts_with(${v}, '[')`);
  if (Number(bad[0] ?? 0) > 0) return null;

  const words = wordsOf(v, null);
  const kept = stops.length === 0 ? words : `list_filter(${words}, s -> NOT (lower(s) IN (${stops.map(quoteLiteral).join(", ")})))`;
  const written = json ? `CAST(to_json(${kept}) AS VARCHAR)` : `array_to_string(${kept}, ' ')`;
  const select = found.d.names.map((n) => (n === found.column ? `(CASE WHEN ${v} IS NULL THEN NULL ELSE ${written} END) AS ${quoteIdent(n)}` : quoteIdent(n)));
  const counted = await one(engine, `SELECT count(*), coalesce(sum(len(${words}) - len(${kept})), 0) FROM (${fromSql})`);
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})`, state, notes: [`Removed ${Number(counted[1] ?? 0)} stopword tokens across ${Number(counted[0] ?? 0)} rows`] };
};

// ---- IP Address Conversion ---------------------------------------------------------------------------------------------------------------------

// JavaScript reads the parts of an address with Number(), which takes "", "0x10", "1e1" and " 7 " as numbers, and a number with parseInt(), which takes "12abc" as 12. SQL does neither, so the fold
// answers only for cells it can read the way JavaScript does and refuses the step when the column holds any other kind that JavaScript might take: a cell without exactly three dots is not an
// address (empty in both), and one with three dots must have four parts of plain digits, with at most spaces and line breaks round them; a number written as text must be plain digits with an
// optional sign, or start with a character that parseInt cannot read as a number (a letter, say).
const IP_SPACE = String.raw`[ \t\n\f\r]*`;
const IP_PART = `^${IP_SPACE}[0-9]{1,15}${IP_SPACE}$`;
const IP_NUMBER = `^${IP_SPACE}[+-]?[0-9]{1,15}${IP_SPACE}$`;
// JavaScript's white space, which parseInt skips before it reads: anything else that starts a cell and is not a digit or a sign makes parseInt give NaN
const IP_NOT_NUMBER = String.raw`^[^0-9+\-\t\n\v\f\r \x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]`;

const foldIpConvert: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const direction = p.direction === undefined || p.direction === null ? "to-int" : p.direction;
  if (direction !== "to-int" && direction !== "to-string") return null;
  const column = text(p.column);
  const d = await describe(engine, fromSql);
  if (!d.names.includes(column) || taken(d)) return null;
  const named = p.newColumnName === undefined || p.newColumnName === null ? null : text(p.newColumnName);
  const appended = named !== null && named !== "";
  if (appended && d.names.includes(named)) return null;
  const type = d.types[column] ?? "";
  const c = quoteIdent(column);
  let value: string;
  let refused: string; // a count of the cells the fold cannot answer for: it must be 0
  if (direction === "to-int") {
    if (type !== "VARCHAR") return null;
    const dots = `(length(${c}) - length(replace(${c}, '.', '')))`;
    const part = (k: number) => `TRY_CAST(regexp_extract(split_part(${c}, '.', ${k}), '[0-9]+') AS BIGINT)`;
    const plain = [1, 2, 3, 4].map((k) => `regexp_matches(split_part(${c}, '.', ${k}), ${quoteLiteral(IP_PART)})`).join(" AND ");
    refused = `SELECT count(*) FROM (${fromSql}) WHERE ${c} IS NOT NULL AND ${dots} = 3 AND NOT (${plain})`;
    const range = [1, 2, 3, 4].map((k) => `${part(k)} > 255`).join(" OR ");
    value = `(CASE WHEN ${c} IS NULL OR ${dots} <> 3 THEN NULL WHEN ${range} THEN NULL ELSE CAST(${part(1)} * 16777216 + ${part(2)} * 65536 + ${part(3)} * 256 + ${part(4)} AS DOUBLE) END)`;
  } else {
    const whole = /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|UTINYINT|USMALLINT|UINTEGER)$/.test(type);
    if (type !== "VARCHAR" && !whole) return null;
    // the number as parseInt reads it, whole, kept in what a JavaScript number holds exactly
    const n = whole ? `CAST(${c} AS BIGINT)` : `(CASE WHEN regexp_matches(${c}, ${quoteLiteral(`^${IP_SPACE}-`)}) THEN -1 ELSE 1 END * TRY_CAST(regexp_extract(${c}, '[0-9]+') AS BIGINT))`;
    refused = whole
      ? `SELECT count(*) FROM (${fromSql}) WHERE abs(CAST(${c} AS HUGEINT)) > 9007199254740991`
      : `SELECT count(*) FROM (${fromSql}) WHERE ${c} IS NOT NULL AND ${c} <> '' AND NOT regexp_matches(${c}, ${quoteLiteral(IP_NUMBER)}) AND NOT regexp_matches(${c}, ${quoteLiteral(IP_NOT_NUMBER)})`;
    const u = `(((${n} % 4294967296) + 4294967296) % 4294967296)`;
    const octet = (shift: number) => `CAST((${u} >> ${shift}) & 255 AS VARCHAR)`;
    const nan = whole ? "FALSE" : `(${c} = '' OR regexp_matches(${c}, ${quoteLiteral(IP_NOT_NUMBER)}))`;
    value = `(CASE WHEN ${c} IS NULL OR ${nan} THEN NULL ELSE ${octet(24)} || '.' || ${octet(16)} || '.' || ${octet(8)} || '.' || ${octet(0)} END)`;
  }
  if (Number((await one(engine, refused))[0] ?? 0) > 0) return null;
  const select = appended ? [...d.names.map(quoteIdent), `${value} AS ${quoteIdent(named)}`] : d.names.map((n) => (n === column ? `${value} AS ${quoteIdent(n)}` : quoteIdent(n)));
  const failed = await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${c} IS NOT NULL AND ${value} IS NULL`);
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})`, notes: [`ip-convert (${direction}): ${Number(failed[0] ?? 0)} parse failures → null`] };
};

// ---- URL Parameter Parsing ---------------------------------------------------------------------------------------------------------------------

// The step reads each cell with the WHATWG URL parser (`new URL`), which lower-cases a host, drops a port that is the scheme's own, resolves "." and ".." in a path, changes IPv4-looking hosts, converts
// non-ASCII hosts, encodes some characters and fails on much else. SQL can say the same for URLs written plainly, so the fold answers only when every cell is one: http or https, a host of ASCII
// letters, digits and hyphens whose last label starts with a letter (so it is no IPv4 address), no user and password, a port of at most five digits up to 65535, a path of the characters the parser leaves
// alone with no "." or ".." segment, a query and a fragment of the same kind (no "+" or "%" in the query, where `searchParams` decodes them). A cell that is not one such URL (even a valid one the
// parser would take, or an empty cell, which it fails on and the step counts) keeps the step in memory, which then counts its parse errors; so the fold has none to count.
const URL_HOST = "[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9][a-z0-9-]*)*";
const URL_PLAIN = `(?i)^(https?)://(${URL_HOST})(?::([0-9]{1,5}))?(/[A-Za-z0-9._~/+,:@=!$&*();-]*)?(?:\\?([A-Za-z0-9._~=&/?:@!$*(),;-]*))?(?:#([A-Za-z0-9._~/?:@!$&*()+,;=-]*))?$`;
const URL_KNOWN = ["hostname", "pathname", "protocol", "port", "search", "hash", "origin"];

const foldUrlParse: Folder = async (step, fromSql, engine) => {
  const p = step.params as Params;
  const column = text(p.column);
  const d = await describe(engine, fromSql);
  if (!d.names.includes(column) || taken(d) || d.types[column] !== "VARCHAR") return null;
  const extract = p.extract === undefined || p.extract === null ? ["hostname"] : p.extract;
  if (!Array.isArray(extract) || extract.some((k) => typeof k !== "string")) return null;
  const keys = extract as string[];
  if (new Set(keys).size !== keys.length) return null;
  for (const key of keys) {
    // a query parameter is looked up by a name written plainly, and a name that is none of the seven is a column of empty cells in the step: only the names it knows are folded
    if (key.startsWith("param:") ? !/^[A-Za-z0-9._~-]+$/.test(key.slice(6)) : !URL_KNOWN.includes(key)) return null;
  }
  const colKey = column.replace(/[^a-z0-9_]/gi, "_");
  const outputs = keys.map((key) => `${colKey}_${key.replace(":", "_")}`);
  if (new Set(outputs).size !== outputs.length || outputs.some((n) => d.names.includes(n))) return null;
  const c = quoteIdent(column);
  const pattern = quoteLiteral(URL_PLAIN);
  const part = (group: number) => `regexp_extract(${c}, ${pattern}, ${group})`;
  const host = part(2);
  const port = `TRY_CAST(${part(3)} AS INTEGER)`;
  const own = `((lower(${part(1)}) = 'http' AND ${port} = 80) OR (lower(${part(1)}) = 'https' AND ${port} = 443))`;
  const shownPort = `(CASE WHEN ${port} IS NULL OR ${own} THEN NULL ELSE CAST(${port} AS VARCHAR) END)`;
  const query = part(5);
  const found = (name: string) => `list_filter(string_split(${query}, '&'), x -> split_part(x, '=', 1) = ${quoteLiteral(name)})`;
  const value: Record<string, string> = {
    hostname: `lower(${host})`,
    pathname: `COALESCE(NULLIF(${part(4)}, ''), '/')`,
    protocol: `lower(${part(1)})`,
    port: shownPort,
    search: `(CASE WHEN ${query} <> '' THEN '?' || ${query} END)`,
    hash: `(CASE WHEN ${part(6)} <> '' THEN '#' || ${part(6)} END)`,
    origin: `(lower(${part(1)}) || '://' || lower(${host}) || COALESCE(':' || ${shownPort}, ''))`,
  };
  // inside a query, the first pair whose name is the key: its value is what follows the first "=" ("" when there is none), or empty when no pair has the name
  const expression = (key: string) => {
    const base = key.startsWith("param:")
      ? `(CASE WHEN len(${found(key.slice(6))}) = 0 THEN NULL ELSE regexp_extract(${found(key.slice(6))}[1], '^[^=]*=(.*)$', 1) END)`
      : value[key];
    return `(CASE WHEN ${c} IS NULL THEN NULL ELSE ${base} END)`;
  };
  // the cells it can answer for: every cell that is not empty is one plain URL
  const plainUrl =
    `regexp_full_match(${c}, ${pattern}) AND NOT regexp_matches(${part(4)}, '(^|/)\\.\\.?(/|$)') AND COALESCE(${port} <= 65535, TRUE)` +
    ` AND regexp_matches(${host}, '(?i)(^|\\.)[a-z][a-z0-9-]*$') AND NOT regexp_matches(${host}, '(?i)(^|\\.)xn--')`;
  if (Number((await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${c} IS NOT NULL AND NOT (${plainUrl})`))[0] ?? 0) > 0) return null;
  const select = [...d.names.map(quoteIdent), ...keys.map((key, i) => `${expression(key)} AS ${quoteIdent(outputs[i])}`)];
  return { sql: `SELECT ${select.join(", ")} FROM (${fromSql})`, notes: [`url-parse: extracted [${keys.join(", ")}]; 0 parse errors`] };
};

// ---- As-Of Temporal Join -----------------------------------------------------------------------------------------------------------------------

// The step reads each left cell with `new Date(String(cell))`, which takes many layouts (and a local time when a date and time have no zone), rolls "2024-02-30" over to March 1, and gives NaN for the
// rest. The fold answers only for cells written as a calendar date, or a date and a time with a Z, that mean one moment (a real day, hour below 24, minute and second below 60, at most three decimals
// of a second), and keeps the step in memory when one is anything else. The right table is the step's own snapshot, so the step's fit() has already read and sorted it: the fold writes that into
// the query (at most 50,000 rows), takes for each left row the last right row whose time is not after its own (an ASOF join, with the last of equal times as the step's binary search finds it),
// and leaves the cells empty when that row is farther away than the tolerance.
const ASOF_PLAIN = String.raw`^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,3})?)?Z)?$`;
const ASOF_MAX_RIGHT = 50_000;

const foldAsOfJoin: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const column = p.leftTimestampColumn;
  if (typeof column !== "string" || column === "") return null;
  const d = await describe(engine, fromSql);
  if (!d.names.includes(column) || taken(d) || d.types[column] !== "VARCHAR") return null;
  const state = learned(step, given) as { sortedTimestamps?: unknown; rightColumnData?: unknown; rightColumns?: unknown; tolerance?: unknown } | null;
  if (!state || !Array.isArray(state.sortedTimestamps) || !Array.isArray(state.rightColumns) || typeof state.rightColumnData !== "object" || state.rightColumnData === null) return null;
  const times = state.sortedTimestamps as unknown[];
  const names = state.rightColumns as unknown[];
  const tolerance = state.tolerance;
  if (times.length > ASOF_MAX_RIGHT || !times.every((t) => typeof t === "number" && !Number.isNaN(t) && t !== Number.POSITIVE_INFINITY)) return null;
  if (!names.every((n): n is string => typeof n === "string" && n !== "") || new Set(names).size !== names.length || names.some((n) => d.names.includes(n as string))) return null;
  if (tolerance !== undefined && tolerance !== null && (typeof tolerance !== "number" || !Number.isFinite(tolerance))) return null;
  const data = state.rightColumnData as Record<string, unknown>;
  // one SQL type for a column of the right table: a column that is not in the snapshot is empty
  const literals: string[][] = [];
  const kinds: string[] = [];
  for (const name of names as string[]) {
    const values = data[name];
    if (values === undefined || (Array.isArray(values) && values.length === 0)) {
      literals.push(times.map(() => "NULL"));
      kinds.push("VARCHAR");
      continue;
    }
    if (!Array.isArray(values) || values.length !== times.length) return null;
    const seen = new Set(values.filter((v) => v !== null && v !== undefined).map((v) => typeof v));
    if (seen.size > 1 || [...seen].some((t) => t !== "number" && t !== "string" && t !== "boolean")) return null;
    if (values.some((v) => typeof v === "number" && !Number.isFinite(v))) return null;
    kinds.push(seen.has("number") ? "DOUBLE" : seen.has("boolean") ? "BOOLEAN" : "VARCHAR");
    literals.push(values.map((v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? dbl(v) : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : quoteLiteral(v as string))));
  }
  const c = quoteIdent(column);
  const stamp = `CAST(replace(${c}, 'Z', '') AS TIMESTAMP)`;
  const real = `regexp_matches(${c}, ${quoteLiteral(ASOF_PLAIN)}) AND TRY_CAST(replace(${c}, 'Z', '') AS TIMESTAMP) IS NOT NULL AND strftime(TRY_CAST(replace(${c}, 'Z', '') AS TIMESTAMP), '%Y-%m-%dT%H:%M') = substr(${c} || 'T00:00', 1, 16)`;
  if (Number((await one(engine, `SELECT count(*) FROM (${fromSql}) WHERE ${c} IS NOT NULL AND NOT (${real})`))[0] ?? 0) > 0) return null;
  const left = d.names.map(quoteIdent);
  const limited = typeof tolerance === "number" && tolerance > 0;
  const rightNames = (names as string[]).map(quoteIdent);
  if (times.length === 0) {
    const empty = (names as string[]).map((n) => `CAST(NULL AS VARCHAR) AS ${quoteIdent(n)}`);
    const rows = Number((await one(engine, `SELECT count(*) FROM (${fromSql})`))[0] ?? 0);
    return { sql: `SELECT ${[...left, ...empty].join(", ")} FROM (${numbered(fromSql)}) ORDER BY _rn`, state, notes: [`Joined 0/${rows} rows with right dataset`] };
  }
  const time = (t: unknown) => (t === Number.NEGATIVE_INFINITY ? "CAST('-Infinity' AS DOUBLE)" : dbl(t as number));
  const rows = times.map((t, k) => `(${k}, ${time(t)}${literals.map((l) => `, ${l[k]}`).join("")})`).join(", ");
  const heads = (names as string[]).map((_, i) => `__c${i}`);
  const cte =
    `WITH __r0(__k, __t${heads.map((h) => `, ${h}`).join("")}) AS (VALUES ${rows}), ` +
    `__r AS (SELECT * FROM __r0 QUALIFY row_number() OVER (PARTITION BY __t ORDER BY __k DESC) = 1), ` +
    `__l AS (SELECT *, row_number() OVER () AS _rn, CAST(epoch_ms(CASE WHEN ${c} IS NULL THEN NULL ELSE ${stamp} END) AS DOUBLE) AS __lt FROM (${fromSql})), ` +
    `__m AS (SELECT __l.*, __r.__k AS __mk, __r.__t AS __mt${heads.map((h) => `, __r.${h}`).join("")} FROM __l ASOF LEFT JOIN __r ON __l.__lt >= __r.__t)`;
  const within = limited ? `(__mk IS NOT NULL AND (__lt - __mt) <= ${dbl(tolerance as number)})` : "(__mk IS NOT NULL)";
  const select = [...left, ...rightNames.map((n, i) => `(CASE WHEN ${within} THEN ${heads[i]} END) AS ${n}`)];
  const counted = await one(engine, `${cte} SELECT count(*), count(*) FILTER (WHERE ${within}) FROM __m`);
  return { sql: `${cte} SELECT ${select.join(", ")} FROM __m ORDER BY _rn`, state, notes: [`Joined ${Number(counted[1] ?? 0)}/${Number(counted[0] ?? 0)} rows with right dataset`] };
};

export const SPECIAL_FOLDERS: Record<string, Folder> = {
  "as-of-join": foldAsOfJoin,
  "ip-convert": foldIpConvert,
  "url-parse": foldUrlParse,
  "geo-calculate": foldGeoCalculate,
  "hashing-encode": foldHashingEncode,
  "random-undersample": foldRandomUndersample,
  "random-oversample": foldRandomOversample,
  "normalize-delimited-tokens": foldNormalizeTokens,
  "remove-stopwords": foldRemoveStopwords,
};
