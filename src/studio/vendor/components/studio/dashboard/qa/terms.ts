// dashboard/qa/terms.ts
// Teaching the question box a word: "big orders" means qty over 20. The meaning is written as a condition in a few words (qty > 20, category is Technology, sales between 100 and 200)
// and read against the fields of the schema.
import { stems } from "./lexicon";
import { fieldPhrases } from "./schema";
import type { QaSchema, QaTerm } from "./types";

export type TermResult = { ok: true; term: QaTerm } | { ok: false; reason: string };

const SYMBOLS: { re: RegExp; op: "gt" | "gte" | "lt" | "lte" | "eq" | "neq" }[] = [
  { re: /\s*>=\s*|\s*≥\s*/, op: "gte" },
  { re: /\s*<=\s*|\s*≤\s*/, op: "lte" },
  { re: /\s*!=\s*|\s*≠\s*|\s+is not\s+|\s+isn't\s+/i, op: "neq" },
  { re: /\s*>\s*/, op: "gt" },
  { re: /\s*<\s*/, op: "lt" },
  { re: /\s*==?\s*|\s+is\s+|\s+equals\s+/i, op: "eq" },
];

export function parseTermDefinition(phrase: string, meaning: string, schema: QaSchema): TermResult {
  const cleanPhrase = phrase.trim();
  if (!cleanPhrase) return { ok: false, reason: "Give the word or words to teach." };
  const text = meaning.trim();
  if (!text) return { ok: false, reason: "Say what it means, for example qty > 20." };
  const find = (name: string) => {
    const wanted = stems(name).join(" ");
    return schema.fields.map((f) => ({ f, p: fieldPhrases(f).filter((p) => p.stems.join(" ") === wanted).sort((a, b) => b.priority - a.priority)[0] })).filter((x) => x.p).sort((a, b) => b.p!.priority - a.p!.priority)[0]?.f;
  };
  const between = /^(.+?)\s+between\s+(-?[\d.]+)\s+and\s+(-?[\d.]+)$/i.exec(text);
  if (between) {
    const field = find(between[1]);
    if (!field) return { ok: false, reason: `There is no field called “${between[1]}”.` };
    return { ok: true, term: { phrase: cleanPhrase, conditions: [{ field: field.id, op: "between", numValue: Number(between[2]), numValue2: Number(between[3]) }] } };
  }
  const list = /^(.+?)\s+(?:in|is one of)\s+(.+)$/i.exec(text);
  if (list && !/[<>=]/.test(text)) {
    const field = find(list[1]);
    if (!field) return { ok: false, reason: `There is no field called “${list[1]}”.` };
    return { ok: true, term: { phrase: cleanPhrase, conditions: [{ field: field.id, op: "in", values: list[2].split(/\s*(?:,|\bor\b)\s*/i).filter(Boolean) }] } };
  }
  for (const { re, op } of SYMBOLS) {
    const m = re.exec(text);
    if (!m) continue;
    const left = text.slice(0, m.index).trim();
    const right = text.slice(m.index + m[0].length).trim();
    const field = find(left);
    if (!field) return { ok: false, reason: `There is no field called “${left}”.` };
    if (!right) return { ok: false, reason: "The condition needs a value after it." };
    const n = Number(right.replace(/%$/, "")) / (right.endsWith("%") ? 100 : 1);
    if (field.kind === "measure" || (Number.isFinite(n) && right !== "" && field.kind !== "dimension")) {
      if (!Number.isFinite(n)) return { ok: false, reason: `${field.name} is a number; “${right}” is not.` };
      return { ok: true, term: { phrase: cleanPhrase, conditions: [op === "eq" ? { field: field.id, op: "between", numValue: n, numValue2: n } : op === "neq" ? { field: field.id, op: "not_in", values: [n] } : { field: field.id, op, numValue: n }] } };
    }
    if (op === "eq" || op === "neq") return { ok: true, term: { phrase: cleanPhrase, conditions: [{ field: field.id, op: op === "eq" ? "in" : "not_in", values: [right.replace(/^["']|["']$/g, "")] }] } };
    return { ok: false, reason: `${field.name} is not a number, so it cannot be compared as a number.` };
  }
  return { ok: false, reason: "I could not read that as a condition. Try: qty > 20, category is Technology, sales between 100 and 200." };
}

/** The terms with this one added (replacing a term with the same words). */
export function withTerm(terms: readonly QaTerm[], term: QaTerm): QaTerm[] {
  const key = stems(term.phrase).join(" ");
  return [...terms.filter((t) => stems(t.phrase).join(" ") !== key), term];
}
