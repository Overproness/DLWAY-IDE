// Steps that read one text column and give each cell its answer from that cell alone (a stem, a match, a language, a score, a code), as SQL. They give the same table as the step in memory
// (lib/ml/preprocessing/transforms/text, analysis/textTools.ts, cleaning); live proof in __tests__/live/byValueFold.live.test.ts.
//
// The answer is not written in SQL: the step's OWN code is run on a small table of the column's distinct values (a count of the rows that have each comes with them), and the answers go
// into the query as a table of values joined to the rows by the text. So the cells are worked out by the very code the step runs, and the rows never leave the engine; what is worked out
// again in SQL is only the note the step writes about the run (a count over the rows), from the answers and the counts. The fold stays in memory (as every folder does) for a column that is
// not text, a column the table does not have, more than MAX_DISTINCT distinct values, a name the query uses (_rn, __v, __o…), and anything the step itself would refuse or fail on.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { getTransform } from "../../ml/preprocessing/registry";
import type { CellValue, DataFrame, TransformResult } from "../../ml/preprocessing/types";
import type { EngineHandle } from "../engine/types";
import { describe, firstName, names as namesOf, numbered, text, type Described, type Folder, type Params } from "./foldWrangle";
import { correctText, dictionaryOf, listOfColumn } from "../../ml/preprocessing/transforms/cleaning/dictionaryReplace";
import { tagWords } from "../../text/tagging";

/** More distinct values than this and the step stays in memory (the answers are written into the query). */
export const MAX_DISTINCT = 20_000;

export interface Distinct {
  /** The distinct texts of the column, the first to appear first. Empty cells (null) are not among them. */
  values: string[];
  /** How many rows hold each. */
  counts: number[];
}

/** The distinct non-empty cells of a text column in the order they first appear, with how many rows have each. Null when there are more than MAX_DISTINCT. */
export async function distinctTexts(engine: EngineHandle, fromSql: string, column: string): Promise<Distinct | null> {
  const q = quoteIdent(column);
  const found = await engine.query(`SELECT ${q}, count(*) FROM (${numbered(fromSql)}) WHERE ${q} IS NOT NULL GROUP BY ${q} ORDER BY min(_rn) LIMIT ${MAX_DISTINCT + 1}`);
  if (found.rows.length > MAX_DISTINCT) return null;
  return { values: found.rows.map((r) => String(r[0])), counts: found.rows.map((r) => Number(r[1])) };
}

/** The table the step is run on: one text column of the distinct values. */
export const frameOf = (column: string, values: string[]): DataFrame => ({ rowCount: values.length, columns: [{ name: column, type: "string", values }] });

export type OutType = "VARCHAR" | "DOUBLE" | "BIGINT";
export interface Output {
  type: OutType;
  /** One answer for each distinct text. */
  values: CellValue[];
}
export interface Join {
  /** The text column the rows are joined on. */
  key: string;
  keys: string[];
  outputs: Output[];
}

/** An answer as an SQL literal of its type. Null when SQL cannot say it exactly (a NaN, an infinity, a whole number too big, text where a number is wanted). */
function cellLiteral(value: CellValue | undefined, type: OutType): string | null {
  if (value === null || value === undefined) return `CAST(NULL AS ${type})`;
  if (type === "VARCHAR") return typeof value === "string" ? quoteLiteral(value) : null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  // a number is written as text and cast, which reads it exactly as JavaScript wrote it (a decimal literal would be rounded another way)
  if (type === "DOUBLE") return `CAST('${String(value)}' AS DOUBLE)`;
  return Number.isInteger(value) && Math.abs(value) <= 9e15 ? `CAST(${value} AS BIGINT)` : null;
}

/** The table's rows in their own order, each with the answers of its text (nothing for an empty cell). `select` names what to keep: `t."name"` for a column of the table, `ref(join, output)` for an answer. */
export function mappedSelect(fromSql: string, joins: Join[], select: (ref: (join: number, output: number) => string, hit: (join: number) => string) => string[]): string | null {
  const tables: string[] = [];
  for (const [j, join] of joins.entries()) {
    const rows: string[] = [];
    for (let i = 0; i < join.keys.length; i++) {
      const cells = [quoteLiteral(join.keys[i])];
      for (const output of join.outputs) {
        const literal = cellLiteral(output.values[i], output.type);
        if (literal === null) return null;
        cells.push(literal);
      }
      rows.push(`(${cells.join(", ")})`);
    }
    // a table of no values still needs a row for the join to be written; its key matches nothing
    if (rows.length === 0) rows.push(`(CAST(NULL AS VARCHAR), ${join.outputs.map((o) => `CAST(NULL AS ${o.type})`).join(", ")})`);
    const names = ["__v", ...join.outputs.map((_, i) => `__o${i}`)];
    tables.push(`LEFT JOIN (VALUES ${rows.join(", ")}) AS m${j}(${names.join(", ")}) ON t.${quoteIdent(join.key)} = m${j}.__v`);
  }
  const list = select((j, o) => `m${j}.__o${o}`, (j) => `m${j}.__v`);
  return `SELECT ${list.join(", ")} FROM (${numbered(fromSql)}) AS t ${tables.join(" ")} ORDER BY t._rn`;
}

/** The column of the table, as the select of mappedSelect writes it. */
export const own = (name: string): string => `t.${quoteIdent(name)}`;
const asName = (expression: string, name: string): string => `${expression} AS ${quoteIdent(name)}`;

/** A table whose names the fold's query cannot share. */
export const usesNames = (d: Described): boolean => d.names.some((n) => n === "_rn" || n.startsWith("__"));

/** The step's own class, run on the distinct values; null when it is not there, would refuse its settings, or fails. */
function runOn(transformId: string, p: Params, column: string, run: Distinct, given: Record<string, unknown> | undefined, adjust?: (state: Record<string, unknown>) => Record<string, unknown>): { result: TransformResult; state: Record<string, unknown> } | null {
  const t = getTransform(transformId);
  if (!t) return null;
  try {
    if (t.validateParams?.(p as never)) return null;
    const frame = frameOf(column, run.values);
    let state = given !== undefined ? given : (t.fit(frame, p as never) as Record<string, unknown>);
    if (given === undefined && adjust) state = adjust(state);
    const result = t.transform(frame, p as never, state as never);
    if (result.df.rowCount !== run.values.length) return null;
    return { result, state };
  } catch {
    return null;
  }
}

const answers = (result: TransformResult, name: string): CellValue[] | null => result.df.columns.find((c) => c.name === name)?.values ?? null;

/** What the step in memory does with the columns it adds: those of the same name go, and the new ones come last (`put` of textTools.ts). */
const putColumns = (existing: string[], added: string[]): string[] => [...existing.filter((n) => !added.includes(n)), ...added];

/** The source column of a step that names it as plain text, in a table that has it as text; null otherwise. */
async function textSource(step: { params: unknown }, engine: EngineHandle, fromSql: string, key = "column"): Promise<{ d: Described; column: string } | null> {
  const column = (step.params as Params)[key];
  if (typeof column !== "string" || column === "") return null;
  const d = await describe(engine, fromSql);
  if (usesNames(d) || d.types[column] !== "VARCHAR") return null;
  return { d, column };
}

const total = (counts: number[], keep: (i: number) => boolean): number => counts.reduce((s, c, i) => (keep(i) ? s + c : s), 0);

// ---- Stemming ---------------------------------------------------------------------------------------------------------------------------------

const foldStem: Folder = async (step, fromSql, engine, given) => {
  const source = await textSource(step, engine, fromSql);
  if (!source) return null;
  const { d, column } = source;
  const run = await distinctTexts(engine, fromSql, column);
  if (!run) return null;
  const done = runOn("stem", step.params as Params, column, run, given);
  const stemmed = done && answers(done.result, column);
  if (!done || !stemmed) return null;
  const sql = mappedSelect(fromSql, [{ key: column, keys: run.values, outputs: [{ type: "VARCHAR", values: stemmed }] }], (ref) => d.names.map((n) => (n === column ? asName(ref(0, 0), n) : own(n))));
  return sql === null ? null : { sql, notes: done.result.diagnostics, state: done.state };
};

// ---- Regex Parsing and Extraction -------------------------------------------------------------------------------------------------------------------

const foldRegexExtract: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const source = await textSource(step, engine, fromSql);
  if (!source) return null;
  const { d, column } = source;
  const run = await distinctTexts(engine, fromSql, column);
  if (!run) return null;
  const done = runOn("regex-extract", p, column, run, given);
  if (!done) return null;
  const state = done.state as { pattern: string; flags: string; newColumnName: string; removeOriginal: boolean };
  const extracted = answers(done.result, state.newColumnName);
  if (!extracted || typeof state.pattern !== "string") return null;
  const without = state.removeOriginal ? d.names.filter((n) => n !== column) : d.names;
  const replacing = without.includes(state.newColumnName);
  // the note counts the cells that matched, which an optional group that took no part in the match does not show in the answer: the pattern is tried again on the distinct texts
  let re: RegExp;
  try {
    re = new RegExp(state.pattern, state.flags);
  } catch {
    return null;
  }
  const present = total(run.counts, (i) => run.values[i] !== "");
  const matched = total(run.counts, (i) => run.values[i] !== "" && re.exec(run.values[i]) !== null);
  const notes = [`Found a match in ${matched} of ${present} filled cell${present === 1 ? "" : "s"}${replacing ? `; replaced the column "${state.newColumnName}"` : ""}`];
  const sql = mappedSelect(fromSql, [{ key: column, keys: run.values, outputs: [{ type: "VARCHAR", values: extracted }] }], (ref) => {
    const kept = without.map((n) => (replacing && n === state.newColumnName ? asName(ref(0, 0), n) : own(n)));
    return replacing ? kept : [...kept, asName(ref(0, 0), state.newColumnName)];
  });
  return sql === null ? null : { sql, notes, state: done.state };
};

// ---- Text Tokenization ------------------------------------------------------------------------------------------------------------------------------

const foldTokenize: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const source = await textSource(step, engine, fromSql);
  if (!source) return null;
  const { d, column } = source;
  const run = await distinctTexts(engine, fromSql, column);
  if (!run) return null;
  // what the step learns is a vocabulary of the words the rows hold, most common first (a tie to the word that came first): counted here from the distinct texts and how many rows have each
  const vocabulary = (state: Record<string, unknown>): Record<string, unknown> => {
    if (state.scheme !== "whitespace") return state;
    const frequency = new Map<string, number>();
    run.values.forEach((v, i) => {
      for (const word of v.toLowerCase().split(/\s+/)) if (word) frequency.set(word, (frequency.get(word) ?? 0) + run.counts[i]);
    });
    const size = typeof p.vocabSize === "number" ? p.vocabSize : 8192;
    const sorted = [...frequency.entries()].sort((a, b) => b[1] - a[1]).slice(0, size - 1);
    const vocabMap: Record<string, number> = {};
    sorted.forEach(([word], i) => (vocabMap[word] = i + 1));
    return { ...state, vocabMap };
  };
  const done = runOn("tokenize", p, column, run, given, vocabulary);
  if (!done) return null;
  const state = done.state as { newColumnName: string; removeOriginal: boolean };
  const name = state.newColumnName;
  const tokens = answers(done.result, name);
  const without = state.removeOriginal ? d.names.filter((n) => n !== column) : d.names;
  // a column of the same name would be two columns of one name
  if (!tokens || name === "" || without.includes(name)) return null;
  const rows = total(run.counts, () => true);
  const notes = [`Tokenized ${rows} rows with scheme "${(done.state as { scheme: string }).scheme}"`];
  const sql = mappedSelect(fromSql, [{ key: column, keys: run.values, outputs: [{ type: "VARCHAR", values: tokens }] }], (ref) => [...without.map(own), asName(ref(0, 0), name)]);
  return sql === null ? null : { sql, notes, state: done.state };
};

// ---- Text Tokens, Detect Language, Score Sentiment --------------------------------------------------------------------------------------------------

const foldTextTokens: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const source = await textSource(step, engine, fromSql);
  if (!source) return null;
  const { d, column } = source;
  const run = await distinctTexts(engine, fromSql, column);
  if (!run) return null;
  const done = runOn("text-tokens", p, column, run, given);
  if (!done) return null;
  const name = text(p.outputName, "tokens") || "tokens";
  const added = [name, `${name}_count`, `${name}_sentences`];
  const [tokens, counts, sentences] = added.map((n) => answers(done.result, n));
  if (!tokens || !counts || !sentences) return null;
  const words = counts.reduce<number>((s, c, i) => s + (typeof c === "number" ? c * run.counts[i] : 0), 0);
  const notes = [`${total(run.counts, () => true)} texts, ${words} words kept`];
  const order = putColumns(d.names, added);
  const sql = mappedSelect(
    fromSql,
    [{ key: column, keys: run.values, outputs: [{ type: "VARCHAR", values: tokens }, { type: "BIGINT", values: counts }, { type: "BIGINT", values: sentences }] }],
    (ref) => order.map((n) => (n === added[0] ? asName(ref(0, 0), n) : n === added[1] ? asName(ref(0, 1), n) : n === added[2] ? asName(ref(0, 2), n) : own(n))),
  );
  return sql === null ? null : { sql, notes, state: done.state };
};

const foldDetectLanguage: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const source = await textSource(step, engine, fromSql);
  if (!source) return null;
  const { d, column } = source;
  const run = await distinctTexts(engine, fromSql, column);
  if (!run) return null;
  const done = runOn("detect-language", p, column, run, given);
  if (!done) return null;
  const name = text(p.outputName, "language") || "language";
  const added = [name, `${name}_confidence`];
  const [language, confidence] = added.map((n) => answers(done.result, n));
  if (!language || !confidence) return null;
  const unknown = total(run.counts, (i) => language[i] === "unknown");
  const found = new Set(language.filter((l) => l !== null && l !== "unknown")).size;
  const notes = [`${found} languages found${unknown ? `, ${unknown} texts too short or too mixed to tell` : ""}`];
  const order = putColumns(d.names, added);
  const sql = mappedSelect(
    fromSql,
    [{ key: column, keys: run.values, outputs: [{ type: "VARCHAR", values: language }, { type: "DOUBLE", values: confidence }] }],
    (ref) => order.map((n) => (n === added[0] ? asName(ref(0, 0), n) : n === added[1] ? asName(ref(0, 1), n) : own(n))),
  );
  return sql === null ? null : { sql, notes, state: done.state };
};

const foldScoreSentiment: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const source = await textSource(step, engine, fromSql);
  if (!source) return null;
  const { d, column } = source;
  const run = await distinctTexts(engine, fromSql, column);
  if (!run) return null;
  const done = runOn("score-sentiment", p, column, run, given);
  if (!done) return null;
  const name = text(p.outputName, "sentiment") || "sentiment";
  const added = [name, `${name}_label`];
  const [score, label] = added.map((n) => answers(done.result, n));
  if (!score || !label) return null;
  const count = (l: string) => total(run.counts, (i) => label[i] === l);
  const notes = [`${count("positive")} positive, ${count("neutral")} neutral, ${count("negative")} negative`];
  const order = putColumns(d.names, added);
  const sql = mappedSelect(
    fromSql,
    [{ key: column, keys: run.values, outputs: [{ type: "DOUBLE", values: score }, { type: "VARCHAR", values: label }] }],
    (ref) => order.map((n) => (n === added[0] ? asName(ref(0, 0), n) : n === added[1] ? asName(ref(0, 1), n) : own(n))),
  );
  return sql === null ? null : { sql, notes, state: done.state };
};

// ---- Extract Keywords, Tag Text ---------------------------------------------------------------------------------------------------------------------

/** The best phrases of each text, as a column of its own (RAKE, "added as a column"); the other methods and the list for the whole set count over every row and stay in memory. */
const foldExtractKeywords: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  if (text(p.method, "rake") !== "rake" || text(p.output, "rows") !== "rows") return null;
  const source = await textSource(step, engine, fromSql);
  if (!source) return null;
  const { d, column } = source;
  const run = await distinctTexts(engine, fromSql, column);
  if (!run) return null;
  const done = runOn("extract-keywords", p, column, run, given);
  if (!done) return null;
  const name = text(p.outputName, "keywords") || "keywords";
  const keywords = answers(done.result, name);
  if (!keywords) return null;
  const notes = [`${total(run.counts, (i) => !!keywords[i])} texts with keywords`];
  const order = putColumns(d.names, [name]);
  const sql = mappedSelect(fromSql, [{ key: column, keys: run.values, outputs: [{ type: "VARCHAR", values: keywords }] }], (ref) => order.map((n) => (n === name ? asName(ref(0, 0), n) : own(n))));
  return sql === null ? null : { sql, notes, state: done.state };
};

/** The things found in each text, as a column of tagged text and (but for the parts of speech) a count; the layout with a row for each thing found numbers the rows of the table and stays in memory. */
const foldTagText: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  if (text(p.layout, "columns") === "rows") return null;
  const source = await textSource(step, engine, fromSql);
  if (!source) return null;
  const { d, column } = source;
  const run = await distinctTexts(engine, fromSql, column);
  if (!run) return null;
  const done = runOn("tag-text", p, column, run, given);
  if (!done) return null;
  const op = text(p.operation, "entities");
  const name = text(p.outputName) || (op === "pos" ? "tagged" : op === "dictionary" ? "labels" : "entities");
  const tagged = answers(done.result, name);
  const counted = op === "pos" ? null : answers(done.result, `${name}_count`);
  if (!tagged || (op !== "pos" && !counted)) return null;
  // what the step reports is the number of things found over the rows: a word of the text for the parts of speech (the step's own tagger counts them), the count column otherwise
  const found = run.values.reduce((s, v, i) => s + (op === "pos" ? tagWords(v).length : typeof counted![i] === "number" ? (counted![i] as number) : 0) * run.counts[i], 0);
  const notes = [`${found.toLocaleString()} ${op === "pos" ? "words tagged" : "things found"}`];
  const added = op === "pos" ? [name] : [name, `${name}_count`];
  const order = putColumns(d.names, added);
  const outputs: Output[] = op === "pos" ? [{ type: "VARCHAR", values: tagged }] : [{ type: "VARCHAR", values: tagged }, { type: "BIGINT", values: counted! }];
  const sql = mappedSelect(fromSql, [{ key: column, keys: run.values, outputs }], (ref) => order.map((n) => (n === added[0] ? asName(ref(0, 0), n) : n === added[1] ? asName(ref(0, 1), n) : own(n))));
  return sql === null ? null : { sql, notes, state: done.state };
};

// ---- String Phonetic Fingerprinting -----------------------------------------------------------------------------------------------------------------

/** The types the page reads as numbers, true / false or dates and times, never as text. */
const NOT_TEXT = /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|REAL|DOUBLE|DECIMAL\(\d+,\s*\d+\)|BOOLEAN|DATE|TIMESTAMP|TIMESTAMP_[A-Z]+|TIMESTAMP WITH TIME ZONE)$/;

/** The code of each text column, as a new column beside the others ("add-column" mode); the mode that merges the spellings of a code into the most common one reads every row of the column and stays in memory. */
const foldPhonetic: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  if (p.mode !== "add-column") return null;
  const d = await describe(engine, fromSql);
  if (usesNames(d)) return null;
  // the step reads every column the page holds as text, so a type the page would read as text without this fold knowing it (a UUID, a time, a list) keeps it in memory
  if (!d.names.every((n) => d.types[n] === "VARCHAR" || NOT_TEXT.test(d.types[n] ?? ""))) return null;
  const wanted = Array.isArray(p.columns) && p.columns.length > 0 ? p.columns : null;
  if (wanted && !wanted.every((c) => typeof c === "string")) return null;
  // the step reads a column it is given as text when the table says it is text (a text column the table has, in the table's order)
  const targets = d.names.filter((n) => d.types[n] === "VARCHAR" && (!wanted || wanted.includes(n)));
  const added = targets.map((n) => `${n}_soundex`);
  if (new Set([...d.names, ...added]).size !== d.names.length + added.length) return null;
  const joins: Join[] = [];
  const runs: Distinct[] = [];
  for (const column of targets) {
    const run = await distinctTexts(engine, fromSql, column);
    if (!run) return null;
    const done = runOn("phonetic-fingerprint", { ...p, columns: [column] }, column, run, given);
    const codes = done && answers(done.result, `${column}_soundex`);
    if (!codes) return null;
    runs.push(run);
    joins.push({ key: column, keys: run.values, outputs: [{ type: "VARCHAR", values: codes }] });
  }
  const sql = mappedSelect(fromSql, joins, (ref) => [...d.names.map(own), ...targets.map((n, i) => asName(ref(i, 0), `${n}_soundex`))]);
  if (sql === null) return null;
  const t = getTransform("phonetic-fingerprint");
  let state: Record<string, unknown>;
  try {
    state = given !== undefined ? given : (t!.fit(frameOf("x", []), p as never) as Record<string, unknown>);
  } catch {
    return null;
  }
  return { sql, notes: [`Added ${targets.length} Soundex column${targets.length !== 1 ? "s" : ""}`], state };
};

// ---- Spell-check against a list ----------------------------------------------------------------------------------------------------------------------

/** What JavaScript's trim() takes off the ends of a text. */
const JS_SPACE = String.raw`[ \t\n\v\f\r\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]`;
const MAX_LIST_VALUES = 50_000;

const foldDictionaryReplace: Folder = async (step, fromSql, engine, given) => {
  const p = step.params as Params;
  const t = getTransform("dictionary-replace");
  if (!t || t.validateParams?.(p as never)) return null;
  const d = await describe(engine, fromSql);
  if (usesNames(d)) return null;
  const level = text(p.level, "value") === "word" ? "word" : "value";
  const maxDistance = Math.max(1, Math.min(3, Math.floor(Number(p.maxDistance) || 1)));
  const minWord = Math.max(1, Math.floor(Number(p.minWordLength) || 4));
  const report = text(p.reportColumn).trim();
  if (report !== "" && d.names.includes(report)) return null;
  // the list the step checks against: typed, or the trimmed values of a column of the table with the rows that have each (the first to appear first)
  let lines: string[];
  let counts: number[] | undefined;
  if (text(p.source, "list") === "column") {
    const listColumn = firstName(p.dictionaryColumn);
    if (d.types[listColumn] !== "VARCHAR") return null;
    const q = quoteIdent(listColumn);
    const trimmed = `regexp_replace(${q}, ${quoteLiteral(`^${JS_SPACE}+|${JS_SPACE}+$`)}, '', 'g')`;
    const found = await engine.query(`SELECT v, count(*) FROM (SELECT ${trimmed} AS v, _rn FROM (${numbered(fromSql)})) WHERE v IS NOT NULL AND v <> '' GROUP BY v ORDER BY min(_rn) LIMIT ${MAX_LIST_VALUES + 1}`);
    if (found.rows.length > MAX_LIST_VALUES) return null;
    ({ lines, counts } = listOfColumn(new Map(found.rows.map((r) => [String(r[0]), Number(r[1])] as const)), Math.max(1, Math.floor(Number(p.minCount) || 1))));
  } else {
    lines = text(p.dictionary).split(/\r?\n/);
  }
  const dictionary = dictionaryOf(level, lines, counts);
  if (dictionary.entries.length === 0) return { sql: `SELECT * FROM (${fromSql})`, notes: ["The list is empty, so nothing was checked."], state: given ?? {} };
  // the columns it checks: the ones named that the table has; a column of another type is left as it is, and a type the page would read as text without this fold knowing it keeps the step in memory
  const named = namesOf(p.columns);
  const checked = d.names.filter((n) => named.includes(n) && d.types[n] === "VARCHAR");
  if (!d.names.every((n) => !named.includes(n) || d.types[n] === "VARCHAR" || NOT_TEXT.test(d.types[n] ?? ""))) return null;
  const joins: Join[] = [];
  let changed = 0;
  for (const column of checked) {
    const run = await distinctTexts(engine, fromSql, column);
    if (!run) return null;
    const keys: string[] = [];
    const outs: string[] = [];
    const notes: (string | null)[] = [];
    run.values.forEach((v, i) => {
      const fixed = correctText(v, dictionary, level, maxDistance, minWord);
      if (fixed.out === v && fixed.changes.length === 0) return;
      keys.push(v);
      outs.push(fixed.out);
      notes.push(fixed.changes.length ? fixed.changes.join("; ") : null);
      if (fixed.out !== v) changed += run.counts[i];
    });
    joins.push({ key: column, keys, outputs: [{ type: "VARCHAR", values: outs }, { type: "VARCHAR", values: notes }] });
  }
  const sql = mappedSelect(fromSql, joins, (ref, hit) => {
    const list = d.names.map((n) => {
      const j = checked.indexOf(n);
      return j < 0 ? own(n) : asName(`CASE WHEN ${hit(j)} IS NOT NULL THEN ${ref(j, 0)} ELSE ${own(n)} END`, n);
    });
    if (report !== "") list.push(asName(checked.length ? `NULLIF(concat_ws('; ', ${checked.map((_, j) => ref(j, 1)).join(", ")}), '')` : "CAST(NULL AS VARCHAR)", report));
    return list;
  });
  const notes = [`Corrected ${changed} cell${changed === 1 ? "" : "s"} against ${dictionary.entries.length} list entries (up to ${maxDistance} letter${maxDistance === 1 ? "" : "s"} apart)`];
  return sql === null ? null : { sql, notes, state: given ?? {} };
};

export const BY_VALUE_FOLDERS: Record<string, Folder> = {
  "dictionary-replace": foldDictionaryReplace,
  "extract-keywords": foldExtractKeywords,
  "tag-text": foldTagText,
  stem: foldStem,
  "regex-extract": foldRegexExtract,
  tokenize: foldTokenize,
  "text-tokens": foldTextTokens,
  "detect-language": foldDetectLanguage,
  "score-sentiment": foldScoreSentiment,
  "phonetic-fingerprint": foldPhonetic,
};
