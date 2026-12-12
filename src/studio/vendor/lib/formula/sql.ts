// A formula written as DuckDB SQL, so a Custom column can be worked out inside the database on a table too big for the browser's memory.
//
// The formula language is dynamically typed: a column of text can hold numbers written as text, Yes/No words and empty cells, and one cell decides whether
// "+" adds or joins. SQL decides types before it sees a row. So this translation is typed by what the engine reports for each column (DESCRIBE), and it
// only translates a formula whose meaning is the same for every value those types can hold. When it cannot be sure it says why and the caller runs the
// formula the JavaScript way instead, which is always right and only limited by the row count. Every refusal is a feature of this file, not an error.
//
// Where the two worlds differ in a way that cannot be closed, this file lists it so nobody has to rediscover it:
//  - sums and averages of decimal columns add the rows in a different order, so the last digit can differ (integers and money columns are exact);
//  - UPPER, LOWER, CONTAINS and the like lower-case with different rules for letters such as ß and İ, so they are translated only when the column is
//    checked to hold plain ASCII text (asciiOnly below, which the caller verifies with one query);
//  - text compares by code point in SQL and by UTF-16 unit in JavaScript, which differ only for the rarest characters (above U+FFFF against U+E000-U+FFFF);
//  - ±Infinity in a decimal column is read as empty (the formula engine does the same in arithmetic);
//  - EXP, LN, LOG, SIN, COS, TAN and POWER come from the database's math library in one place and JavaScript's in the other, which can differ in the last digit;
//  - running totals, shares of a total, moving averages, z-scores and PRODUCT add (or multiply) the rows in the database's own way, so the last digit of a decimal
//    can differ (whole numbers and money columns are exact).
// What is refused, on purpose: dates (text dates are read by rules a database does not share), regular expressions (RE2 and JavaScript read the same pattern
// differently), TEXT (JavaScript's toFixed and the database's printf round exact ties differently), BIN (labels are written with JavaScript's number formatting;
// the Bin tool in Transform has its own SQL), MODE (ties go to the smaller value, which no database function does), a row function (RANK, PREVIOUS, ...) inside
// CALCULATE (it would have to rank among the rows CALCULATE kept) and anything that needs a value to be known before the data is read (a size, a position, a count
// that is not written in the formula itself).

import { quoteIdent, quoteLiteral } from "../dataHub/engine/sql";
import { FALSE_WORDS, TRUE_WORDS, parseBooleanLike } from "../ml/preprocessing/booleanWords";
import { ACROSS_ARITY, ENGINE_ONLY_ACROSS, canBeOver, canonicalFunctionName, parseExpression, type ExprNode } from "./engine";
import { isBlank, toBoolean, toNumber } from "./values";

/** What a column holds, as far as a formula cares. `integer` is a column of whole numbers small enough that writing one as text is the same in SQL and in JavaScript. */
export interface SqlColumn {
  kind: "number" | "integer" | "boolean" | "text";
  /** A FLOAT or DOUBLE column, which can hold NaN and ±Infinity; those read as empty. */
  floating?: boolean;
}

/** The kind of a DuckDB column type (as DESCRIBE writes it), or null for a type a formula is not translated on (dates, lists, ...). */
export function columnFromDuckType(type: string): SqlColumn | null {
  const t = type.trim().toUpperCase();
  if (/^(TINYINT|SMALLINT|INTEGER|INT|UTINYINT|USMALLINT|UINTEGER)$/.test(t)) return { kind: "integer" };
  if (/^(BIGINT|UBIGINT|HUGEINT|UHUGEINT)$/.test(t) || /^DECIMAL\(/.test(t)) return { kind: "number" };
  if (/^(FLOAT|REAL|DOUBLE)$/.test(t)) return { kind: "number", floating: true };
  if (t === "BOOLEAN") return { kind: "boolean" };
  if (t === "VARCHAR" || t === "TEXT" || t === "STRING") return { kind: "text" };
  return null;
}

const MAX_SQL_LENGTH = 150_000;

export interface FormulaSql {
  /** A SQL expression over the table's columns: DOUBLE, BOOLEAN or VARCHAR as `type` says, and NULL where the formula gives an empty cell. May use window functions. */
  sql: string;
  type: "number" | "boolean" | "text";
  /** Text columns that must hold only ASCII characters for this translation to match the JavaScript one. The caller checks them and falls back if one does not. */
  asciiOnly: string[];
  /** True when the SQL reads the row-order column named in the options, so the caller must add it (1, 2, 3, ... in the table's own order) and keep that order. */
  needsOrder: boolean;
}

export interface FormulaSqlOptions {
  /** The name of a column that holds each row's place in the table: 1, 2, 3, ... in the table's own order. The functions of the rows around a row (ROWNUMBER, RANK,
   *  RUNNINGTOTAL, PREVIOUS, FIRST, RAND, ...) read it; without one they are not translated. The caller picks a name no column of the table has. */
  rowOrder?: string;
  /** A measure worked out once per group of a GROUP BY (a bar, a slice, a card: the Dashboard's engine path), as evaluateMeasure works it out on the group's rows: each
   *  summary is a plain aggregate of the group, not a window over the table, and a name outside a summary is a measure or a parameter (`measures`, by name). ALL() in
   *  CALCULATE goes back to every row of the table before the chart's filters, which is `allRows` (the SQL of a FROM item). `where` is a condition every summary of the
   *  measure keeps to, as if the group's rows had been narrowed by it (a piece of a bar split by Color). Functions of the rows around a row, OVER and ALLEXCEPT are not
   *  translated in a measure. */
  grouped?: { measures?: ReadonlyMap<string, ExprNode>; allRows?: string; where?: string };
}

export type FormulaSqlOutcome = ({ ok: true } & FormulaSql) | { ok: false; reason: string };

// ---- the typed tree --------------------------------------------------------------------------------------------------------------------------

/** A number, or an empty cell as NULL. `text` is the SQL that writes the value as JavaScript's String() would, present only when that is exact. */
interface Num {
  k: "num";
  sql: string;
  lit?: number;
  text?: string;
}
/** true or false, never empty (what a comparison or AND gives). */
interface Bool {
  k: "bool";
  sql: string;
  lit?: boolean;
}
/** A true/false column or a result that may be empty. */
interface BCell {
  k: "bcell";
  sql: string;
}
/** What it is known to be at compile time that cannot change with the data, so a later "+" can tell a join from a sum. */
interface Proof {
  any?: boolean;
  head?: boolean;
  tail?: boolean;
}
/** Text. The value may still read as a number ("12") or a Yes/No word; only a literal is known. */
interface Str {
  k: "str";
  sql: string;
  lit?: string;
  nullable: boolean;
  /** The text columns whose values flow into this one. */
  cols: readonly string[];
  proof?: Proof;
}
/** The empty cell on its own: BLANK(), or a branch that gives nothing. */
interface Nil {
  k: "nil";
}
type T = Num | Bool | BCell | Str | Nil;

class Refusal extends Error {}
const refuse = (why: string): never => {
  throw new Refusal(why);
};

// ---- SQL pieces ------------------------------------------------------------------------------------------------------------------------------

/** The characters JavaScript's trim() removes, as the inside of a regular-expression character class. */
const SPACE = String.raw`\x{9}-\x{d}\x{20}\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`;
const NOT_SPACE = quoteLiteral(`[^${SPACE}]`);
// Must stay the same pattern as NUMBER_TEXT in values.ts, with the spaces JavaScript trims allowed around it.
const NUMBER_PATTERN = quoteLiteral(String.raw`^[${SPACE}]*[-+]?(\d{1,3}(,\d{3})+(\.\d+)?|(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?)[${SPACE}]*$`);
const DECIMAL_PATTERN = quoteLiteral(String.raw`^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$`);
const TRIM_PATTERN = quoteLiteral(`^[${SPACE}]+|[${SPACE}]+$`);

const dbl = (v: number): string => (Number.isFinite(v) ? `CAST(${quoteLiteral(String(v))} AS DOUBLE)` : refuse("a number too large to write down"));
const ONE = dbl(1);
const ZERO = dbl(0);
const NULL_NUM = "CAST(NULL AS DOUBLE)";
const NULL_STR = "CAST(NULL AS VARCHAR)";
const NULL_BOOL = "CAST(NULL AS BOOLEAN)";

export const trimText = (s: string): string => `regexp_replace(${s}, ${TRIM_PATTERN}, '', 'g')`;
/** TRIM: the ends trimmed, and a run of spaces inside made one. */
const trimFormula = (s: string): string => `regexp_replace(${trimText(s)}, ' {2,}', ' ', 'g')`;
export const blankText = (s: string): string => `(${s} IS NULL OR NOT regexp_matches(${s}, ${NOT_SPACE}))`;
/** The SQL for the number a text cell holds (NULL when it is not one), by the engine's rules: see NUMBER_TEXT in values.ts. */
export const numberText = (s: string): string => {
  const parsed = `TRY_CAST(REPLACE(${trimText(s)}, ',', '') AS DOUBLE)`;
  // "1e999" is shaped like a number but is not one that fits: it is empty, as in JavaScript.
  return `(CASE WHEN regexp_matches(${s}, ${NUMBER_PATTERN}) AND isfinite(${parsed}) THEN ${parsed} END)`;
};
/** An empty cell where the arithmetic overflowed (1e300 * 1e300), as the formula engine does; SQL would carry an infinity along. */
const finite = (e: string): string => `(CASE WHEN isfinite(${e}) THEN ${e} END)`;
/** parseBooleanLike for text: true, false or NULL. */
export function boolWord(s: string): string {
  const w = `lower(${trimText(s)})`;
  const list = (words: readonly string[]) => words.map(quoteLiteral).join(", ");
  const n = `TRY_CAST(${w} AS DOUBLE)`;
  return `(CASE WHEN ${w} IN (${list(TRUE_WORDS)}) THEN true WHEN ${w} IN (${list(FALSE_WORDS)}) THEN false WHEN regexp_matches(${w}, ${DECIMAL_PATTERN}) THEN (CASE WHEN ${n} = 1 THEN true WHEN ${n} = 0 THEN false END) END)`;
}

// ---- reading a value the way the formula engine does ------------------------------------------------------------------------------------------

function blank(t: T): string {
  switch (t.k) {
    case "num":
      return t.lit !== undefined ? "false" : `(${t.sql} IS NULL)`;
    case "bool":
      return "false";
    case "bcell":
      return `(${t.sql} IS NULL)`;
    case "str":
      return t.lit !== undefined ? String(isBlank(t.lit)) : blankText(t.sql);
    case "nil":
      return "true";
  }
}

/** toNumber: a number, numeric text or true/false as 1/0; NULL for anything else. */
function num(t: T): string {
  switch (t.k) {
    case "num":
      return t.sql;
    case "bool":
      return `(CASE WHEN ${t.sql} THEN ${ONE} ELSE ${ZERO} END)`;
    case "bcell":
      return `(CASE WHEN ${t.sql} IS NULL THEN ${NULL_NUM} WHEN ${t.sql} THEN ${ONE} ELSE ${ZERO} END)`;
    case "str": {
      if (t.lit === undefined) return numberText(t.sql);
      const n = toNumber(t.lit);
      return n === null ? NULL_NUM : dbl(n);
    }
    case "nil":
      return NULL_NUM;
  }
}

/** toPlainNumber: like num, but true/false are not numbers (comparisons use this). */
const plain = (t: T): string => (t.k === "bool" || t.k === "bcell" ? NULL_NUM : num(t));

/** toBoolean: true or false, never empty. */
function truthy(t: T): string {
  switch (t.k) {
    case "num":
      return t.lit !== undefined ? String(toBoolean(t.lit)) : `COALESCE(${t.sql} <> 0, false)`;
    case "bool":
      return t.sql;
    case "bcell":
      return `COALESCE(${t.sql}, false)`;
    case "str":
      if (t.lit !== undefined) return String(toBoolean(t.lit));
      return `(CASE WHEN ${blankText(t.sql)} THEN false ELSE COALESCE(${boolWord(t.sql)}, true) END)`;
    case "nil":
      return "false";
  }
}

/** The text of a value (an empty cell is ""), as the engine's toText gives it. A number is written as text only when SQL can write it the same way. */
function text(t: T): string {
  switch (t.k) {
    case "num":
      if (t.lit !== undefined) return quoteLiteral(String(t.lit));
      return t.text ?? refuse("a number written as text (SQL and JavaScript write decimals differently)");
    case "bool":
      return t.lit !== undefined ? quoteLiteral(String(t.lit)) : `(CASE WHEN ${t.sql} THEN 'true' ELSE 'false' END)`;
    case "bcell":
      return `(CASE WHEN ${t.sql} IS NULL THEN '' WHEN ${t.sql} THEN 'true' ELSE 'false' END)`;
    case "str":
      return t.lit !== undefined ? quoteLiteral(t.lit) : t.nullable ? `COALESCE(${t.sql}, '')` : t.sql;
    case "nil":
      return "''";
  }
}

const colsOf = (t: T): readonly string[] => (t.k === "str" ? t.cols : []);

// ---- text that is certainly not a number ------------------------------------------------------------------------------------------------------

const NUMERIC_ALPHABET = /^[0-9.eE+\-,\s]*$/;

/** What a literal guarantees about any text it is part of: a character no number contains, or a first or last character no number starts or ends with. */
function literalProof(lit: string): Proof {
  const t = lit.trim();
  return { any: !NUMERIC_ALPHABET.test(lit), head: t !== "" && !/^[0-9.+-]/.test(t), tail: t !== "" && !/[0-9.]$/.test(t) };
}

/** Whether the engine's "+" is certain to join this value rather than add it, whatever the data holds. */
function provablyText(t: T): boolean {
  if (t.k !== "str") return false;
  if (t.lit !== undefined) return !isBlank(t.lit) && toNumber(t.lit) === null;
  return !!(t.proof?.any || t.proof?.head || t.proof?.tail);
}

function joined(a: T, b: T): Str {
  const proofOf = (t: T): Proof => (t.k === "str" ? (t.lit !== undefined ? literalProof(t.lit) : (t.proof ?? {})) : {});
  const pa = proofOf(a);
  const pb = proofOf(b);
  return {
    k: "str",
    sql: `(${text(a)} || ${text(b)})`,
    nullable: false,
    cols: [...colsOf(a), ...colsOf(b)],
    proof: { any: !!(pa.any || pb.any), head: !!pa.head, tail: !!pb.tail },
  };
}

// ---- comparison ------------------------------------------------------------------------------------------------------------------------------

type Compare = "=" | "<" | "<=" | ">" | ">=";

/** Numbers that differ only in the last bits of a double are equal (see numbersEqual in engine.ts): eight units of the last place, relative to the larger. */
const NEAR_SQL = "1.7763568394002505e-15";
const nearSql = (x: string, y: string): string => `COALESCE(ABS((${x}) - (${y})) <= ${NEAR_SQL} * GREATEST(ABS(${x}), ABS(${y})), false)`;
/** x op y for two numbers, with the tolerance: equal when near, and an ordering is false for two numbers that are near. */
function numCompare(x: string, op: Compare, y: string): string {
  switch (op) {
    case "=":
      return `((${x}) = (${y}) OR ${nearSql(x, y)})`;
    case "<":
      return `((${x}) < (${y}) AND NOT ${nearSql(x, y)})`;
    case ">":
      return `((${x}) > (${y}) AND NOT ${nearSql(x, y)})`;
    case "<=":
      return `((${x}) <= (${y}) OR ${nearSql(x, y)})`;
    default:
      return `((${x}) >= (${y}) OR ${nearSql(x, y)})`;
  }
}

/** The text of a value as String() writes it, or null when SQL could not write the same text. */
function compareText(t: T): string | null {
  if (t.k === "str") return t.lit !== undefined ? quoteLiteral(t.lit) : t.sql;
  if (t.k === "num") return t.lit !== undefined ? quoteLiteral(String(t.lit)) : (t.text ?? null);
  return null;
}

/** Text that is not a number, as far as the compiler can tell: a value of unknown text, or a literal that is not numeric. */
const canBeNonNumericText = (t: T): boolean => t.k === "str" && (t.lit === undefined || (!isBlank(t.lit) && toNumber(t.lit) === null));

/** equals / compare of the engine for numbers and text: empty on either side decides first, then two numbers compare as numbers, and anything else as text. */
function dynamicCompare(a: T, b: T, op: Compare): string {
  const ta = compareText(a);
  const tb = compareText(b);
  let textBranch: string;
  if (ta !== null && tb !== null) textBranch = `${ta} ${op} ${tb}`;
  else {
    // A number that cannot be written as text matters only when the other side may be text that is not a number; two numbers never reach the text branch.
    const other = ta === null ? b : a;
    if (canBeNonNumericText(other)) refuse("a comparison of a calculated number with text");
    textBranch = "false";
  }
  const [ba, bb] = [blank(a), blank(b)];
  const [na, nb] = [plain(a), plain(b)];
  return `(CASE WHEN ${ba} OR ${bb} THEN ${op === "=" ? `(${ba} AND ${bb})` : "false"} WHEN ${na} IS NOT NULL AND ${nb} IS NOT NULL THEN ${numCompare(na, op, nb)} ELSE ${textBranch} END)`;
}

const isBoolish = (t: T): boolean => t.k === "bool" || t.k === "bcell";
const boolSql = (t: T): string => (t.k === "bool" || t.k === "bcell" ? t.sql : refuse("internal: not a true/false value"));

/** equals(): true when the two are the same value, an empty cell equalling an empty cell. */
function equalsSql(a: T, b: T): string {
  if (a.k === "nil") return b.k === "nil" ? "true" : blank(b);
  if (b.k === "nil") return blank(a);

  if (isBoolish(a) && isBoolish(b)) return `(${boolSql(a)} IS NOT DISTINCT FROM ${boolSql(b)})`;
  if (isBoolish(a) || isBoolish(b)) {
    const [flag, other] = isBoolish(a) ? [a, b] : [b, a];
    const f = boolSql(flag);
    const empty = `(${blank(flag)} AND ${blank(other)})`;
    if (other.k === "num") return `(CASE WHEN ${blank(flag)} OR ${blank(other)} THEN ${empty} WHEN ${other.sql} = 1 THEN ${f} WHEN ${other.sql} = 0 THEN NOT ${f} ELSE false END)`;
    if (other.k === "str") {
      if (other.lit !== undefined) {
        if (isBlank(other.lit)) return blank(flag);
        const word = parseBooleanLike(other.lit);
        return word === null ? "false" : `COALESCE(${f} = ${word}, false)`;
      }
      return `(CASE WHEN ${blank(flag)} OR ${blank(other)} THEN ${empty} ELSE COALESCE(${f} = ${boolWord(other.sql)}, false) END)`;
    }
    return refuse("a true/false value compared with something that is neither true/false, a number nor text");
  }

  // Both are numbers or text. The common shapes get short SQL; everything else uses the full rule.
  if (a.k === "num" && b.k === "num") return `(${a.sql} IS NOT DISTINCT FROM ${b.sql} OR ${nearSql(a.sql, b.sql)})`;
  const [left, right] = a.k === "str" && a.lit !== undefined ? [b, a] : [a, b];
  if (right.k === "str" && right.lit !== undefined) {
    if (isBlank(right.lit)) return blank(left);
    const n = toNumber(right.lit);
    if (n !== null) return `COALESCE(${numCompare(plain(left), "=", dbl(n))}, false)`;
    if (left.k === "str") return `COALESCE(${left.sql} = ${quoteLiteral(right.lit)}, false)`;
    if (left.k === "num" && left.lit === undefined) return "false";
  }
  return dynamicCompare(a, b, "=");
}

/** compare() against an operator: false whenever either side is empty. */
function orderSql(a: T, b: T, op: Exclude<Compare, "=">): string {
  if (isBoolish(a) || isBoolish(b)) refuse("an ordering comparison of a true/false value");
  if (a.k === "nil" || b.k === "nil") return "false";
  if (a.k === "num" && b.k === "num") return `COALESCE(${numCompare(a.sql, op, b.sql)}, false)`;
  return dynamicCompare(a, b, op);
}

// ---- the translator --------------------------------------------------------------------------------------------------------------------------

const AGGREGATES = new Set(["SUM", "AVG", "COUNT", "COUNTBLANK", "DISTINCTCOUNT", "MEDIAN", "PRODUCT", "STDEV", "STDEVP", "VAR", "VARP", "PERCENTILE", "MIN", "MAX"]);
const CONDITIONAL_AGGREGATES: Record<string, string | null> = { COUNTIF: null, SUMIF: "SUM", AVERAGEIF: "AVG", MINIF: "MIN", MAXIF: "MAX", DISTINCTCOUNTIF: "DISTINCTCOUNT" };

/** The whole frame of a window: every row of its group. */
const WHOLE_GROUP = "ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING";
/** A running frame: from the group's first row to this one. */
const RUNNING = "ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW";

const TWO32 = 4294967296;

/** (a * b) mod 2^32 for a in [0, 2^32) and a constant b, in BIGINT arithmetic that cannot overflow: the high 16 bits of a first, then the low 16. */
const mulMod32 = (a: string, b: number): string => `(((((${a}) >> 16) * ${b} % 65536) * 65536 + ((${a}) & 65535) * ${b}) % ${TWO32})`;

/** The number from 0 up to (not including) 1 that RAND() gives for the row numbered `place` (1, 2, 3, ...) and the RAND() `slot` of the formula: the same arithmetic as
 *  randomUnit() in engine.ts, on unsigned 32-bit values. */
function randomUnitSql(place: string, slot: number): string {
  const slotPart = (Math.imul(slot + 1, 0x85ebca6b) ^ 0x1b873593) >>> 0;
  const t0 = `xor(${mulMod32(place, 0x9e3779b1)}, ${slotPart})`;
  const t1 = mulMod32(`xor(${t0}, ${t0} >> 16)`, 0x85ebca6b);
  const t2 = mulMod32(`xor(${t1}, ${t1} >> 13)`, 0xc2b2ae35);
  const t3 = `xor(${t2}, ${t2} >> 16)`;
  return `(CAST(${t3} AS DOUBLE) / ${TWO32}.0)`;
}

/** Math.round for a double, which rounds halves up (toward +Infinity), not away from zero. */
const jsRound = (v: string): string => `(CASE WHEN ${v} - floor(${v}) >= 0.5 THEN ceil(${v}) ELSE floor(${v}) END)`;

/** TEXTBEFORE / TEXTAFTER on SQL text: what comes before or after the `instance`th occurrence of the delimiter (counted from the end when negative), found by cutting the
 *  text at every occurrence, left to right and without overlap, as the engine looks for them. The delimiter is the text written in the formula (the database joins the pieces
 *  back with a separator that must be a constant). `nullWhen` is a condition that gives an empty cell on its own. */
function aroundSql(s: string, delimiter: string, instance: number, side: "before" | "after", nullWhen?: string): string {
  if (delimiter === "" || instance === 0 || Math.abs(instance) > 1e9) return NULL_STR;
  const d = quoteLiteral(delimiter);
  const pieces = `string_split(${s}, ${d})`;
  const k = `(len(${pieces}) - 1)`;
  const c = instance > 0 ? String(instance) : `(${k} + 1 + ${instance})`;
  const body = side === "before" ? `array_to_string(list_slice(${pieces}, 1, ${c}), ${d})` : `array_to_string(list_slice(${pieces}, ${c} + 1, ${k} + 1), ${d})`;
  return `(CASE ${nullWhen ? `WHEN ${nullWhen} THEN ${NULL_STR} ` : ""}WHEN ${c} < 1 OR ${c} > ${k} THEN ${NULL_STR} ELSE ${body} END)`;
}

class Translator {
  readonly asciiOnly = new Set<string>();
  /** True once the translation reads the row-order column. */
  needsOrder = false;
  /** True while translating something inside an aggregate's condition, where a nested aggregate would be a window inside a window. */
  private insideAggregate = false;
  /** The SQL values the OVER (...) being translated groups by, or null outside one. */
  private partition: string[] | null = null;
  /** The conditions the CALCULATE being translated puts on the rows its summaries work on, as SQL. */
  private calcFilters: string[] = [];
  private inCalculate = false;
  /** The columns (as SQL values) an ALLEXCEPT of the CALCULATE being translated keeps the filters on: its summaries are worked out over the rows that share the row's own value in each. */
  private calcPartition: string[] | null = null;

  /** In a measure (options.grouped): true while reading the column a summary summarises; a name read anywhere else is a measure or a parameter. */
  private summarizing = false;
  /** In a measure: true inside a CALCULATE whose ALL() went back to every row of the table. */
  private fromAll = false;
  /** In a measure: the measures being translated, to refuse one that reads itself. */
  private readonly expanding = new Set<string>();

  constructor(
    private readonly columns: Readonly<Record<string, SqlColumn>>,
    private readonly rowOrder?: string,
    private readonly grouped?: FormulaSqlOptions["grouped"],
  ) {
    if (grouped?.where) this.calcFilters = [grouped.where];
  }

  /** Reads the column a summary summarises (in a measure, the only place a column is read). */
  private summarized<R>(read: () => R): R {
    const was = this.summarizing;
    this.summarizing = true;
    try {
      return read();
    } finally {
      this.summarizing = was;
    }
  }

  /** The row-order column, which the caller adds as 1, 2, 3, ... in the table's own order. */
  private order(): string {
    if (!this.rowOrder) return refuse("a function of the rows around a row, which needs the table's own row order");
    this.needsOrder = true;
    return quoteIdent(this.rowOrder);
  }

  /** `OVER (...)` for the groups being translated, with an ordering and a frame when asked. `extra` adds keys to this window's groups only. */
  private win(order?: string, frame?: string, extra: string[] = []): string {
    const keys = [...(this.partition ?? []), ...(this.calcPartition ?? []), ...extra];
    // in a measure a summary is an aggregate of the group; anything that orders or splits the rows has no meaning there
    if (this.grouped) return keys.length > 0 || order ? refuse("a function of the rows around a row, or OVER, in a measure") : "";
    // A window that groups rows or orders them hands them on in its own order, so the table's order has to be put back.
    if (keys.length > 0 || order) this.order();
    return `OVER (${[keys.length > 0 ? `PARTITION BY ${keys.join(", ")}` : "", order ? `ORDER BY ${order}` : "", frame ?? ""].filter(Boolean).join(" ")})`;
  }

  /** What rows are grouped by for a column named in OVER: its value, with every empty cell (blank text, NULL) in one group, as the engine's key does. */
  private partitionKey(name: string): string {
    const cell = this.field(name);
    if (cell.k === "str") return `(CASE WHEN ${blankText(cell.sql)} THEN NULL ELSE ${cell.sql} END)`;
    if (cell.k === "num" || cell.k === "bcell") return cell.sql;
    return refuse(`OVER on ${name}`);
  }

  /** A whole number written in the formula for something the engine reads per row (a size, an offset, a count) but that SQL needs up front. NaN when what is
   *  written is not a number (the engine then gives an empty cell). `trunc` cuts toward zero, as whole() does; otherwise it rounds down, as the engine's NTILE does. */
  private literalWhole(node: ExprNode | undefined, fallback: number, what: string, trunc = false): number {
    if (node === undefined) return fallback;
    const t = this.translate(node);
    let n: number | null;
    if (t.k === "num" && t.lit !== undefined) n = t.lit;
    else if (t.k === "str" && t.lit !== undefined) n = toNumber(t.lit);
    else if (t.k === "bool" && t.lit !== undefined) n = t.lit ? 1 : 0;
    else return refuse(`${what} that is not written in the formula`);
    return n === null ? Number.NaN : trunc ? Math.trunc(n) : Math.floor(n);
  }

  /** The text of a value written in the formula (a delimiter), which the database needs as a constant. */
  private literalText(node: ExprNode, what: string): string {
    const t = this.translate(node);
    if (t.k === "str" && t.lit !== undefined) return t.lit;
    if (t.k === "num" && t.lit !== undefined) return String(t.lit);
    if (t.k === "bool" && t.lit !== undefined) return String(t.lit);
    return refuse(`${what} that is not written in the formula`);
  }

  /** The truth of a value written in the formula (a direction, a flag), read as the engine reads it. */
  private literalTruth(node: ExprNode, what: string): boolean {
    const t = this.translate(node);
    if (t.k === "bool" && t.lit !== undefined) return t.lit;
    if (t.k === "num" && t.lit !== undefined) return toBoolean(t.lit);
    if (t.k === "str" && t.lit !== undefined) return toBoolean(t.lit);
    return refuse(`${what} that is not written in the formula`);
  }

  translate(node: ExprNode): T {
    switch (node.t) {
      case "num":
        return { k: "num", sql: dbl(node.v), lit: node.v };
      case "str":
        return { k: "str", sql: quoteLiteral(node.v), lit: node.v, nullable: false, cols: [] };
      case "bool":
        return { k: "bool", sql: node.v ? "true" : "false", lit: node.v };
      case "field":
        return this.field(node.name);
      case "unary": {
        const a = this.translate(node.a);
        if (node.op === "not") return { k: "bool", sql: `(NOT ${truthy(a)})` };
        const lit = a.k === "num" && a.lit !== undefined ? -a.lit : undefined;
        return lit !== undefined ? { k: "num", sql: dbl(lit), lit } : { k: "num", sql: `(-${num(a)})` };
      }
      case "bin":
        return this.binary(node.op, this.translate(node.a), this.translate(node.b));
      case "if":
        return caseOf(
          node.branches.map((branch) => ({ cond: truthy(this.translate(branch.cond)), value: this.translate(branch.then) })),
          node.else ? this.translate(node.else) : null,
        );
      case "call":
        return this.call(node);
      case "lod":
        return refuse("a level of detail ({FIXED …}, {INCLUDE …}, {EXCLUDE …}), which depends on the chart it is drawn in");
      case "over": {
        if (this.partition !== null) return refuse("OVER inside OVER");
        if (this.calcPartition !== null) return refuse("OVER inside an ALLEXCEPT");
        if (!canBeOver(node.call.name)) return refuse(`OVER after ${node.call.name}`);
        this.partition = node.by.map((name) => this.partitionKey(name));
        try {
          return this.call(node.call);
        } finally {
          this.partition = null;
        }
      }
    }
  }

  private field(name: string): T {
    if (this.grouped && !this.summarizing) {
      // a measure has no row: a name outside a summary is another measure (worked out on the same rows) or a parameter
      const measure = this.grouped.measures?.get(name);
      if (!measure) return refuse(`[${name}] outside a summary, in a measure`);
      if (this.expanding.has(name)) return refuse(`the measure [${name}], which reads itself`);
      this.expanding.add(name);
      try {
        return this.translate(measure);
      } finally {
        this.expanding.delete(name);
      }
    }
    const column = this.columns[name];
    if (!column) return refuse(`there is no column [${name}] to read`);
    const id = quoteIdent(name);
    switch (column.kind) {
      case "number":
      case "integer": {
        const asDouble = `CAST(${id} AS DOUBLE)`;
        return {
          k: "num",
          sql: column.floating ? `(CASE WHEN isfinite(${asDouble}) THEN ${asDouble} END)` : asDouble,
          // A whole number small enough to be exact in JavaScript writes the same digits in both.
          text: column.kind === "integer" ? `COALESCE(CAST(${id} AS VARCHAR), '')` : undefined,
        };
      }
      case "boolean":
        return { k: "bcell", sql: id };
      case "text":
        return { k: "str", sql: id, nullable: true, cols: [name] };
    }
  }

  private binary(op: string, a: T, b: T): T {
    switch (op) {
      case "and":
        return { k: "bool", sql: `(${truthy(a)} AND ${truthy(b)})` };
      case "or":
        return { k: "bool", sql: `(${truthy(a)} OR ${truthy(b)})` };
      case "+": {
        // Text on either side joins; anything else adds. Which one depends on the values, so it is translated only when the compiler can tell.
        if (provablyText(a) || provablyText(b)) return joined(a, b);
        if ((a.k === "str" && a.lit === undefined) || (b.k === "str" && b.lit === undefined)) return refuse('"+" on text whose values decide whether it adds or joins');
        return arithmetic("+", a, b);
      }
      case "-":
      case "*":
      case "/":
      case "%":
        return arithmetic(op, a, b);
      case "==":
        return { k: "bool", sql: equalsSql(a, b) };
      case "!=":
        return { k: "bool", sql: `(NOT ${equalsSql(a, b)})` };
      case ">":
      case ">=":
      case "<":
      case "<=":
        return { k: "bool", sql: orderSql(a, b, op) };
      default:
        return refuse(`the operator ${op}`);
    }
  }

  private args(node: Extract<ExprNode, { t: "call" }>, min: number, max = min): ExprNode[] {
    if (node.args.length < min || node.args.length > max) refuse(`${node.name} with ${node.args.length} values`);
    return node.args;
  }

  /** A whole number given in the formula itself (digits to round to, characters to keep), which SQL needs to know up front. */
  private literalInteger(node: ExprNode, what: string, min: number, max: number): number {
    const t = this.translate(node);
    if (t.k !== "num" || t.lit === undefined || !Number.isInteger(t.lit) || t.lit < min || t.lit > max) return refuse(`${what} that is not a plain whole number written in the formula`);
    return t.lit;
  }

  private asciiText(value: T): string {
    if (value.k === "str" && value.lit !== undefined && /[\u0080-\uffff]/.test(value.lit)) refuse("non-ASCII text in a case-insensitive comparison");
    for (const column of colsOf(value)) this.asciiOnly.add(column);
    return text(value);
  }

  private call(node: Extract<ExprNode, { t: "call" }>): T {
    const name = canonicalFunctionName(node.name);
    const t = (i: number): T => this.translate(node.args[i]);
    const numeric = (i: number): string => num(t(i));
    const unary = (fn: (x: string) => string): Num => {
      this.args(node, 1);
      return { k: "num", sql: fn(numeric(0)) };
    };
    const binary = (fn: (x: string, y: string) => string): Num => {
      this.args(node, 2);
      return { k: "num", sql: fn(numeric(0), numeric(1)) };
    };

    if (AGGREGATES.has(name) && (name !== "MIN" && name !== "MAX" ? true : node.args.length === 1 && node.args[0].t === "field")) return this.aggregate(name, node);
    if (name in CONDITIONAL_AGGREGATES) return this.conditionalAggregate(name, node);
    if (name === "COUNTROWS") {
      this.args(node, 0);
      return this.windowed(this.summarySql("count", "*", []));
    }
    if (name === "CALCULATE") return this.calculate(node);
    if (name in ACROSS_ARITY) return this.acrossRows(name, node);

    switch (name) {
      // Math
      case "ABS":
        return unary((x) => `abs(${x})`);
      case "SIGN":
        return unary((x) => `CAST(sign(${x}) AS DOUBLE)`);
      case "FLOOR":
      case "INT":
        return unary((x) => `floor(${x})`);
      case "CEIL":
        return unary((x) => `ceil(${x})`);
      case "SQRT":
        return unary((x) => `(CASE WHEN ${x} < 0 THEN ${NULL_NUM} ELSE sqrt(${x}) END)`);
      case "PI":
        this.args(node, 0);
        return { k: "num", sql: dbl(Math.PI), lit: Math.PI };
      case "ADD":
        return binary((x, y) => `(${x} + ${y})`);
      case "SUBTRACT":
        return binary((x, y) => `(${x} - ${y})`);
      case "MULTIPLY":
        return binary((x, y) => finite(`(${x} * ${y})`));
      case "MOD":
        return binary((x, y) => `(CASE WHEN ${y} = 0 THEN ${NULL_NUM} ELSE ((${x} % ${y}) + ${y}) % ${y} END)`);
      case "QUOTIENT":
        return binary((x, y) => `(CASE WHEN ${y} = 0 THEN ${NULL_NUM} ELSE trunc(${x} / ${y}) END)`);
      case "POWER": {
        this.args(node, 2);
        const exponent = t(1);
        const x = numeric(0);
        // Squaring is a plain product, exact in both. Other powers come from the math libraries, which can differ in the last digit.
        if (exponent.k === "num" && exponent.lit === 2) return { k: "num", sql: finite(`(${x} * ${x})`) };
        return { k: "num", sql: finite(`pow(${x}, ${numeric(1)})`) };
      }
      case "EXP":
        // The largest argument that does not overflow is 709.78...; the database may raise an error beyond it, JavaScript gives Infinity, which is an empty cell.
        return unary((x) => `(CASE WHEN ${x} > 709.8 THEN ${NULL_NUM} ELSE ${finite(`exp(${x})`)} END)`);
      case "LN":
        return unary((x) => `(CASE WHEN ${x} > 0 THEN ln(${x}) END)`);
      case "LOG10":
        return unary((x) => `(CASE WHEN ${x} > 0 THEN log10(${x}) END)`);
      case "LOG2":
        return unary((x) => `(CASE WHEN ${x} > 0 THEN log2(${x}) END)`);
      case "LOG": {
        this.args(node, 1, 2);
        const [x, base] = [numeric(0), node.args[1] === undefined ? dbl(10) : numeric(1)];
        return { k: "num", sql: `(CASE WHEN ${x} > 0 AND ${base} > 0 AND ${base} <> 1 THEN ln(${x}) / ln(${base}) END)` };
      }
      case "SIN":
        return unary((x) => `sin(${x})`);
      case "COS":
        return unary((x) => `cos(${x})`);
      case "TAN":
        return unary((x) => finite(`tan(${x})`));
      case "MROUND":
        return binary((x, m) => `(CASE WHEN ${x} IS NULL OR ${m} IS NULL THEN ${NULL_NUM} WHEN ${m} = 0 THEN ${ZERO} ELSE ${finite(`(${jsRound(`(${x} / ${m})`)} * ${m})`)} END)`);
      case "DIVIDE": {
        this.args(node, 2, 3);
        const [x, y] = [numeric(0), numeric(1)];
        const fallback = node.args.length > 2 ? t(2) : null;
        if (fallback && fallback.k !== "num") return refuse("DIVIDE with a fallback that is not a number");
        return { k: "num", sql: `(CASE WHEN ${x} IS NULL OR ${y} IS NULL OR ${y} = 0 THEN ${fallback ? fallback.sql : NULL_NUM} ELSE ${finite(`${x} / ${y}`)} END)` };
      }
      case "CLAMP": {
        // greatest() and least() skip empty values; the formula gives an empty cell when any of the three is empty.
        this.args(node, 3);
        const [x, low, high] = [numeric(0), numeric(1), numeric(2)];
        return { k: "num", sql: `(CASE WHEN ${x} IS NULL OR ${low} IS NULL OR ${high} IS NULL THEN ${NULL_NUM} ELSE least(greatest(${x}, ${low}), ${high}) END)` };
      }
      case "MIN":
      case "MAX": {
        if (node.args.length === 0) return refuse(`${name} with nothing to compare`);
        return { k: "num", sql: `${name === "MIN" ? "least" : "greatest"}(${node.args.map((_, i) => numeric(i)).join(", ")})` };
      }
      case "ROUND":
      case "TRUNC":
      case "ROUNDUP":
      case "ROUNDDOWN":
        return this.rounding(name, node);

      // Logic
      case "ISNULL":
        this.args(node, 1);
        return { k: "bool", sql: blank(t(0)) };
      case "IFNULL":
      case "IFERROR": {
        this.args(node, 2);
        const first = t(0);
        return caseOf([{ cond: blank(first), value: t(1) }], first);
      }
      case "COALESCE": {
        const values = node.args.map((_, i) => t(i));
        return caseOf(
          values.map((value) => ({ cond: `NOT ${blank(value)}`, value })),
          null,
        );
      }
      case "IIF":
      case "IF": {
        this.args(node, 2, 3);
        return caseOf([{ cond: truthy(t(0)), value: t(1) }], node.args[2] ? t(2) : null);
      }
      case "IFS": {
        const whens: { cond: string; value: T }[] = [];
        for (let i = 0; i + 1 < node.args.length; i += 2) whens.push({ cond: truthy(t(i)), value: t(i + 1) });
        return caseOf(whens, null);
      }
      case "SWITCH": {
        if (node.args.length < 1) return refuse("SWITCH with nothing to switch on");
        const value = t(0);
        const whens: { cond: string; value: T }[] = [];
        let i = 1;
        for (; i + 1 < node.args.length; i += 2) whens.push({ cond: equalsSql(value, t(i)), value: t(i + 1) });
        return caseOf(whens, i < node.args.length ? t(i) : null);
      }
      case "AND":
        return { k: "bool", sql: node.args.length === 0 ? "true" : `(${node.args.map((_, i) => truthy(t(i))).join(" AND ")})` };
      case "OR":
        return { k: "bool", sql: node.args.length === 0 ? "false" : `(${node.args.map((_, i) => truthy(t(i))).join(" OR ")})` };
      case "XOR":
        return { k: "bool", sql: node.args.length === 0 ? "false" : `((${node.args.map((_, i) => `CAST(${truthy(t(i))} AS INTEGER)`).join(" + ")}) % 2 = 1)` };
      case "ISNUMBER": {
        this.args(node, 1);
        const v = t(0);
        return { k: "bool", sql: isBoolish(v) ? "false" : `(${num(v)} IS NOT NULL)` };
      }
      case "ISTEXT": {
        this.args(node, 1);
        const v = t(0);
        return { k: "bool", sql: v.k === "str" ? `(NOT ${blank(v)} AND ${num(v)} IS NULL)` : "false" };
      }
      case "IN": {
        if (node.args.length < 1) return refuse("IN with nothing to look for");
        const value = t(0);
        return { k: "bool", sql: node.args.length === 1 ? "false" : `(${node.args.slice(1).map((_, i) => equalsSql(value, t(i + 1))).join(" OR ")})` };
      }
      case "BETWEEN": {
        this.args(node, 3);
        const value = t(0);
        return { k: "bool", sql: `(${orderSql(value, t(1), ">=")} AND ${orderSql(value, t(2), "<=")})` };
      }
      case "BLANK":
        return { k: "nil" };

      // Text
      case "LEN":
        this.args(node, 1);
        return { k: "num", sql: `CAST(length(${text(t(0))}) AS DOUBLE)` };
      case "TRIM": {
        this.args(node, 1, 2);
        const v = t(0);
        const mode = node.args.length > 1 ? this.literalText(node.args[1], "a TRIM mode").trim().toLowerCase() : "all";
        if (mode !== "all" && mode !== "" && mode !== "ends") return refuse("a TRIM mode other than all or ends");
        return { k: "str", sql: mode === "ends" ? trimText(text(v)) : trimFormula(text(v)), nullable: false, cols: colsOf(v) };
      }
      case "CONCAT": {
        const values = node.args.map((_, i) => t(i));
        return { k: "str", sql: values.length === 0 ? "''" : `(${values.map(text).join(" || ")})`, nullable: false, cols: values.flatMap(colsOf) };
      }
      case "LEFT": {
        this.args(node, 2);
        const v = t(0);
        const n = this.literalInteger(node.args[1], "a length", 0, 100000);
        return { k: "str", sql: `left(${text(v)}, ${n})`, nullable: false, cols: colsOf(v) };
      }
      case "RIGHT": {
        this.args(node, 2);
        const v = t(0);
        const n = this.literalInteger(node.args[1], "a length", 0, 100000);
        return { k: "str", sql: n === 0 ? "''" : `right(${text(v)}, ${n})`, nullable: false, cols: colsOf(v) };
      }
      case "SUBSTRING": {
        this.args(node, 2, 3);
        const v = t(0);
        // 1-based, and a start before the first character begins at the first, as in the engine.
        const start = Math.max(1, this.literalInteger(node.args[1], "a start", -100000, 100000));
        const length = node.args[2] ? Math.max(0, this.literalInteger(node.args[2], "a length", -100000, 100000)) : null;
        return { k: "str", sql: length === null ? `substring(${text(v)}, ${start})` : `substring(${text(v)}, ${start}, ${length})`, nullable: false, cols: colsOf(v) };
      }
      case "REPLACE": {
        this.args(node, 3);
        const [v, search, replacement] = [t(0), t(1), t(2)];
        const needle = search.k === "str" && search.lit !== undefined ? search.lit : search.k === "num" && search.lit !== undefined ? String(search.lit) : null;
        if (needle === null || needle === "") return refuse("REPLACE of text that is not written in the formula, or is empty");
        return { k: "str", sql: `replace(${text(v)}, ${quoteLiteral(needle)}, ${text(replacement)})`, nullable: false, cols: [...colsOf(v), ...colsOf(replacement)] };
      }
      case "UPPER":
      case "LOWER": {
        this.args(node, 1);
        const v = t(0);
        return { k: "str", sql: `${name === "UPPER" ? "upper" : "lower"}(${this.asciiText(v)})`, nullable: false, cols: colsOf(v) };
      }
      case "CONTAINS":
      case "STARTSWITH":
      case "ENDSWITH": {
        this.args(node, 2);
        const [x, y] = [this.asciiText(t(0)), this.asciiText(t(1))];
        const fn = name === "CONTAINS" ? "contains" : name === "STARTSWITH" ? "starts_with" : "ends_with";
        return { k: "bool", sql: `${fn}(lower(${x}), lower(${y}))` };
      }
      case "PROPER": {
        // The first letter of each run of letters, digits and apostrophes in capitals, the rest in lower case: the text is cut into those runs and the stretches between them.
        this.args(node, 1);
        const v = t(0);
        const runs = quoteLiteral("[A-Za-z0-9']+|[^A-Za-z0-9']+");
        return { k: "str", sql: `array_to_string(list_transform(regexp_extract_all(lower(${this.asciiText(v)}), ${runs}), w -> concat(upper(w[1]), w[2:])), '')`, nullable: false, cols: colsOf(v) };
      }
      case "CLEAN": {
        this.args(node, 1);
        const v = t(0);
        return { k: "str", sql: `regexp_replace(${text(v)}, ${quoteLiteral(String.raw`[\x{0}-\x{1f}\x{7f}-\x{9f}\x{200b}-\x{200d}\x{feff}]`)}, '', 'g')`, nullable: false, cols: colsOf(v) };
      }
      case "REPT": {
        this.args(node, 2);
        const v = t(0);
        const n = numeric(1);
        // The count is cut toward zero; a negative one gives an empty cell; no more than 10,000 copies.
        return { k: "str", sql: `(CASE WHEN ${n} IS NULL OR trunc(${n}) < 0 THEN ${NULL_STR} ELSE repeat(${text(v)}, CAST(least(trunc(${n}), 10000) AS BIGINT)) END)`, nullable: true, cols: colsOf(v) };
      }
      case "PADLEFT":
      case "PADRIGHT": {
        this.args(node, 2, 3);
        const v = t(0);
        const length = this.literalWhole(node.args[1], 0, "a length", true);
        const fill = node.args[2] === undefined ? undefined : t(2);
        const cols = [...colsOf(v), ...(fill ? colsOf(fill) : [])];
        if (Number.isNaN(length)) return { k: "str", sql: NULL_STR, nullable: true, cols };
        const target = Math.min(length, 1_000_000);
        const s = text(v);
        // Padding with nothing pads with a space; text that is long enough is left whole (the database would cut it).
        const pad = fill === undefined ? quoteLiteral(" ") : `(CASE WHEN ${text(fill)} = '' THEN ' ' ELSE ${text(fill)} END)`;
        return { k: "str", sql: `(CASE WHEN length(${s}) >= ${target} THEN ${s} ELSE ${name === "PADLEFT" ? "lpad" : "rpad"}(${s}, ${target}, ${pad}) END)`, nullable: false, cols };
      }
      case "EXACT":
        this.args(node, 2);
        return { k: "bool", sql: `(${text(t(0))} = ${text(t(1))})` };
      case "TEXTJOIN": {
        if (node.args.length < 2) return refuse("TEXTJOIN with nothing to join");
        const delimiter = t(0);
        const flag = t(1);
        // Whether to leave out empty values is read per row by the engine (true, or the words true / yes / 1); SQL needs it up front.
        const ignoreEmpty = flag.k === "bool" && flag.lit !== undefined ? flag.lit : flag.k === "str" && flag.lit !== undefined ? /^(true|yes|1)$/i.test(flag.lit) : flag.k === "num" && flag.lit !== undefined ? /^(true|yes|1)$/i.test(String(flag.lit)) : refuse("TEXTJOIN with an empty-values flag that is not written in the formula");
        const values = node.args.slice(2).map((_, i) => t(i + 2));
        const pieces = values.map((v) => (ignoreEmpty ? `(CASE WHEN ${blank(v)} THEN ${NULL_STR} ELSE ${text(v)} END)` : text(v)));
        return { k: "str", sql: pieces.length === 0 ? "''" : `concat_ws(${text(delimiter)}, ${pieces.join(", ")})`, nullable: false, cols: [...colsOf(delimiter), ...values.flatMap(colsOf)] };
      }
      case "FIND":
      case "SEARCH": {
        this.args(node, 2, 3);
        const insensitive = name === "SEARCH";
        const [needleCell, hayCell] = [t(0), t(1)];
        const [needle, hay] = insensitive ? [this.asciiText(needleCell), this.asciiText(hayCell)] : [text(needleCell), text(hayCell)];
        const start = this.literalWhole(node.args[2], 1, "a start", true);
        // Characters to skip before looking (a start that is not a number is 1).
        const skip = Number.isNaN(start) ? 0 : Math.min(Math.max(0, start - 1), 1e9);
        const [n, h] = insensitive ? [`lower(${needle})`, `lower(${hay})`] : [needle, hay];
        const found = `strpos(${skip === 0 ? h : `substr(${h}, ${skip + 1})`}, ${n})`;
        const nothing = needleCell.k === "str" && needleCell.lit !== undefined && needleCell.lit !== "" ? "" : `WHEN ${n} = '' THEN CAST(least(${skip}, length(${h})) + 1 AS DOUBLE) `;
        return { k: "num", sql: `(CASE ${nothing}WHEN ${found} = 0 THEN ${NULL_NUM} ELSE CAST(${found} + ${skip} AS DOUBLE) END)` };
      }
      case "TEXTBEFORE":
      case "TEXTAFTER": {
        this.args(node, 2, 3);
        const v = t(0);
        const delimiter = this.literalText(node.args[1], "a delimiter");
        const instance = this.literalWhole(node.args[2], 1, "an occurrence", true);
        return { k: "str", sql: aroundSql(text(v), delimiter, Number.isNaN(instance) ? 1 : instance, name === "TEXTBEFORE" ? "before" : "after"), nullable: true, cols: colsOf(v) };
      }
      case "TEXTBETWEEN": {
        this.args(node, 3);
        const v = t(0);
        const [from, to] = [this.literalText(node.args[1], "a start"), this.literalText(node.args[2], "an end")];
        const after = aroundSql(text(v), from, 1, "after");
        return { k: "str", sql: aroundSql(`COALESCE(${after}, '')`, to, 1, "before", `${after} IS NULL`), nullable: true, cols: colsOf(v) };
      }
      case "SPLIT": {
        this.args(node, 2, 3);
        const [v, delimiter] = [t(0), t(1)];
        const asked = this.literalWhole(node.args[2], 1, "a position", true);
        const position = Number.isNaN(asked) ? 1 : asked;
        const [s, d] = [text(v), text(delimiter)];
        // Without a delimiter the whole text is the first piece and there is no other.
        const whole = position === 1 ? s : NULL_STR;
        const nth = position >= 1 && position <= 1e9 ? `list_extract(string_split(${s}, ${d}), ${position})` : NULL_STR;
        return { k: "str", sql: `(CASE WHEN ${d} = '' THEN ${whole} ELSE ${nth} END)`, nullable: true, cols: [...colsOf(v), ...colsOf(delimiter)] };
      }
      case "VALUE": {
        this.args(node, 1);
        const raw = trimText(text(t(0)));
        // A thousands comma, a space or a currency sign anywhere is left out, and a closing % divides by 100.
        const stripped = `regexp_replace(regexp_replace(${raw}, ${quoteLiteral(`[,${SPACE}$€£¥₹]`)}, '', 'g'), '%$', '')`;
        const parsed = `TRY_CAST(${stripped} AS DOUBLE)`;
        const shaped = quoteLiteral(String.raw`^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$`);
        // "1e999" is shaped like a number but does not fit in one: it is empty (the database may read it as infinity).
        return { k: "num", sql: finite(`(CASE WHEN ${raw} = '' THEN ${NULL_NUM} WHEN NOT regexp_matches(${stripped}, ${shaped}) THEN ${NULL_NUM} WHEN ends_with(${raw}, '%') THEN ${parsed} / 100 ELSE ${parsed} END)`) };
      }

      // Rows around a row
      case "FIRST":
      case "LAST": {
        if (this.insideAggregate) return refuse("a row function inside a summary's condition");
        if (this.inCalculate) return refuse("a row function inside CALCULATE");
        this.args(node, 1);
        if (node.args[0].t !== "field") return refuse(`${name} of something other than a column`);
        const cell = this.field(node.args[0].name);
        const order = this.order();
        // The first (or last) cell that has a value, as it is in the column.
        const present = cell.k === "str" ? `(CASE WHEN ${blankText(cell.sql)} THEN ${NULL_STR} ELSE ${cell.sql} END)` : cell.k === "num" || cell.k === "bcell" ? cell.sql : refuse(`${name} of this`);
        const sql = `${name === "FIRST" ? "first_value" : "last_value"}(${present} IGNORE NULLS) ${this.win(order, WHOLE_GROUP)}`;
        if (cell.k === "str") return { k: "str", sql, nullable: true, cols: cell.cols };
        return cell.k === "num" ? { k: "num", sql } : { k: "bcell", sql };
      }
      case "CORREL": {
        if (this.insideAggregate) return refuse("a summary inside a summary's condition");
        if (this.inCalculate) return refuse("CORREL inside CALCULATE");
        this.args(node, 2);
        if (node.args[0].t !== "field" || node.args[1].t !== "field") return refuse("CORREL of something other than two columns");
        const [x, y] = [this.correlationValue(this.field(node.args[0].name)), this.correlationValue(this.field(node.args[1].name))];
        // the condition in the argument, not FILTER: see summarySql
        const pairs = `count(CASE WHEN ${x} IS NOT NULL AND ${y} IS NOT NULL THEN 1 END) ${this.win()}`;
        // Pearson's r over the rows where both have a value; fewer than three, or a column that never changes, gives an empty cell.
        return { k: "num", sql: `(CASE WHEN ${pairs} < 3 THEN ${NULL_NUM} ELSE least(1, greatest(-1, corr(${x}, ${y}) ${this.win()})) END)` };
      }
      case "RAND": {
        this.args(node, 0);
        if (this.inCalculate) return refuse("RAND inside CALCULATE");
        return { k: "num", sql: randomUnitSql(this.order(), node.slot ?? 0) };
      }
      case "RANDBETWEEN": {
        this.args(node, 2);
        if (this.inCalculate) return refuse("RANDBETWEEN inside CALCULATE");
        const [low, high] = [numeric(0), numeric(1)];
        const [from, to] = [`ceil(least(${low}, ${high}))`, `floor(greatest(${low}, ${high}))`];
        const unit = randomUnitSql(this.order(), node.slot ?? 0);
        return { k: "num", sql: `(CASE WHEN ${low} IS NULL OR ${high} IS NULL OR ${to} < ${from} THEN ${NULL_NUM} ELSE ${from} + floor(${unit} * (${to} - ${from} + 1)) END)` };
      }
      case "MODE":
        return refuse("MODE (the smaller value wins a tie, which no database function does)");
      case "BIN":
        return refuse("BIN (its labels are written with JavaScript's number formatting)");
      case "TEXT":
        return refuse("TEXT (JavaScript and the database round exact ties of a number format differently)");
      case "REGEXMATCH":
      case "REGEXEXTRACT":
      case "REGEXREPLACE":
        return refuse(`${name} (the database reads a regular expression differently from JavaScript)`);
      case "ALL":
      case "ALLEXCEPT":
        return refuse(`${name} outside CALCULATE`);
      default:
        return refuse(`the function ${name}`);
    }
  }

  /** The number correlation reads from a cell: a number, numeric text or a true/false word as 1 / 0. */
  private correlationValue(cell: T): string {
    if (cell.k !== "str") return num(cell);
    const word = boolWord(cell.sql);
    return `COALESCE(${numberText(cell.sql)}, (CASE WHEN ${word} THEN ${ONE} WHEN NOT ${word} THEN ${ZERO} END))`;
  }

  /** The functions of the rows around a row: where it is, how it ranks, a running total, the cell before or after. They read the table's row order, and a group of rows if OVER names one. */
  private acrossRows(name: string, node: Extract<ExprNode, { t: "call" }>): T {
    if (this.insideAggregate) return refuse("a row function inside a summary's condition");
    if (this.inCalculate) return refuse("a row function inside CALCULATE");
    const [min, max] = ACROSS_ARITY[name];
    if (ENGINE_ONLY_ACROSS.has(name)) return refuse(`the function ${name}`);
    if (node.args.length < min || node.args.length > max) return refuse(`${name} with ${node.args.length} values`);
    const order = this.order();
    if (name === "ROWNUMBER") return { k: "num", sql: this.partition && this.partition.length > 0 ? `CAST(row_number() ${this.win(order)} AS DOUBLE)` : `CAST(${order} AS DOUBLE)` };
    if (node.args[0].t !== "field") return refuse(`${name} of something other than a column`);
    const cell = this.field(node.args[0].name);
    const x = num(cell);
    const win = (by?: string, frame?: string, extra?: string[]) => this.win(by, frame, extra);
    const nothing: Num = { k: "num", sql: NULL_NUM };

    switch (name) {
      case "RANK": {
        // Equal values share a rank and leave a gap (1, 2, 2, 4); empty cells have none and sort last so they take no place.
        const descending = node.args[1] === undefined ? true : this.literalTruth(node.args[1], "a direction");
        return { k: "num", sql: `(CASE WHEN ${x} IS NULL THEN ${NULL_NUM} ELSE CAST(rank() ${win(`${x} ${descending ? "DESC" : "ASC"} NULLS LAST`)} AS DOUBLE) END)` };
      }
      case "PERCENTRANK": {
        const n = `count(${x}) ${win()}`;
        return { k: "num", sql: `(CASE WHEN ${x} IS NULL THEN ${NULL_NUM} WHEN ${n} <= 1 THEN ${ZERO} ELSE CAST(rank() ${win(`${x} ASC NULLS LAST`)} - 1 AS DOUBLE) / CAST(${n} - 1 AS DOUBLE) END)` };
      }
      case "NTILE": {
        const tiles = this.literalWhole(node.args[1], 1, "a number of groups");
        if (!(tiles >= 1)) return nothing;
        if (tiles > 1e15) return refuse("NTILE with that many groups");
        // Only the cells that have a value are dealt out, in order of value and then of place: the empty ones are a group of their own.
        return { k: "num", sql: `(CASE WHEN ${x} IS NULL THEN ${NULL_NUM} ELSE CAST(ntile(${tiles}) ${win(`${x} ASC, ${order}`, undefined, [`(${x} IS NULL)`])} AS DOUBLE) END)` };
      }
      case "RUNNINGTOTAL":
        // An empty cell stays empty and does not change the total.
        return { k: "num", sql: `(CASE WHEN ${x} IS NULL THEN ${NULL_NUM} ELSE sum(${x}) ${win(order, RUNNING)} END)` };
      case "PERCENTOFTOTAL": {
        const total = `sum(${x}) ${win()}`;
        return { k: "num", sql: `(CASE WHEN ${x} IS NULL OR ${total} = 0 THEN ${NULL_NUM} ELSE ${x} / ${total} END)` };
      }
      case "MOVINGAVERAGE": {
        const size = this.literalWhole(node.args[1], 1, "a size");
        if (!(size >= 1)) return nothing;
        if (size > 1e12) return refuse("MOVINGAVERAGE over that many rows");
        // The engine subtracts two running totals; so does this, which keeps the arithmetic the same.
        const upTo = `COALESCE(sum(${x}) ${win(order, RUNNING)}, ${ZERO})`;
        const before = `COALESCE(sum(${x}) ${win(order, `ROWS BETWEEN UNBOUNDED PRECEDING AND ${size} PRECEDING`)}, ${ZERO})`;
        const n = `count(${x}) ${win(order, `ROWS BETWEEN ${size - 1} PRECEDING AND CURRENT ROW`)}`;
        return { k: "num", sql: `(CASE WHEN ${n} = 0 THEN ${NULL_NUM} ELSE (${upTo} - ${before}) / ${n} END)` };
      }
      case "PREVIOUS":
      case "NEXT": {
        const by = this.literalWhole(node.args[1], 1, "a distance");
        // The cell itself, whatever it holds, or an empty one beyond the first / last row.
        const far = !(by >= 0) || by > 1e15;
        const raw = cell.k === "num" || cell.k === "bcell" || cell.k === "str" ? cell.sql : refuse(`${name} of this`);
        const sql = far ? (cell.k === "str" ? NULL_STR : cell.k === "num" ? NULL_NUM : NULL_BOOL) : `${name === "PREVIOUS" ? "lag" : "lead"}(${raw}, ${by}) ${win(order)}`;
        if (cell.k === "str") return { k: "str", sql, nullable: true, cols: cell.cols };
        return cell.k === "num" ? { k: "num", sql } : { k: "bcell", sql };
      }
      default: {
        // ZSCORE: how many standard deviations (of the sample) above the mean; nothing for a column that never changes.
        const spread = `COALESCE(stddev_samp(${x}) ${win()}, 0)`;
        return { k: "num", sql: `(CASE WHEN ${x} IS NULL OR ${spread} = 0 THEN ${NULL_NUM} ELSE (${x} - avg(${x}) ${win()}) / stddev_samp(${x}) ${win()} END)` };
      }
    }
  }

  /** ROUND and its relatives on decimal digits, done in exact decimal arithmetic the way the engine does on the digits JavaScript prints. */
  private rounding(name: string, node: Extract<ExprNode, { t: "call" }>): Num {
    this.args(node, 1, 2);
    const x = num(this.translate(node.args[0]));
    const digits = node.args[1] ? this.literalInteger(node.args[1], "the digits to round to", 0, 12) : 0;
    if (name !== "ROUND") {
      // Away from or toward zero are shown for whole numbers only: the other digits go through JavaScript's decimal-text trick, which has no exact twin.
      if (digits !== 0) return refuse(`${name} to decimal places`);
      if (name === "ROUNDUP") return { k: "num", sql: `(CASE WHEN ${x} IS NULL THEN ${NULL_NUM} ELSE CAST(sign(${x}) AS DOUBLE) * ceil(abs(${x})) END)` };
      return { k: "num", sql: `(CASE WHEN ${x} IS NULL THEN ${NULL_NUM} ELSE CAST(sign(${x}) AS DOUBLE) * floor(abs(${x})) END)` };
    }
    if (digits === 0) return { k: "num", sql: `round(${x})` };
    // The digits of the number, rounded as a decimal (half away from zero) and turned back into a double: what the engine's shift-by-exponent does, and why
    // 1.005 gives 1.01. 30 decimal places hold every digit of a number under 1e8 down to a billionth of a trillionth; beyond 1e15 there is nothing to round.
    const scaled = (scale: number) => `CAST(round(CAST(CAST(${x} AS VARCHAR) AS DECIMAL(38,${scale})), ${digits}) AS DOUBLE)`;
    return { k: "num", sql: `(CASE WHEN ${x} IS NULL THEN ${NULL_NUM} WHEN abs(${x}) < 1e8 THEN ${scaled(30)} WHEN abs(${x}) < 1e15 THEN ${scaled(18)} ELSE ${x} END)` };
  }

  /** Whole-column functions, as window functions so the answer sits on every row. */
  private aggregate(name: string, node: Extract<ExprNode, { t: "call" }>): Num {
    if (this.insideAggregate) refuse("a summary inside a summary's condition");
    const column = node.args[0];
    if (node.args.length !== (name === "PERCENTILE" ? 2 : 1) || column?.t !== "field") return refuse(`${name} of something other than one column`);
    return this.summary(name, this.summarized(() => this.field(column.name)), node.args[1], "");
  }

  private conditionalAggregate(name: string, node: Extract<ExprNode, { t: "call" }>): Num {
    if (this.insideAggregate) refuse("a summary inside a summary's condition");
    const summary = CONDITIONAL_AGGREGATES[name];
    const wanted = summary === null ? 1 : 2;
    if (node.args.length !== wanted) return refuse(`${name} with ${node.args.length} values`);
    this.insideAggregate = true;
    let condition: string;
    try {
      condition = this.summarized(() => truthy(this.translate(node.args[wanted - 1])));
    } finally {
      this.insideAggregate = false;
    }
    if (summary === null) return this.windowed(this.summarySql("count", "*", [condition]));
    const column = node.args[0];
    if (column.t !== "field") return refuse(`${name} of something other than a column`);
    return this.summary(summary, this.summarized(() => this.field(column.name)), undefined, condition);
  }

  /** `fn(arg)` over the rows CALCULATE keeps and that meet the summary's own conditions, in the window being translated (none in a measure). `rest` follows the argument
   *  (a percentile's fraction). In a window the conditions go into the argument (`CASE WHEN ... THEN arg END`) instead of `FILTER (WHERE ...)`: DuckDB 1.5 works a windowed
   *  aggregate with FILTER out row by row (`count(*) FILTER (...) OVER ()` took 4 s on 200,000 rows and did not finish on 10,000,000), and every aggregate written here leaves
   *  NULL out, so the two give the same. */
  private summarySql(fn: string, arg: string, conditions: (string | undefined)[], rest = ""): string {
    const over = this.win();
    const parts = [...this.calcFilters, ...conditions].filter((part): part is string => !!part);
    if (parts.length === 0) return `${fn}(${arg}${rest}) ${over}`.trim();
    if (!over) return `${fn}(${arg}${rest}) FILTER (WHERE ${parts.join(" AND ")})`;
    const distinct = arg.startsWith("DISTINCT ");
    const value = arg === "*" ? "1" : distinct ? arg.slice("DISTINCT ".length) : arg;
    return `${fn}(${distinct ? "DISTINCT " : ""}CASE WHEN ${parts.join(" AND ")} THEN ${value} END${rest}) ${over}`;
  }

  /** CALCULATE(measure, filter, ...): the measure's summaries worked out on the rows that meet every filter. ALL() goes back to "every row of the table", which a Custom column's
   *  engine does not know apart from the rows it was given: the rows of the enclosing CALCULATE, or the whole table. ALLEXCEPT([a], [b]) does the same and then keeps only the rows that share
   *  the row's own value in each column named (the engine's context transition of a calculated column: `PARTITION BY` those columns); inside another CALCULATE the rows it would keep depend on
   *  the rows left by the outer one, which SQL cannot tell apart, so that is refused. Anything that looks at a row's place among its rows would have to look among the kept ones, which SQL cannot, so it is refused. */
  private calculate(node: Extract<ExprNode, { t: "call" }>): T {
    if (this.insideAggregate) return refuse("a summary inside a summary's condition");
    if (node.args.length < 1) return refuse("CALCULATE with no measure");
    if (this.partition !== null) return refuse("CALCULATE inside OVER");
    const saved = this.calcFilters;
    const savedPartition = this.calcPartition;
    const savedAll = this.fromAll;
    let filters = [...saved];
    let partition: string[] | null = savedPartition;
    let fromAll = savedAll;
    for (const filter of node.args.slice(1)) {
      const named = filter.t === "call" ? canonicalFunctionName(filter.name) : "";
      if (named === "ALL") {
        if (filter.t === "call" && filter.args.length > 0) return refuse("ALL with columns");
        if (this.grouped) {
          // every row of the table, before the chart's filters and whatever an enclosing CALCULATE kept (evaluateMeasure's allRows)
          if (!this.grouped.allRows) return refuse("ALL() without the table's every row");
          filters = [];
          fromAll = true;
          continue;
        }
        filters = [...saved];
        partition = savedPartition;
      } else if (named === "ALLEXCEPT") {
        if (this.grouped) return refuse("ALLEXCEPT in a measure");
        if (filter.t !== "call" || filter.args.some((arg) => arg.t !== "field")) return refuse("ALLEXCEPT of something other than columns");
        if (this.inCalculate) return refuse("ALLEXCEPT inside another CALCULATE");
        // Every row of the table that shares the row's own value in each column named (an ALLEXCEPT after another one replaces it, as in the engine).
        filters = [...saved];
        partition = filter.args.map((arg) => this.partitionKey((arg as Extract<ExprNode, { t: "field" }>).name));
      } else {
        this.insideAggregate = true;
        try {
          // a filter is a test of each row, so in a measure it reads the row's columns
          filters = [...filters, this.summarized(() => truthy(this.translate(filter)))];
        } finally {
          this.insideAggregate = false;
        }
      }
    }
    const wasInside = this.inCalculate;
    this.calcFilters = filters;
    this.calcPartition = partition;
    this.fromAll = fromAll;
    this.inCalculate = true;
    try {
      return this.translate(node.args[0]);
    } finally {
      this.calcFilters = saved;
      this.calcPartition = savedPartition;
      this.fromAll = savedAll;
      this.inCalculate = wasInside;
    }
  }

  private windowed(sql: string): Num {
    // in a measure, a summary after ALL() is worked out over every row of the table: a query of its own
    if (this.grouped && this.fromAll) return { k: "num", sql: `CAST((SELECT ${sql} FROM ${this.grouped.allRows}) AS DOUBLE)` };
    return { k: "num", sql: `CAST(${sql} AS DOUBLE)` };
  }

  private summary(name: string, cell: T, argument: ExprNode | undefined, condition: string): Num {
    this.win();
    const of = (fn: string, arg: string, extra?: string, rest = "") => this.summarySql(fn, arg, [condition, extra], rest);
    if (name === "COUNT") return this.windowed(of("count", "*", `NOT ${blank(cell)}`));
    if (name === "COUNTBLANK") return this.windowed(of("count", "*", blank(cell)));
    if (name === "DISTINCTCOUNT") {
      const key = cell.k === "num" || cell.k === "str" || cell.k === "bcell" ? cell.sql : refuse("DISTINCTCOUNT of this");
      return this.windowed(of("count", `DISTINCT ${key}`, `NOT ${blank(cell)}`));
    }
    // Everything else summarises the numbers in the column: a text column mixes numbers, Yes/No words and other text, which only the engine sorts out.
    if (cell.k !== "num" && cell.k !== "bcell") return refuse(`${name} of a text column`);
    const x = num(cell);
    const n = of("count", x);
    switch (name) {
      case "SUM":
        return this.windowed(of("sum", x));
      case "AVG":
        return this.windowed(of("avg", x));
      case "MIN":
        return this.windowed(of("min", x));
      case "MAX":
        return this.windowed(of("max", x));
      case "MEDIAN":
        return this.windowed(of("median", x));
      case "PRODUCT":
        // The order the rows are multiplied in can change the last digit, and decides the result once it overflows.
        return this.windowed(of("product", x));
      case "PERCENTILE": {
        const k = argument ? this.translate(argument) : null;
        if (!k || k.k !== "num" || k.lit === undefined) return refuse("PERCENTILE of a fraction that is not written in the formula");
        return this.windowed(of("quantile_cont", x, undefined, `, ${Math.min(1, Math.max(0, k.lit))}`));
      }
      case "STDEV":
      case "STDEVP":
      case "VAR":
      case "VARP": {
        const fn = { STDEV: "stddev_samp", STDEVP: "stddev_pop", VAR: "var_samp", VARP: "var_pop" }[name];
        return this.windowed(`(CASE WHEN ${n} = 0 THEN NULL ELSE COALESCE(${of(fn, x)}, 0) END)`);
      }
      default:
        return refuse(`the summary ${name}`);
    }
  }
}

function arithmetic(op: string, a: T, b: T): Num {
  const [x, y] = [num(a), num(b)];
  switch (op) {
    case "+":
      return { k: "num", sql: `(${x} + ${y})` };
    case "-":
      return { k: "num", sql: `(${x} - ${y})` };
    case "*":
      return { k: "num", sql: finite(`(${x} * ${y})`) };
    case "/":
      // Dividing by 0 gives an empty cell, not 0.
      return { k: "num", sql: `(CASE WHEN ${y} = 0 THEN ${NULL_NUM} ELSE ${finite(`${x} / ${y}`)} END)` };
    default:
      return { k: "num", sql: `(CASE WHEN ${y} = 0 THEN ${NULL_NUM} ELSE ${x} % ${y} END)` };
  }
}

const classOf = (t: T): "num" | "bool" | "str" | "nil" => (t.k === "bcell" || t.k === "bool" ? "bool" : t.k);

/** IF and its relatives: every branch must be the same kind of value, because a SQL column has one type. */
function caseOf(whens: { cond: string; value: T }[], otherwise: T | null): T {
  const values = [...whens.map((w) => w.value), ...(otherwise ? [otherwise] : [])];
  const classes = new Set(values.filter((v) => v.k !== "nil").map(classOf));
  if (classes.size > 1) refuse("branches that give different kinds of value (a number in one, text in another)");
  const only = [...classes][0];
  if (!only) return { k: "nil" };
  const mayBeEmpty = !otherwise || values.some((v) => v.k === "nil" || v.k === "bcell" || (v.k === "str" && v.nullable));
  const nothing = only === "num" ? NULL_NUM : only === "str" ? NULL_STR : NULL_BOOL;
  const sqlOf = (v: T): string => (v.k === "nil" ? nothing : v.k === "bool" || v.k === "bcell" || v.k === "num" || v.k === "str" ? v.sql : nothing);
  const sql = `(CASE ${whens.map((w) => `WHEN ${w.cond} THEN ${sqlOf(w.value)}`).join(" ")}${otherwise ? ` ELSE ${sqlOf(otherwise)}` : ""} END)`;
  if (only === "num") return { k: "num", sql };
  if (only === "str") return { k: "str", sql, nullable: mayBeEmpty, cols: values.flatMap(colsOf) };
  return values.every((v) => v.k === "bool") && !!otherwise ? { k: "bool", sql } : { k: "bcell", sql };
}

/** The SQL for a formula over these columns, or the reason it is not translated (and so has to run the JavaScript way). */
export function formulaToSql(expression: string, columns: Readonly<Record<string, SqlColumn>>, options: FormulaSqlOptions = {}): FormulaSqlOutcome {
  let ast: ExprNode;
  try {
    ast = parseExpression(expression);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const translator = new Translator(columns, options.rowOrder, options.grouped);
  try {
    const result = translator.translate(ast);
    if (result.k === "nil") return { ok: false, reason: "the formula never gives a value" };
    const type = result.k === "num" ? "number" : result.k === "str" ? "text" : "boolean";
    const sql = result.k === "num" ? finite(result.sql) : result.sql;
    // Comparisons repeat their operands, so a deeply nested formula can grow very large; past this it is simpler and no slower to run it the JavaScript way.
    if (sql.length > MAX_SQL_LENGTH) return { ok: false, reason: "the formula is too long to write as SQL" };
    return { ok: true, sql, type, asciiOnly: [...translator.asciiOnly], needsOrder: translator.needsOrder };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message };
    throw error;
  }
}
