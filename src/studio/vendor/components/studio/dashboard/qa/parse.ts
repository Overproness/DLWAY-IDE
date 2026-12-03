// dashboard/qa/parse.ts
// Reads a question in plain English against a schema and makes the query it asks: what to calculate (total, average, count, highest), by what, over which rows. The reading is by rules, not by a
// language model, so it is the same every time; it says how it read each word (`understood`) and which words it did not know (`unresolved`), and can be taught terms and synonyms.
import type { AggFn, FilterCondition, RelativeDate } from "../types";
import { AGG_WORDS, BY_PHRASES, COMPARE_PHRASES, COMPARE_WORDS, COUNT_PHRASES, DISTINCT_WORDS, FILLER, GRAIN_WORDS, HIGH_WORDS, LOW_WORDS, MONTHS, MONTH_SHORT, NEGATION, NUMBER_WORDS, OP_PHRASES, stem, stems } from "./lexicon";
import { editDistance } from "@/lib/assist/text";
import { defaultMeasure, fieldPhrases } from "./schema";
import type { QaField, QaGrain, QaMeasure, QaParse, QaQuery, QaSchema, QaTerm, QaTopN, QaUnderstood } from "./types";

export interface ParseOptions {
  /** Where "last quarter" is counted from (default: now). */
  now?: Date;
  /** The year a month named without one belongs to (default: the year of `now`). */
  defaultYear?: number;
  makeId?: () => string;
}

interface Tok {
  raw: string;
  s: string;
  num: number | null;
}

const DAY = 864e5;
const utcDay = (y: number, m: number, d: number): number => Math.floor(Date.UTC(y, m, d) / DAY);
const FAR = utcDay(2100, 0, 1);

function tokenize(question: string): Tok[] {
  // a field named cust_id is said "cust id"; year-to-date is year to date
  const text = question.replace(/[’‘]/g, "'").replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/_/g, " ").replace(/([A-Za-z])-(?=[A-Za-z])/g, "$1 ");
  const raw = text.match(/[A-Za-z0-9_#%.$€£'\-/]+|,/g) ?? [];
  return raw
    .map((r) => r.replace(/^[.'\-/]+|[.'\-/]+$/g, ""))
    .filter((r) => r.length > 0)
    .map((r): Tok => {
      const lower = r.toLowerCase();
      const m = /^[$€£]?(-?\d+(?:\.\d+)?)([km%]?)$/.exec(lower);
      let num: number | null = null;
      if (m) {
        num = Number(m[1]);
        if (m[2] === "k") num *= 1000;
        else if (m[2] === "m") num *= 1e6;
        else if (m[2] === "%") num /= 100;
      } else if (lower in NUMBER_WORDS) num = NUMBER_WORDS[lower];
      return { raw: r, s: lower === "," ? "," : stem(r), num };
    });
}

interface Entry {
  kind: "term" | "value" | "field";
  stems: string[];
  rank: number;
  term?: QaTerm;
  field?: QaField;
  value?: string;
}

interface Span {
  start: number;
  end: number;
  kind: "term" | "value" | "field";
  term?: QaTerm;
  /** For a field: the field. For a value: the field it is a value of. */
  field?: QaField;
  /** For a value: every field it could be a value of (the first is the default). */
  alts?: QaField[];
  value?: string;
}

function buildIndex(schema: QaSchema): Map<string, Entry[]> {
  const index = new Map<string, Entry[]>();
  const put = (e: Entry) => {
    if (e.stems.length === 0) return;
    const list = index.get(e.stems[0]) ?? [];
    list.push(e);
    index.set(e.stems[0], list);
  };
  for (const term of schema.terms) put({ kind: "term", stems: stems(term.phrase), rank: 40, term });
  for (const field of schema.fields) {
    for (const p of fieldPhrases(field)) put({ kind: "field", stems: p.stems, rank: p.priority, field });
    for (const value of field.values ?? []) {
      if (/^-?\d+(\.\d+)?$/.test(value)) continue; // a number in a column is a number in the question, not a name
      put({ kind: "value", stems: stems(value), rank: 20, field, value });
    }
  }
  return index;
}

const equalStems = (toks: Tok[], at: number, wanted: string[]): boolean => at + wanted.length <= toks.length && wanted.every((w, k) => toks[at + k].s === w);

/** The conditions a relative or absolute time phrase means, as day numbers. */
type TimeSpec = { type: "relative"; relative: RelativeDate } | { type: "range"; from: number; to: number } | { type: "since"; from: number };

interface TimeHit {
  start: number;
  end: number;
  spec: TimeSpec;
  phrase: string;
}

const UNIT_STEMS: Record<string, RelativeDate["unit"]> = { day: "day", week: "week", month: "month", quarter: "quarter", year: "year" };
const YEAR = /^(?:19|20)\d{2}$/;
const TIME_CONTEXT = new Set(["in", "during", "of", "for", "from", "since", "until", "through", "by", "on", "within"]);

function monthIndex(token: string): number {
  const lower = token.toLowerCase();
  const full = MONTHS.indexOf(lower);
  if (full >= 0) return full;
  return MONTH_SHORT.indexOf(lower.replace(/\.$/, ""));
}

function monthRange(year: number, month: number): TimeSpec {
  return { type: "range", from: utcDay(year, month, 1), to: utcDay(year, month + 1, 1) - 1 };
}

/** Finds the time phrases among the tokens that are not claimed yet. */
function findTime(toks: Tok[], claimed: boolean[], defaultYear: number): TimeHit[] {
  const hits: TimeHit[] = [];
  const free = (a: number, b: number) => {
    for (let k = a; k < b; k++) if (k >= toks.length || claimed[k]) return false;
    return true;
  };
  const take = (start: number, end: number, spec: TimeSpec) => {
    for (let k = start; k < end; k++) claimed[k] = true;
    hits.push({ start, end, spec, phrase: toks.slice(start, end).map((t) => t.raw).join(" ") });
  };
  for (let i = 0; i < toks.length; i++) {
    if (claimed[i]) continue;
    const t = toks[i];
    const lower = t.raw.toLowerCase();
    const next = toks[i + 1];
    // year to date, month to date, quarter to date
    if (UNIT_STEMS[t.s] && equalStems(toks, i + 1, ["to", "date"]) && free(i, i + 3)) {
      take(i, i + 3, { type: "relative", relative: { unit: UNIT_STEMS[t.s], amount: 1, mode: "to_date" } });
      continue;
    }
    if (["ytd", "mtd", "qtd"].includes(lower)) {
      take(i, i + 1, { type: "relative", relative: { unit: lower === "ytd" ? "year" : lower === "mtd" ? "month" : "quarter", amount: 1, mode: "to_date" } });
      continue;
    }
    if (lower === "today" || lower === "yesterday") {
      take(i, i + 1, { type: "relative", relative: { unit: "day", amount: 1, mode: lower === "today" ? "this" : "last" } });
      continue;
    }
    // last / past / previous N units, this unit, next N units
    if (["last", "past", "previous", "prior", "this", "current", "next", "coming", "following"].includes(lower)) {
      const mode: RelativeDate["mode"] = ["this", "current"].includes(lower) ? "this" : ["next", "coming", "following"].includes(lower) ? "next" : "last";
      const hasNumber = next && next.num !== null && toks[i + 2] && UNIT_STEMS[toks[i + 2].s];
      const unitAt = hasNumber ? i + 2 : i + 1;
      const unit = toks[unitAt] && UNIT_STEMS[toks[unitAt].s];
      if (unit && free(i, unitAt + 1)) {
        take(i, unitAt + 1, { type: "relative", relative: { unit, amount: hasNumber ? Math.max(1, Math.round(next!.num!)) : 1, mode } });
        continue;
      }
    }
    // 2024-03, 2024-03-15
    const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(t.raw);
    if (iso) {
      const y = Number(iso[1]), m = Number(iso[2]) - 1;
      take(i, i + 1, iso[3] ? { type: "range", from: utcDay(y, m, Number(iso[3])), to: utcDay(y, m, Number(iso[3])) } : monthRange(y, m));
      continue;
    }
    // since <something>
    if (lower === "since" && next) {
      const m = monthIndex(next.raw);
      if (m >= 0) {
        const hasYear = toks[i + 2] && YEAR.test(toks[i + 2].raw);
        take(i, hasYear ? i + 3 : i + 2, { type: "since", from: utcDay(hasYear ? Number(toks[i + 2].raw) : defaultYear, m, 1) });
        continue;
      }
      if (YEAR.test(next.raw)) {
        take(i, i + 2, { type: "since", from: utcDay(Number(next.raw), 0, 1) });
        continue;
      }
    }
    // between 2023 and 2024
    if (lower === "between" && toks[i + 1] && YEAR.test(toks[i + 1].raw) && toks[i + 2]?.s === "and" && toks[i + 3] && YEAR.test(toks[i + 3].raw)) {
      const a = Number(toks[i + 1].raw), b = Number(toks[i + 3].raw);
      take(i, i + 4, { type: "range", from: utcDay(Math.min(a, b), 0, 1), to: utcDay(Math.max(a, b) + 1, 0, 1) - 1 });
      continue;
    }
    // q1 2024
    const q = /^q([1-4])$/.exec(lower);
    if (q) {
      const hasYear = next && YEAR.test(next.raw);
      const y = hasYear ? Number(next.raw) : defaultYear;
      const first = (Number(q[1]) - 1) * 3;
      take(i, hasYear ? i + 2 : i + 1, { type: "range", from: utcDay(y, first, 1), to: utcDay(y, first + 3, 1) - 1 });
      continue;
    }
    // march 2024, in march
    const m = monthIndex(t.raw);
    if (m >= 0) {
      const hasYear = next && YEAR.test(next.raw);
      const before = toks[i - 1]?.s ?? "";
      const full = MONTHS.includes(lower) && lower !== "may";
      if (hasYear || TIME_CONTEXT.has(before) || full) {
        take(i, hasYear ? i + 2 : i + 1, monthRange(hasYear ? Number(next.raw) : defaultYear, m));
        continue;
      }
    }
    // a year on its own
    if (YEAR.test(t.raw)) {
      take(i, i + 1, { type: "range", from: utcDay(Number(t.raw), 0, 1), to: utcDay(Number(t.raw) + 1, 0, 1) - 1 });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

const describeRelative = (r: RelativeDate): string => {
  const unit = r.amount === 1 ? r.unit : `${r.unit}s`;
  return r.mode === "to_date" ? `${r.unit} to date` : r.mode === "this" ? `this ${r.unit}` : r.mode === "next" ? `the next ${r.amount === 1 ? "" : `${r.amount} `}${unit}` : `the last ${r.amount === 1 ? "" : `${r.amount} `}${unit}`;
};

const dayText = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10);

/** The field that holds the date a question's time words are about: the date field with the most telling name, else the first. */
export function primaryDate(schema: QaSchema): QaField | undefined {
  const dates = schema.fields.filter((f) => f.kind === "date");
  return dates.find((f) => /order|sale|transaction|created|invoice|purchase/i.test(f.name)) ?? dates[0];
}

const monthStrings = (field: QaField, from: number, to: number): string[] =>
  (field.values ?? []).filter((v) => {
    const m = /^(\d{4})-(\d{2})$/.exec(v);
    if (!m) return false;
    const start = utcDay(Number(m[1]), Number(m[2]) - 1, 1), end = utcDay(Number(m[1]), Number(m[2]), 1) - 1;
    return end >= from && start <= to;
  });

export function parseQuestion(question: string, schema: QaSchema, options: ParseOptions = {}): QaParse {
  const now = options.now ?? new Date();
  const defaultYear = options.defaultYear ?? now.getFullYear();
  let seq = 0;
  const makeId = options.makeId ?? (() => `qa-${++seq}`);
  const toks = tokenize(question);
  const claimed = toks.map(() => false);
  const understood: QaUnderstood[] = [];
  const phrase = (a: number, b: number) => toks.slice(a, b).map((t) => t.raw).join(" ");
  const claim = (a: number, b: number) => { for (let k = a; k < b; k++) claimed[k] = true; };
  const filters: FilterCondition[] = [];
  const dateField = primaryDate(schema);
  const monthField = schema.fields.find((f) => f.grain === "month" && f.kind !== "measure");

  // ── structure words: how many, which aggregation
  let count: { at: number; end: number } | null = null;
  for (let i = 0; i < toks.length && !count; i++) {
    for (const words of COUNT_PHRASES) {
      if (equalStems(toks, i, words.map(stem)) || (words.length === 1 && toks[i].s === stem(words[0]))) {
        count = { at: i, end: i + words.length };
        claim(i, i + words.length);
        break;
      }
    }
  }
  const aggAt = new Map<number, AggFn>();
  const distinctAt = new Set<number>();
  toks.forEach((t, i) => {
    if (claimed[i]) return;
    if (t.s in AGG_WORDS && !HIGH_WORDS.has(t.s) && !LOW_WORDS.has(t.s)) { aggAt.set(i, AGG_WORDS[t.s]); claim(i, i + 1); }
    else if (DISTINCT_WORDS.has(t.s)) { distinctAt.add(i); claim(i, i + 1); }
  });

  // ── comparisons with a number: "over 5", "at least 20", "between 10 and 20"
  interface NumberFilter { at: number; end: number; op: "gt" | "gte" | "lt" | "lte" | "between"; a: number; b?: number }
  const numberFilters: NumberFilter[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (claimed[i]) continue;
    if (toks[i].s === "between" && toks[i + 1]?.num !== null && toks[i + 1] && toks[i + 2]?.s === "and" && toks[i + 3]?.num !== null && toks[i + 3]) {
      numberFilters.push({ at: i, end: i + 4, op: "between", a: toks[i + 1].num!, b: toks[i + 3].num! });
      claim(i, i + 4);
      i += 3;
      continue;
    }
    for (const op of OP_PHRASES) {
      const w = op.words.map(stem);
      if (equalStems(toks, i, w)) {
        const n = toks[i + w.length];
        if (n && n.num !== null) {
          numberFilters.push(op.op === "eq" ? { at: i, end: i + w.length + 1, op: "between", a: n.num, b: n.num } : { at: i, end: i + w.length + 1, op: op.op, a: n.num });
          claim(i, i + w.length + 1);
          i += w.length;
        }
        break;
      }
    }
  }

  // ── time
  const timeHits = findTime(toks, claimed, defaultYear);

  // ── terms, values and fields: the longest phrase at each place
  const index = buildIndex(schema);
  const spans: Span[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (claimed[i]) continue;
    const candidates = index.get(toks[i].s) ?? [];
    let best: Entry | null = null;
    const matches: Entry[] = [];
    for (const e of candidates) {
      if (!equalStems(toks, i, e.stems)) continue;
      let blocked = false;
      for (let k = i; k < i + e.stems.length; k++) if (claimed[k]) blocked = true;
      if (blocked) continue;
      matches.push(e);
      if (!best || e.stems.length > best.stems.length || (e.stems.length === best.stems.length && e.rank > best.rank)) best = e;
    }
    if (!best) continue;
    const same = matches.filter((e) => e.stems.length === best!.stems.length && e.kind === best!.kind && e.rank === best!.rank);
    const end = i + best.stems.length;
    if (best.kind === "value") {
      const fields = [...new Map(same.map((e) => [e.field!.id, e.field!])).values()];
      spans.push({ start: i, end, kind: "value", field: fields[0], alts: fields, value: best.value });
    } else if (best.kind === "term") {
      spans.push({ start: i, end, kind: "term", term: best.term });
    } else {
      spans.push({ start: i, end, kind: "field", field: best.field });
    }
    claim(i, end);
    i = end - 1;
  }

  // a value that more than one field has belongs to the field the question names, else the first
  const namedFields = new Set(spans.filter((s) => s.kind === "field").map((s) => s.field!.id));
  for (const s of spans) {
    if (s.kind === "value" && s.alts && s.alts.length > 1) s.field = s.alts.find((f) => namedFields.has(f.id)) ?? s.field;
  }

  const fieldSpans = spans.filter((s) => s.kind === "field");
  const valueSpans = spans.filter((s) => s.kind === "value");

  // ── terms taught to the question box
  for (const s of spans.filter((x) => x.kind === "term")) {
    for (const c of s.term!.conditions) {
      const field = schema.fields.find((f) => f.id === c.field);
      filters.push({ id: makeId(), field: c.field, fieldType: field?.kind === "measure" ? "measure" : "dimension", op: c.op, numValue: c.numValue, numValue2: c.numValue2, values: c.values, scope: "visual" });
    }
    understood.push({ phrase: phrase(s.start, s.end), meaning: s.term!.conditions.map((c) => describeCondition(schema, c)).join(" and ") });
  }

  // ── comparison words
  let compareAt = -1;
  for (let i = 0; i < toks.length; i++) {
    if (claimed[i]) continue;
    if (COMPARE_WORDS.has(toks[i].raw.toLowerCase())) { compareAt = i; claim(i, i + 1); break; }
    const hit = COMPARE_PHRASES.find((w) => equalStems(toks, i, w.map(stem)));
    if (hit) { compareAt = i; claim(i, i + hit.length); break; }
  }

  // ── "by": what to group by, or what to rank by
  const groupSpans: Span[] = [];
  const rankSpans: Span[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (claimed[i]) continue;
    const by = BY_PHRASES.find((w) => equalStems(toks, i, w.map(stem)));
    if (!by) continue;
    const after = i + by.length;
    // by Region, Category and Segment
    let k = after;
    let took = 0;
    while (k < toks.length) {
      while (k < toks.length && (toks[k].s === "," || toks[k].s === "and" || toks[k].s === "then" || toks[k].s === "the")) k++;
      const span = fieldSpans.find((f) => f.start === k);
      if (span) {
        (span.field!.kind === "measure" ? rankSpans : groupSpans).push(span);
        took++;
        k = span.end;
        continue;
      }
      const grain = k < toks.length ? GRAIN_WORDS[toks[k].raw.toLowerCase()] ?? GRAIN_WORDS[toks[k].s] : undefined;
      if (grain && !claimed[k]) {
        const field = schema.fields.find((f) => f.grain === grain && f.kind !== "measure") ?? dateField;
        if (field) {
          const pseudo: Span = { start: k, end: k + 1, kind: "field", field };
          groupSpans.push(pseudo);
          claim(k, k + 1);
          took++;
          k++;
          continue;
        }
      }
      break;
    }
    if (took > 0) claim(i, after);
  }
  // ── highest / lowest / top N / bottom N
  let topSpan = -1;
  for (let i = 0; i < toks.length && topSpan < 0; i++) {
    const w = toks[i].raw.toLowerCase();
    if (!claimed[i] && (HIGH_WORDS.has(w) || LOW_WORDS.has(w))) topSpan = i;
  }
  let topN: QaTopN | undefined;
  let extremeAgg: AggFn | null = null;
  const dimensionSpans = fieldSpans.filter((s) => s.field!.kind !== "measure");
  if (topSpan >= 0) {
    const w = toks[topSpan].raw.toLowerCase();
    const direction: "top" | "bottom" = LOW_WORDS.has(w) ? "bottom" : "top";
    claim(topSpan, topSpan + 1);
    const nTok = toks[topSpan + 1];
    const hasN = !!nTok && nTok.num !== null && !claimed[topSpan + 1];
    if (hasN) claim(topSpan + 1, topSpan + 2);
    // the dimension ranked: the one after the word, the one the question asks "which ..." about before it, or the one grouped by
    const after = dimensionSpans.find((s) => s.start > topSpan && s.start - topSpan <= 5);
    const before = [...dimensionSpans].reverse().find((s) => s.end <= topSpan && toks.slice(s.end, topSpan).every((t) => FILLER.has(t.raw.toLowerCase()) || t.s === ","));
    const target = after ?? before ?? groupSpans[0];
    if (target) {
      const plural = /s$/i.test(toks[target.start]?.raw ?? "") && !/ss$/i.test(toks[target.start]?.raw ?? "");
      const n = hasN ? Math.max(1, Math.round(nTok!.num!)) : (w === "top" || w === "bottom") && plural ? 5 : 1;
      const measureSpan = rankSpans[0] ?? fieldSpans.find((s) => s.field!.kind === "measure" && !numberFilters.some((nf) => targetOf(nf, fieldSpans, toks) === s));
      const measure = measureSpan?.field ?? defaultMeasure(schema);
      if (measure) {
        topN = { n, direction, field: target.field!.id, measure: measure.id };
        if (!groupSpans.includes(target)) groupSpans.unshift(target);
        understood.push({ phrase: phrase(topSpan, hasN ? topSpan + 2 : topSpan + 1), meaning: `the ${direction === "top" ? "highest" : "lowest"} ${n} ${target.field!.name} by ${measure.name}` });
      }
    } else {
      extremeAgg = direction === "top" ? "max" : "min";
      understood.push({ phrase: phrase(topSpan, topSpan + 1), meaning: direction === "top" ? "the largest value" : "the smallest value" });
    }
  }

  // ── what to calculate
  const filterTargets = new Map<NumberFilter, Span | null>();
  for (const nf of numberFilters) filterTargets.set(nf, targetOf(nf, fieldSpans, toks));
  const filteredSpans = new Set([...filterTargets.values()].filter((s): s is Span => !!s));
  const measures: QaMeasure[] = [];
  const addMeasure = (m: QaMeasure) => { if (!measures.some((x) => x.field === m.field && x.agg === m.agg)) measures.push(m); };
  const aggBefore = (start: number): AggFn | null => {
    for (let k = start - 1; k >= Math.max(0, start - 4); k--) {
      if (aggAt.has(k)) return aggAt.get(k)!;
      if (!FILLER.has(toks[k].raw.toLowerCase()) && toks[k].s !== "," && !fieldSpans.some((s) => s.end === k + 1 && s.field!.kind !== "measure") && !(count && k >= count.at && k < count.end)) break;
    }
    return null;
  };
  const labelOf = (field: QaField, agg: AggFn): string => (agg === "sum" ? field.name : `${AGG_LABEL[agg] ?? agg} of ${field.name}`);

  let countedSpan: Span | null = null;
  if (count || distinctAt.size > 0) {
    const from = count ? count.end : Math.min(...distinctAt) + 1;
    const target = fieldSpans.find((s) => s.start >= from && s.start - from <= 3 && !filteredSpans.has(s));
    if (target) {
      countedSpan = target;
      if (target.field!.kind === "measure") addMeasure({ field: target.field!.id, agg: distinctAt.size > 0 ? "distinct" : "count", label: labelOf(target.field!, distinctAt.size > 0 ? "distinct" : "count") });
      else addMeasure({ field: target.field!.id, agg: "distinct", label: `Number of ${target.field!.name}` });
      understood.push({ phrase: phrase(count ? count.at : [...distinctAt][0], target.end), meaning: `the number of different ${target.field!.name}` });
    } else {
      addMeasure({ field: "*", agg: "count", label: "Number of rows" });
      understood.push({ phrase: phrase(count!.at, count!.end), meaning: "the number of rows" });
    }
  }
  for (const s of fieldSpans) {
    if (s.field!.kind !== "measure" || s === countedSpan || filteredSpans.has(s) || rankSpans.includes(s)) continue;
    const agg = extremeAgg ?? aggBefore(s.start) ?? s.field!.agg ?? "sum";
    addMeasure({ field: s.field!.id, agg, label: labelOf(s.field!, agg) });
    understood.push({ phrase: phrase(s.start, s.end), meaning: `${s.field!.name} (${AGG_LABEL[agg] ?? agg})` });
  }
  if (topN && !measures.some((m) => m.field === topN!.measure)) {
    const field = schema.fields.find((f) => f.id === topN!.measure)!;
    addMeasure({ field: field.id, agg: field.agg ?? "sum", label: labelOf(field, field.agg ?? "sum") });
  }

  // ── groups
  const groupBy: string[] = [];
  const addGroup = (field: QaField) => { if (!groupBy.includes(field.id)) groupBy.push(field.id); };
  for (const s of groupSpans) addGroup(s.field!);
  let compare: QaQuery["compare"];
  const usedValueSpans = new Set<Span>();
  if (compareAt >= 0 && valueSpans.length >= 2) {
    const left = [...valueSpans].reverse().find((s) => s.end <= compareAt) ?? valueSpans[0];
    const field = left.field!;
    const members = valueSpans.filter((s) => s.field === field);
    compare = { field: field.id, values: members.map((s) => s.value!) };
    members.forEach((s) => usedValueSpans.add(s));
    addGroup(field);
    filters.push({ id: makeId(), field: field.id, fieldType: "dimension", op: "in", values: compare.values, scope: "visual" });
    understood.push({ phrase: phrase(compareAt, compareAt + 1), meaning: `compare ${compare.values.join(" with ")}` });
  }

  // ── value filters, with their negation
  const byField = new Map<QaField, Span[]>();
  for (const s of valueSpans) {
    if (usedValueSpans.has(s)) continue;
    byField.set(s.field!, [...(byField.get(s.field!) ?? []), s]);
  }
  for (const [field, list] of byField) {
    const first = list[0];
    let negated = false;
    for (let k = first.start - 1; k >= Math.max(0, first.start - 3); k--) {
      if (NEGATION.has(toks[k].raw.toLowerCase()) || NEGATION.has(toks[k].s)) { negated = true; claim(k, k + 1); break; }
      if (!FILLER.has(toks[k].raw.toLowerCase()) && toks[k].s !== "than") break;
    }
    filters.push({ id: makeId(), field: field.id, fieldType: "dimension", op: negated ? "not_in" : "in", values: list.map((s) => s.value!), scope: "visual" });
    const others = (list[0].alts ?? []).filter((f) => f !== field).map((f) => f.name);
    understood.push({ phrase: list.map((s) => phrase(s.start, s.end)).join(" and "), meaning: `${field.name} ${negated ? "is not" : "is"} ${list.map((s) => s.value).join(" or ")}${others.length > 0 ? ` (also a value of ${others.join(", ")}: name the field to choose)` : ""}` });
  }

  // ── numbers
  let implicitGroup: QaField | null = null;
  for (const nf of numberFilters) {
    const span = filterTargets.get(nf);
    const field = span?.field ?? measures.map((m) => schema.fields.find((f) => f.id === m.field)).find((f): f is QaField => !!f && f.kind === "measure") ?? defaultMeasure(schema);
    if (!field) continue;
    const op = nf.op;
    filters.push({
      id: makeId(), field: field.id, fieldType: field.kind === "measure" ? "measure" : "dimension", op, numValue: nf.a, ...(op === "between" ? { numValue2: nf.b ?? nf.a } : {}), scope: "visual",
    });
    understood.push({ phrase: phrase(nf.at, nf.end), meaning: `${field.name} ${op === "between" ? (nf.b === nf.a ? `= ${nf.a}` : `from ${nf.a} to ${nf.b}`) : `${OP_SYMBOL[op]} ${nf.a}`}` });
    // "customers with sales over 1000": the customers whose sales add up to over 1000
    if (field.kind === "measure" && span && measures.length === 0 && groupBy.length === 0) {
      const noun = dimensionSpans.find((s) => !usedValueSpans.has(s));
      if (noun) implicitGroup = noun.field!;
    }
  }
  if (implicitGroup) {
    addGroup(implicitGroup);
    for (const nf of numberFilters) {
      const span = filterTargets.get(nf);
      if (span?.field!.kind === "measure") addMeasure({ field: span.field!.id, agg: span.field!.agg ?? "sum", label: labelOf(span.field!, span.field!.agg ?? "sum") });
    }
  }
  // a noun for rows with a condition and no measure: how many of them
  if (measures.length === 0 && !implicitGroup) {
    const noun = dimensionSpans.find((s) => !groupSpans.includes(s) && s.field!.kind === "dimension");
    if (noun && (filters.length > 0 || timeHits.length > 0) && numberFilters.length > 0) {
      addMeasure({ field: noun.field!.id, agg: "distinct", label: `Number of ${noun.field!.name}` });
      understood.push({ phrase: phrase(noun.start, noun.end), meaning: `the number of different ${noun.field!.name}` });
    }
  }

  // ── time
  for (const hit of timeHits) {
    const f = timeFilter(hit.spec, dateField, monthField, makeId);
    if (f) {
      filters.push(f);
      const field = schema.fields.find((x) => x.id === f.field)!;
      understood.push({ phrase: hit.phrase, meaning: `${field.name} ${hit.spec.type === "relative" ? `in ${describeRelative(hit.spec.relative)}` : hit.spec.type === "since" ? `since ${dayText(hit.spec.from)}` : `from ${dayText(hit.spec.from)} to ${dayText(hit.spec.to)}`}` });
    } else {
      understood.push({ phrase: hit.phrase, meaning: "a time (this data has no date field to apply it to)" });
    }
  }

  // ── explicit field mentions that are not used for anything yet are understood too
  for (const s of dimensionSpans) {
    if (groupBy.includes(s.field!.id) && groupSpans.includes(s)) understood.push({ phrase: phrase(s.start, s.end), meaning: `by ${s.field!.name}` });
  }

  // ── nothing asked to calculate: a comparison or a filter on its own asks for the default measure
  if (measures.length === 0) {
    const fallback = defaultMeasure(schema);
    const something = filters.length > 0 || groupBy.length > 0 || topN;
    if (fallback && something) {
      addMeasure({ field: fallback.id, agg: extremeAgg ?? fallback.agg ?? "sum", label: labelOf(fallback, fallback.agg ?? "sum") });
      understood.push({ phrase: "", meaning: `no number named: ${fallback.name} (the default)` });
    }
  }

  const unresolved = toks
    .map((t, i) => ({ t, i }))
    .filter(({ t, i }) => !claimed[i] && !FILLER.has(t.raw.toLowerCase()) && t.s !== "," && t.num === null && !GRAIN_WORDS[t.raw.toLowerCase()])
    .map(({ t }) => t.raw);

  if (measures.length === 0) {
    return { ok: false, reason: "I could not tell what to calculate: name a number such as total sales, or ask how many.", understood, unresolved, didYouMean: nearestFields(unresolved, schema) };
  }
  const query: QaQuery = { question, measures, groupBy, filters, topN, compare, understood: understood.filter((u) => u.meaning), unresolved, didYouMean: nearestFields(unresolved, schema) };
  if (topN) {
    query.filters.push({ id: makeId(), field: topN.field, fieldType: "dimension", op: "top_n", topN: topN.n, topNMeasure: topN.measure, topNDirection: topN.direction, scope: "visual" });
  }
  return { ok: true, query };
}

const AGG_LABEL: Partial<Record<AggFn, string>> = { sum: "total", avg: "average", count: "count", distinct: "number of different", min: "smallest", max: "largest", median: "median" };
const OP_SYMBOL: Record<"gt" | "gte" | "lt" | "lte" | "between", string> = { gt: ">", gte: "≥", lt: "<", lte: "≤", between: "=" };

function describeCondition(schema: QaSchema, c: QaTerm["conditions"][number]): string {
  const name = schema.fields.find((f) => f.id === c.field)?.name ?? c.field;
  if (c.op === "in" || c.op === "not_in") return `${name} ${c.op === "in" ? "is" : "is not"} ${(c.values ?? []).join(" or ")}`;
  if (c.op === "between") return `${name} from ${c.numValue} to ${c.numValue2}`;
  return `${name} ${OP_SYMBOL[c.op as "gt"] ?? c.op} ${c.numValue}`;
}

/** The field a number condition is about: the field named just before it (skipping small words), when there is one. */
function targetOf(nf: { at: number }, fieldSpans: Span[], toks: Tok[]): Span | null {
  for (let k = nf.at - 1; k >= Math.max(0, nf.at - 4); k--) {
    const span = fieldSpans.find((s) => s.end === k + 1);
    if (span) return span;
    if (!FILLER.has(toks[k].raw.toLowerCase()) && toks[k].s !== ",") return null;
  }
  return null;
}

function timeFilter(spec: TimeSpec, date: QaField | undefined, month: QaField | undefined, makeId: () => string): FilterCondition | null {
  if (date) {
    if (spec.type === "relative") return { id: makeId(), field: date.id, fieldType: "dimension", op: "relative_date", relative: spec.relative, scope: "visual" };
    return { id: makeId(), field: date.id, fieldType: "dimension", op: "date_range", numValue: spec.from, numValue2: spec.type === "since" ? FAR : spec.to, scope: "visual" };
  }
  if (month && spec.type !== "relative") {
    const values = monthStrings(month, spec.from, spec.type === "since" ? FAR : spec.to);
    return { id: makeId(), field: month.id, fieldType: "dimension", op: "in", values, scope: "visual" };
  }
  return null;
}

/** Fields whose names are close to words of the question that were not understood (a typo, a name not known). */
export function nearestFields(words: readonly string[], schema: QaSchema): string[] {
  const out = new Set<string>();
  for (const w of words) {
    const word = stem(w);
    if (word.length < 3) continue;
    for (const f of schema.fields) {
      const names = fieldPhrases(f).map((p) => p.stems.join(" "));
      if (names.some((n) => editDistance(word, n) <= Math.max(1, Math.floor(n.length / 3)) || (n.startsWith(word) && word.length >= 3))) out.add(f.name);
    }
    for (const g of Object.keys(GRAIN_WORDS)) if (g !== word && editDistance(word, g) <= 2 && word.length >= 4) out.add(g);
  }
  return [...out].slice(0, 5);
}

export { editDistance };
