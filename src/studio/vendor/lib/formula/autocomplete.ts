// What the formula editor suggests while someone types, as plain functions of the text and caret so
// it can be tested without a browser. A suggestion replaces the range [from, to) of the text.

import { FORMULA_FUNCTIONS, getFormulaFunction, type FormulaFunction } from "./catalog";

export type CompletionKind = "column" | "measure" | "function" | "keyword";

export interface Completion {
  kind: CompletionKind;
  /** What the list shows. */
  label: string;
  /** What goes into the formula. */
  insert: string;
  /** Where the caret lands after inserting, counted from the start of `insert`. */
  caret: number;
  detail?: string;
  fn?: FormulaFunction;
}

export interface CompletionResult {
  from: number;
  to: number;
  items: Completion[];
}

export interface ColumnInfo {
  name: string;
  type?: string;
  /** A measure saved on the dataset is named in a formula like a column, as [Total Customers]; the list tells the two apart. */
  kind?: "column" | "measure";
  /** What the list shows beside the name instead of its type: a measure's own formula, say. */
  detail?: string;
}

const KEYWORDS: { word: string; detail: string }[] = [
  { word: "IF", detail: "IF condition THEN value ELSE value END" },
  { word: "THEN", detail: "after an IF condition" },
  { word: "ELSEIF", detail: "another condition inside IF" },
  { word: "ELSE", detail: "the value when no condition matched" },
  { word: "END", detail: "closes an IF" },
  { word: "AND", detail: "both conditions are true" },
  { word: "OR", detail: "either condition is true" },
  { word: "NOT", detail: "turns true into false" },
];

const MAX_ITEMS = 8;

interface Scan {
  /** Index of the `[` that is still open at the caret, or -1. */
  openBracket: number;
  inString: boolean;
}

/** Walks the text up to the caret to see whether it stands inside a [column] or a "string". */
function scan(text: string, caret: number): Scan {
  let openBracket = -1;
  let quote: string | null = null;
  for (let i = 0; i < caret; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (openBracket >= 0) {
      if (c === "]") openBracket = -1;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[") openBracket = i;
  }
  return { openBracket, inString: quote !== null };
}

/** Matches that start the name or one of its words come first and, when there are any, are all that is
 *  shown: typing [p should list the columns that begin with p, not every column with a p somewhere in it.
 *  Matches from the middle of a name are only offered when nothing better exists. */
function bestTier<T extends { r: number }>(entries: T[]): T[] {
  return entries.some((e) => e.r <= 2) ? entries.filter((e) => e.r <= 2) : entries;
}

function rank(name: string, query: string): number {
  const n = name.toLowerCase();
  if (n === query) return 0;
  if (n.startsWith(query)) return 1;
  if (n.split(/[\s_\-.]+/).some((part) => part.startsWith(query))) return 2;
  // "TotalC" finds "Total Customers": the name run together as one word, the way a name is typed when it cannot be seen.
  if (n.replace(/[\s_\-.]+/g, "").startsWith(query.replace(/[\s_\-.]+/g, ""))) return 2;
  if (n.includes(query)) return 3;
  return -1;
}

export function columnCompletion(name: string, type?: string, kind: "column" | "measure" = "column", detail?: string): Completion {
  const insert = `[${name}]`;
  return { kind, label: name, insert, caret: insert.length, detail: detail ?? type };
}

const fieldCompletion = (c: ColumnInfo): Completion => columnCompletion(c.name, c.type, c.kind, c.detail);

export function functionCompletion(fn: FormulaFunction): Completion {
  // The caret goes between the brackets so the first argument can be typed straight away.
  return { kind: "function", label: fn.name, insert: `${fn.name}()`, caret: fn.name.length + 1, detail: fn.summary, fn };
}

/** Suggestions for the word at the caret, or null when there is nothing to offer.
 *  `force` is Ctrl+Space: list everything even when nothing has been typed yet. */
export function completionsAt(text: string, caret: number, columns: ColumnInfo[], force = false): CompletionResult | null {
  const { openBracket, inString } = scan(text, caret);
  if (inString) return null;

  // Inside [ ... : only columns make sense, and the text typed so far narrows them down.
  if (openBracket >= 0) {
    const query = text.slice(openBracket + 1, caret).trim().toLowerCase();
    // Replace through the closing ] when the caret is inside an existing [name].
    const after = /^[^\][]*\]/.exec(text.slice(caret));
    const to = after ? caret + after[0].length : caret;
    const ranked = bestTier(
      columns
        .map((c) => ({ c, r: query ? rank(c.name, query) : 1 }))
        .filter((entry) => entry.r >= 0)
        .sort((a, b) => a.r - b.r || a.c.name.localeCompare(b.c.name)),
    );
    // An exact match that is already complete has nothing left to suggest.
    if (ranked.length === 1 && ranked[0].r === 0 && after) return null;
    return ranked.length > 0 ? { from: openBracket, to, items: ranked.slice(0, MAX_ITEMS).map((entry) => fieldCompletion(entry.c)) } : null;
  }

  const word = /[A-Za-z_][A-Za-z0-9_]*$/.exec(text.slice(0, caret))?.[0] ?? "";
  // A name directly after a number or closing bracket, like 5x, is not a start of anything.
  const before = text[caret - word.length - 1];
  if (word && before && /[0-9\]]/.test(before)) return null;
  if (!word && !force) return null;

  const query = word.toLowerCase();
  // The word's own tail is replaced too when the caret sits inside it, e.g. SU|M.
  const tail = /^[A-Za-z0-9_]*/.exec(text.slice(caret))?.[0] ?? "";
  const from = caret - word.length;
  const to = caret + tail.length;

  const fnItems = FORMULA_FUNCTIONS.map((fn) => ({ fn, r: query ? rank(fn.name, query) : 1 }))
    .filter((entry) => entry.r >= 0)
    .sort((a, b) => a.r - b.r || a.fn.name.localeCompare(b.fn.name))
    .map((entry) => ({ r: entry.r, item: functionCompletion(entry.fn) }));
  const colItems = columns
    .map((c) => ({ c, r: query ? rank(c.name, query) : 1 }))
    .filter((entry) => entry.r >= 0)
    .sort((a, b) => a.r - b.r || a.c.name.localeCompare(b.c.name))
    .map((entry) => ({ r: entry.r, item: fieldCompletion(entry.c) }));
  const kwItems = KEYWORDS.filter((k) => query && k.word.toLowerCase().startsWith(query) && k.word.toLowerCase() !== query).map((k) => ({
    r: 2,
    item: { kind: "keyword" as const, label: k.word, insert: `${k.word} `, caret: k.word.length + 1, detail: k.detail },
  }));

  // Best matches first, whatever they are; for equal matches, columns before functions before keywords
  // because a person typing a bare word is most often after one of their own columns.
  const order = { column: 0, measure: 0, function: 1, keyword: 2 } as const;
  const merged = bestTier([...colItems, ...fnItems, ...kwItems].sort((a, b) => a.r - b.r || order[a.item.kind] - order[b.item.kind]));
  // A function already followed by ( does not need another pair.
  const items = merged.slice(0, MAX_ITEMS).map(({ item }) => {
    if (item.kind === "function" && text[to] === "(") return { ...item, insert: item.label, caret: item.label.length };
    return item;
  });
  if (items.length === 0) return null;
  // Typed exactly one complete thing and nothing else matches: no need to offer it back.
  if (items.length === 1 && items[0].label.toLowerCase() === query && (items[0].kind === "function" || items[0].kind === "keyword")) return null;
  return { from, to, items };
}

export function applyCompletion(text: string, result: CompletionResult, item: Completion): { text: string; caret: number } {
  const next = text.slice(0, result.from) + item.insert + text.slice(result.to);
  return { text: next, caret: result.from + item.caret };
}

export interface ActiveCall {
  fn: FormulaFunction;
  /** Which argument the caret is in, from 0. */
  argIndex: number;
}

/** The function call the caret is inside, for the signature hint under the editor. */
export function activeCallAt(text: string, caret: number): ActiveCall | null {
  const stack: { name: string; arg: number }[] = [];
  let quote: string | null = null;
  let inBracket = false;
  for (let i = 0; i < caret; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (inBracket) {
      if (c === "]") inBracket = false;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[") inBracket = true;
    else if (c === "(") {
      const name = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(text.slice(0, i))?.[1] ?? "";
      stack.push({ name, arg: 0 });
    } else if (c === ")") stack.pop();
    else if (c === "," && stack.length > 0) stack[stack.length - 1].arg++;
  }
  for (let i = stack.length - 1; i >= 0; i--) {
    const fn = stack[i].name ? getFormulaFunction(stack[i].name) : undefined;
    if (fn) return { fn, argIndex: stack[i].arg };
  }
  return null;
}
