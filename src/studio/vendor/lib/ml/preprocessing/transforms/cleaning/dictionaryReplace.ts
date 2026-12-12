// Spell-check against a list you trust: the product names, the cities, the departments. A cell or a word that is not in the list but is a letter or two away from an
// entry that is, is replaced by that entry, written as the list writes it. Lists of known values do this better than a general dictionary does, since they know your words.

import type { CellValue, Column, DataFrame, TransformResult } from "../../types";
import { levenshtein } from "../../stringDistance";
import { statelessTool } from "../wrangle/wrangleTools";

type Params = Record<string, unknown>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));
const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");

/** The words (or whole values) the list holds, each once, with how often it was seen (for a list made from a column, a value seen more often wins a tie). */
export interface Dictionary {
  entries: { text: string; key: string; count: number }[];
  byKey: Map<string, { text: string; key: string; count: number }>;
}

export function buildDictionary(lines: readonly string[], counts?: readonly number[]): Dictionary {
  const byKey = new Map<string, { text: string; key: string; count: number }>();
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t === "") return;
    const key = norm(t);
    const entry = byKey.get(key);
    if (entry) entry.count += counts?.[i] ?? 1;
    else byKey.set(key, { text: t, key, count: counts?.[i] ?? 1 });
  });
  return { entries: [...byKey.values()], byKey };
}

/** The entry nearest to `value` within `maxDistance` edits (a tie goes to the more common entry, then the one that sorts first), or null. An exact match, ignoring case, is distance 0. */
export function nearestEntry(dictionary: Dictionary, value: string, maxDistance: number): { text: string; distance: number } | null {
  const key = norm(value);
  const exact = dictionary.byKey.get(key);
  if (exact) return { text: exact.text, distance: 0 };
  let best: { text: string; distance: number; count: number } | null = null;
  for (const entry of dictionary.entries) {
    if (Math.abs(entry.key.length - key.length) > maxDistance) continue;
    const d = levenshtein(key, entry.key);
    if (d > maxDistance) continue;
    if (!best || d < best.distance || (d === best.distance && (entry.count > best.count || (entry.count === best.count && entry.text < best.text)))) best = { text: entry.text, distance: d, count: entry.count };
  }
  return best ? { text: best.text, distance: best.distance } : null;
}

/** The replacement written like the word it replaces: ALL CAPS stays capitals, Title case stays a capital first letter, anything else follows the list. */
function matchCase(original: string, replacement: string): string {
  const innerCapitals = replacement.slice(1) !== replacement.slice(1).toLowerCase(); // iPhone, McDonald: the list knows best
  if (innerCapitals) return replacement;
  if (original.length > 1 && original === original.toUpperCase() && original !== original.toLowerCase()) return replacement.toUpperCase();
  if (original === original.toLowerCase()) return replacement.toLowerCase();
  if (/^\p{Lu}/u.test(original) && original.slice(1) === original.slice(1).toLowerCase()) return replacement.charAt(0).toUpperCase() + replacement.slice(1).toLowerCase();
  return replacement;
}

/** What one text becomes under the list: itself, or each value / word replaced by its nearest entry, with the changes made (for the report column). */
export function correctText(v: string, dictionary: Dictionary, level: "value" | "word", maxDistance: number, minWord: number): { out: string; changes: string[] } {
  if (v.trim() === "") return { out: v, changes: [] };
  if (level === "value") {
    const hit = nearestEntry(dictionary, v, maxDistance);
    if (!hit || hit.text === v) return { out: v, changes: [] };
    return { out: hit.text, changes: [`${v} → ${hit.text}`] };
  }
  const changes: string[] = [];
  const out = v.replace(/[\p{L}\p{N}']+/gu, (word) => {
    if (word.length < minWord || /\d/.test(word)) return word;
    const hit = nearestEntry(dictionary, word, maxDistance);
    if (!hit || hit.distance === 0) return word;
    const fixed = matchCase(word, hit.text);
    changes.push(`${word} → ${fixed}`);
    return fixed;
  });
  return { out, changes };
}

/** The list a column of the table makes: its values, trimmed, each with how many rows have it, those seen at least `minCount` times, in the order they first appear. */
export function listOfColumn(tally: ReadonlyMap<string, number>, minCount: number): { lines: string[]; counts: number[] } {
  const kept = [...tally].filter(([, n]) => n >= minCount);
  return { lines: kept.map(([v]) => v), counts: kept.map(([, n]) => n) };
}

/** The dictionary a list makes at the level asked: whole values, or the words of its entries. */
export const dictionaryOf = (level: "value" | "word", lines: readonly string[], counts?: readonly number[]): Dictionary =>
  level === "word" ? buildDictionary(lines.flatMap((l) => l.split(/[^\p{L}\p{N}']+/u)).filter((w) => w.length >= 1)) : buildDictionary(lines, counts);

export const dictionaryReplace = statelessTool({
  id: "dictionary-replace",
  name: "Spell-check against a list",
  category: "cleaning",
  description: "Replace each value, or each word, that is a letter or two away from an entry of a list you trust by that entry: the product names, the cities, the departments.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Text columns to check", default: [], columnRole: "input", acceptedColumnTypes: ["string", "text"], required: true },
      level: {
        type: "select",
        label: "Check",
        enum: ["value", "word"],
        options: [
          { value: "value", label: "Each whole value", hint: "Ofice Chair → Office Chair" },
          { value: "word", label: "Each word of the text", hint: "Great ofice chair → Great office chair" },
        ],
        default: "value",
      },
      source: {
        type: "select",
        label: "The list is",
        enum: ["list", "column"],
        options: [{ value: "list", label: "Typed here" }, { value: "column", label: "The values of a column of this table" }],
        default: "list",
      },
      dictionary: { type: "string", label: "The list (one entry per line)", default: "", visibleWhen: { field: "source", in: ["list"] }, description: "A value or a word for each line, written the way it should read." },
      dictionaryColumn: { type: "columns", label: "Column whose values are the right ones", default: "", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "source", in: ["column"] } },
      minCount: { type: "number", label: "A value counts as right when it appears at least this many times", minimum: 1, default: 2, visibleWhen: { field: "source", in: ["column"] }, description: "A typo seen once is not a reference." },
      maxDistance: { type: "number", label: "How many letters may differ", minimum: 1, maximum: 3, default: 1 },
      minWordLength: { type: "number", label: "Do not touch words shorter than", minimum: 1, maximum: 12, default: 4, advanced: true, visibleWhen: { field: "level", in: ["word"] } },
      reportColumn: { type: "string", label: "Add a column that lists what was changed (named; empty = none)", default: "", allowNewColumn: true, advanced: true },
    },
    required: ["columns"],
  },
  validateParams: (p: { columns?: unknown; source?: unknown; dictionary?: unknown; dictionaryColumn?: unknown }) => {
    if (names(p.columns).length === 0) return "Choose the columns to check.";
    if (text(p.source, "list") === "column" ? first(p.dictionaryColumn) === "" : text(p.dictionary).trim() === "") return text(p.source, "list") === "column" ? "Choose the column whose values are the right ones." : "Type the list of right values, one on each line.";
    return null;
  },
  transform: (df: DataFrame, p: Params): TransformResult => {
    const maxDistance = Math.max(1, Math.min(3, Math.floor(Number(p.maxDistance) || 1)));
    const level = text(p.level, "value") === "word" ? "word" : "value";
    const minWord = Math.max(1, Math.floor(Number(p.minWordLength) || 4));
    let lines: string[];
    let counts: number[] | undefined;
    if (text(p.source, "list") === "column") {
      const source = df.columns.find((c) => c.name === first(p.dictionaryColumn));
      if (!source) return { df, diagnostics: [`There is no column "${first(p.dictionaryColumn)}" to take the right values from.`], assertionPassed: false };
      const tally = new Map<string, number>();
      for (const v of source.values) if (v !== null && v !== undefined && String(v).trim() !== "") tally.set(String(v).trim(), (tally.get(String(v).trim()) ?? 0) + 1);
      const minCount = Math.max(1, Math.floor(Number(p.minCount) || 1));
      ({ lines, counts } = listOfColumn(tally, minCount));
    } else {
      lines = text(p.dictionary).split(/\r?\n/);
    }
    // For word-level checks the list is the words of its entries, so a list of phrases checks the words in them.
    const dictionary = dictionaryOf(level, lines, counts);
    if (dictionary.entries.length === 0) return { df, diagnostics: ["The list is empty, so nothing was checked."] };
    const report = text(p.reportColumn).trim();
    const changes: string[][] = Array.from({ length: df.rowCount }, () => []);
    let changed = 0;
    const columns: Column[] = df.columns.map((c) => {
      if (!names(p.columns).includes(c.name)) return c;
      const values: CellValue[] = c.values.map((v, row) => {
        if (v === null || v === undefined || typeof v !== "string" || v.trim() === "") return v ?? null;
        const fixed = correctText(v, dictionary, level, maxDistance, minWord);
        changes[row].push(...fixed.changes);
        if (fixed.out !== v) changed++;
        return fixed.out;
      });
      return { ...c, values };
    });
    if (report) columns.push({ name: report, type: "string", values: changes.map((list) => (list.length ? list.join("; ") : null)) });
    return { df: { ...df, columns }, diagnostics: [`Corrected ${changed} cell${changed === 1 ? "" : "s"} against ${dictionary.entries.length} list entries (up to ${maxDistance} letter${maxDistance === 1 ? "" : "s"} apart)`] };
  },
});
