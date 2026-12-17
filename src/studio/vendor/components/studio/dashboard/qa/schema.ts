// dashboard/qa/schema.ts
// What a question can name: the fields of a dataset with the words they go by, their values, which are measures, which hold time, and the terms taught to the question box.
import { dayNumber } from "../chartGenerators/shared/dates";
import type { AggFn } from "../types";
import { ABBREVIATIONS, GRAIN_WORDS, SYNONYM_GROUPS, stem, stems } from "./lexicon";
import type { QaField, QaGrain, QaSchema, QaTerm } from "./types";

export interface QaFieldInput {
  id: string;
  name: string;
  type: "dimension" | "measure";
  agg?: AggFn;
}

export interface QaSchemaOptions {
  datasetId?: string | null;
  tableName?: string;
  /** Other names for fields, by field id. */
  synonyms?: Record<string, string[]>;
  terms?: QaTerm[];
  /** Fields known to hold dates (the others are looked at). */
  dateFields?: string[];
  /** The most values kept for a dimension. */
  maxValues?: number;
}

const MS_RANGE = [1e11, 4.2e12];
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}([T ]|$)/;

/** Does the column hold dates: ISO text, or numbers that are milliseconds since 1970 for a time between 1973 and 2100. */
export function looksLikeDates(values: readonly unknown[]): boolean {
  const seen = values.filter((v) => v !== null && v !== undefined && v !== "").slice(0, 40);
  if (seen.length === 0) return false;
  return seen.every((v) => (typeof v === "number" ? v >= MS_RANGE[0] && v <= MS_RANGE[1] : DATE_TEXT.test(String(v))));
}

/** The grain of a field that holds time as text: "2024-03" is a month, 2024 a year, "2024-Q1" a quarter; or what its name says. */
export function grainOf(name: string, values: readonly unknown[]): QaGrain | undefined {
  const byName = stems(name).map((s) => GRAIN_WORDS[s]).find(Boolean);
  const seen = values.filter((v) => v !== null && v !== undefined && v !== "").map(String).slice(0, 40);
  if (seen.length > 0 && seen.every((v) => /^\d{4}-\d{2}$/.test(v))) return "month";
  if (seen.length > 0 && seen.every((v) => /^\d{4}-?q[1-4]$/i.test(v))) return "quarter";
  if (seen.length > 0 && seen.every((v) => /^(19|20)\d{2}$/.test(v)) && byName === "year") return "year";
  return byName;
}

export function schemaFromRecords(records: readonly Record<string, unknown>[], fields: readonly QaFieldInput[], options: QaSchemaOptions = {}): QaSchema {
  const max = options.maxValues ?? 200;
  // Each question below needs only a little of a column (its first 40 values, up to `max` distinct ones, whether any value is a
  // number), so the records are read only as far as needed instead of copying every column: on 48,842 rows × 108 columns the copies
  // alone froze the Dashboard for seconds.
  const firstValues = (id: string, count: number): unknown[] => {
    const out: unknown[] = [];
    for (const r of records) {
      const v = r[id];
      if (v === null || v === undefined || v === "") continue;
      out.push(v);
      if (out.length >= count) break;
    }
    return out;
  };
  const out: QaField[] = fields.map((f) => {
    const head = firstValues(f.id, 40);
    const date = (options.dateFields ?? []).includes(f.id) || (f.type === "dimension" && looksLikeDates(head));
    const kind = date ? "date" : f.type;
    const field: QaField = { id: f.id, name: f.name, kind, synonyms: options.synonyms?.[f.id] ?? [] };
    if (kind === "date") field.dateAs = records.some((r) => typeof r[f.id] === "number") ? "ms" : "text";
    if (f.type === "measure") field.agg = f.agg ?? "sum";
    const grain = kind === "measure" ? undefined : grainOf(f.name, head);
    if (grain) field.grain = grain;
    if (kind === "dimension") {
      const distinct: string[] = [];
      const seen = new Set<string>();
      for (const r of records) {
        const v = r[f.id];
        if (v === null || v === undefined || v === "") continue;
        const s = String(v);
        if (!seen.has(s)) {
          seen.add(s);
          distinct.push(s);
          if (distinct.length >= max) break;
        }
      }
      field.values = distinct;
    }
    return field;
  });
  return { datasetId: options.datasetId ?? null, tableName: options.tableName ?? "data", fields: out, terms: options.terms ?? [] };
}

/** One way a field can be named in a question. */
export interface FieldPhrase {
  field: QaField;
  stems: string[];
  /** 3: its name. 2: a name it was given. 1.5: a name worked out from a name field (product for product_name). 1: a name worked out for it (revenue for sales, customer for cust_id). */
  priority: number;
}

/** The words a field goes by: its name, the names it was given, and (lower) the ones worked out from its name. */
export function fieldPhrases(field: QaField): FieldPhrase[] {
  const out: FieldPhrase[] = [];
  const add = (text: string, priority: number) => {
    const s = stems(text);
    if (s.length === 0 || out.some((p) => p.stems.join(" ") === s.join(" ") && p.priority >= priority)) return;
    out.push({ field, stems: s, priority });
  };
  add(field.name, 3);
  add(field.id, 3);
  for (const synonym of field.synonyms) add(synonym, 2);
  const words = field.name.toLowerCase().replace(/[_\-./]+/g, " ").split(/\s+/);
  const nameLike = words.length > 1 && ["name", "title", "label"].includes(words[words.length - 1]);
  for (const synonym of suggestSynonyms(field.name)) add(synonym, nameLike ? 1.5 : 1);
  return out;
}

/** Names a question could use for a field, worked out from its name: the written-out form of a short one (qty → quantity), the words that mean the same (revenue for sales), and the thing an id stands for (cust_id → customer). */
// The stems of every word of every synonym group, worked out once: suggestSynonyms runs for every field of a dataset (108 of them after
// one-hot encoding), and working the stems out again for each field made opening the Dashboard slow.
let groupStemsMemo: string[][] | null = null;
const groupStems = (): string[][] => (groupStemsMemo ??= SYNONYM_GROUPS.map((g) => g.map((w) => stems(w).join(" "))));

export function suggestSynonyms(name: string): string[] {
  const words = name.toLowerCase().replace(/[_\-./]+/g, " ").split(/\s+/).filter(Boolean);
  const found = new Set<string>();
  const expanded = words.map((w) => ABBREVIATIONS[w] ?? w);
  const whole = words.join(" ");
  if (expanded.join(" ") !== whole) found.add(expanded.join(" "));
  // an id or a name (cust_id, order_no, product_name) is named by the thing it identifies
  const base = words.length > 1 && ["id", "key", "code", "no", "number", "name", "title", "label"].includes(words[words.length - 1]) ? expanded.slice(0, -1).join(" ") : "";
  if (base) found.add(base);
  const group = (phrase: string) => {
    const key = stems(phrase).join(" ");
    return SYNONYM_GROUPS.find((_, i) => groupStems()[i].includes(key));
  };
  for (const candidate of [expanded.join(" "), base]) {
    if (!candidate) continue;
    for (const word of group(candidate) ?? []) found.add(word);
  }
  const wholeKey = stems(whole).join(" ");
  return [...found].filter((x) => x && stems(x).join(" ") !== wholeKey);
}

/** The field a question means when it does not name a measure: sales, revenue, amount or total if there is one, else the first. */
export function defaultMeasure(schema: QaSchema): QaField | undefined {
  const measures = schema.fields.filter((f) => f.kind === "measure");
  return measures.find((f) => /sales|revenue|amount|total/i.test(f.name)) ?? measures[0];
}
