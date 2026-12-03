// Near duplicates across parts (M8, §4.2 S2): rows that are the same once the differences nobody means are folded away (case, spaces, the sixth digit, the time of day), and texts that are
// the same but for a few words (MinHash on the words to find the candidates, the cosine of their word counts to confirm them). Exact copies are S1's; these are what S1 cannot see.

import { isMissing, keyOf, rowsOf, type ScanContext } from "../context";
import { plural, sampleOf, share } from "../stats";
import type { IntegrityLimits } from "../types";
import type { Found } from "./split";

/** One value with what nobody means folded away. */
export function normalise(value: unknown): string {
  if (isMissing(value)) return "∅";
  if (typeof value === "number") return Number.isFinite(value) ? String(Number(value.toPrecision(6))) : String(value);
  const text = String(value).trim();
  if (/^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(text)) return String(Number(Number(text).toPrecision(6)));
  const day = /^(\d{4}-\d{2}-\d{2})[T ]\d{2}:\d{2}/.exec(text);
  if (day) return day[1];
  return text.toLowerCase().replace(/\s+/g, " ");
}

// ── MinHash on word shingles ───────────────────────────────────────────────────────────────────

const PERMUTATIONS = 64;
const BANDS = 16; // 16 bands of 4: two texts with a Jaccard overlap of 0.8 share a band with probability about 0.99
const ROWS_PER_BAND = PERMUTATIONS / BANDS;

function fnv(text: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The set of k-word shingles of a text (the words, when there are fewer than k). The default is the words themselves: a text with one word changed keeps nearly all of them, where
 *  every longer shingle that touches the change is lost. */
export function shingles(text: string, k = 1): Set<string> {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  if (words.length === 0) return out;
  if (words.length <= k) return out.add(words.join(" "));
  for (let i = 0; i + k <= words.length; i++) out.add(words.slice(i, i + k).join(" "));
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  for (const item of small) if (large.has(item)) both++;
  return both / (a.size + b.size - both);
}

function signature(set: Set<string>): number[] {
  const out = new Array<number>(PERMUTATIONS).fill(0xffffffff);
  for (const item of set) {
    for (let p = 0; p < PERMUTATIONS; p++) {
      const h = fnv(item, p * 0x9e3779b1);
      if (h < out[p]) out[p] = h;
    }
  }
  return out;
}

/** Two texts are near copies when the cosine of their word counts is at least this. One word changed in twenty is 0.95. */
export const NEAR_TEXT_THRESHOLD = 0.9;
const MIN_WORDS = 5;

function counts(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const word of text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean)) out.set(word, (out.get(word) ?? 0) + 1);
  return out;
}

export function countCosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [word, n] of a) {
    na += n * n;
    const m = b.get(word);
    if (m) dot += n * m;
  }
  for (const n of b.values()) nb += n * n;
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

/** Pairs (training row, held-out row) whose texts are near copies: candidates by banding the MinHash signatures of their words, confirmed by the cosine of the word counts. */
export function similarTexts(train: { row: number; text: string }[], held: { row: number; text: string }[], threshold = NEAR_TEXT_THRESHOLD): { train: number; held: number; overlap: number }[] {
  const sets = new Map<number, Map<string, number>>();
  const buckets = new Map<string, number[]>();
  for (const { row, text } of train) {
    const set = shingles(text);
    if (set.size < MIN_WORDS) continue;
    sets.set(row, counts(text));
    const sig = signature(set);
    for (let b = 0; b < BANDS; b++) {
      const key = `${b}:${sig.slice(b * ROWS_PER_BAND, (b + 1) * ROWS_PER_BAND).join(",")}`;
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, (bucket = []));
      bucket.push(row);
    }
  }
  const found: { train: number; held: number; overlap: number }[] = [];
  for (const { row, text } of held) {
    const set = shingles(text);
    if (set.size < MIN_WORDS) continue;
    const mine = counts(text);
    const sig = signature(set);
    const candidates = new Set<number>();
    for (let b = 0; b < BANDS; b++) for (const other of buckets.get(`${b}:${sig.slice(b * ROWS_PER_BAND, (b + 1) * ROWS_PER_BAND).join(",")}`) ?? []) candidates.add(other);
    let best: { train: number; overlap: number } | null = null;
    for (const other of candidates) {
      const overlap = countCosine(mine, sets.get(other)!);
      if (overlap >= threshold && (!best || overlap > best.overlap)) best = { train: other, overlap };
    }
    if (best) found.push({ train: best.train, held: row, overlap: best.overlap });
  }
  return found;
}

/** S2: held-out rows that are near copies of training rows, in their features or in a text column. */
export function nearDuplicates(context: ScanContext, limits: IntegrityLimits): { findings: Found[]; note: string | null } {
  const train = rowsOf(context, "train");
  const held = rowsOf(context, "validation", "test");
  if (train.length === 0 || held.length === 0 || context.keyFeatures.length === 0) return { findings: [], note: null };
  const exact = (row: number) => context.keyFeatures.map((name) => keyOf(context.columns.get(name)![row])).join("\u0001");
  const folded = (row: number) => context.keyFeatures.map((name) => normalise(context.columns.get(name)![row])).join("\u0001");

  const exactInTrain = new Set(train.map(exact));
  const foldedInTrain = new Map<string, number>();
  for (const row of train) if (!foldedInTrain.has(folded(row))) foldedInTrain.set(folded(row), row);
  const affected: number[] = [];
  const pairs: [number, number][] = [];
  for (const row of held) {
    if (exactInTrain.has(exact(row))) continue; // S1's
    const match = foldedInTrain.get(folded(row));
    if (match === undefined) continue;
    affected.push(row);
    if (pairs.length < limits.evidence) pairs.push([match, row]);
  }

  const textColumns = context.features.filter((name) => context.kinds.get(name) === "text").slice(0, 2);
  const textHits: { train: number; held: number; overlap: number }[] = [];
  let note: string | null = null;
  for (const name of textColumns) {
    const values = context.columns.get(name)!;
    const trainRows = train.filter((row) => !isMissing(values[row])).map((row) => ({ row, text: String(values[row]) }));
    const heldRows = held.filter((row) => !isMissing(values[row]) && !affected.includes(row)).map((row) => ({ row, text: String(values[row]) }));
    const cap = limits.leakageRows;
    if (trainRows.length > cap) note = `S2 looked at ${cap.toLocaleString("en-US")} of ${trainRows.length.toLocaleString("en-US")} training texts`;
    for (const hit of similarTexts(sampleOf(trainRows, cap), heldRows)) {
      // two identical texts are S1's when the row is the same everywhere; here the texts match but something else differs
      if (textHits.some((h) => h.held === hit.held)) continue;
      textHits.push(hit);
    }
  }
  const all = [...new Set([...affected, ...textHits.map((h) => h.held)])];
  if (all.length === 0) return { findings: [], note };
  for (const hit of textHits) if (pairs.length < limits.evidence) pairs.push([hit.train, hit.held]);
  const fraction = share(all.length, held.length);
  return {
    note,
    findings: [
      {
        id: "S2:near",
        check: "S2",
        category: "split",
        severity: all.length >= 10 || fraction >= 0.01 ? "blocking" : "warning",
        title: `${plural(all.length, "held-out row")} ${all.length === 1 ? "is" : "are"} near copies of training rows${textHits.length ? ` (${plural(textHits.length, "text")} that differ by a few words)` : ""}`,
        why: "A row that differs from a training row only by case, spacing, rounding or a few words is the same example to a model. Scored on it, the model is scored on what it has seen.",
        measure: { affectedRows: all.length, share: fraction },
        evidence: { rows: all.slice(0, limits.evidence), pairs, limit: limits.evidence },
        fixes: [{ kind: "remove-rows", label: "Remove the near copies from the held-out part", part: context.part[all[0]] ?? "test", rows: all }, { kind: "review", label: "Look at the pairs" }],
      },
    ],
  };
}
