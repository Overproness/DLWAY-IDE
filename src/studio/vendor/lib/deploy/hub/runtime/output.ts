// What a transformers.js pipeline answers, turned into the forms the page shows. Every pipeline answers in its own shape (an array of labels and scores, an
// object with parallel arrays, a list of generated chats); this reads each and gives one of the page's few forms. Pure, so it is tested on the shapes the library
// is documented to give, and a shape it does not know is an error with the shape in it, not a blank result.

import type { Box, EntitySpan, HubOutput, Score } from "./protocol";

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function shape(value: unknown): string {
  try {
    return JSON.stringify(value)?.slice(0, 120) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Labels and scores, most likely first. Reads `[{label, score}]`, a batch of one of those, and `{labels: [], scores: []}`; fill-mask's `{token_str}` as well. */
export function toScores(raw: unknown): Score[] {
  const list = Array.isArray(raw) && raw.length === 1 && Array.isArray(raw[0]) ? raw[0] : raw;
  if (Array.isArray(list)) {
    const items = list.flatMap((item): Score[] => {
      if (!isRecord(item)) return [];
      const label = typeof item.label === "string" ? item.label : typeof item.token_str === "string" ? item.token_str.trim() : null;
      const score = num(item.score);
      return label !== null && score !== null ? [{ label, score }] : [];
    });
    if (items.length > 0 || list.length === 0) return items.sort((a, b) => b.score - a.score);
  }
  if (isRecord(raw) && Array.isArray(raw.labels) && Array.isArray(raw.scores)) {
    const scores = raw.scores as unknown[];
    const items = raw.labels.flatMap((label, i): Score[] => {
      const score = num(scores[i]);
      return typeof label === "string" && score !== null ? [{ label, score }] : [];
    });
    return items.sort((a, b) => b.score - a.score);
  }
  throw new Error(`The model answered in a form the page does not know (${shape(raw)}).`);
}

/** Text with the leading marks a tokenizer puts on a word piece taken off, for finding the piece in the original. */
function plainPiece(word: string): string {
  return word.replace(/^[▁Ġ]+/, "").replace(/(^|\s)##/g, "$1").replace(/\s+/g, " ").trim();
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a piece of text is in another, ignoring case and how much space separates its words, from `from` on. -1 when it is not there. */
export function findPiece(text: string, piece: string, from: number): { start: number; end: number } | null {
  const words = piece.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const pattern = new RegExp(words.map(escapeRegExp).join("\\s*"), "iu");
  const match = pattern.exec(text.slice(from));
  return match ? { start: from + match.index, end: from + match.index + match[0].length } : null;
}

/**
 * The entities of a token-classification answer as spans of the original text. The library gives character offsets for some models and only the words for others, so
 * a span without offsets is found by looking for its words in order. An entity that cannot be placed is left out: showing it in the wrong place would be worse.
 */
export function entitySpans(text: string, raw: unknown): EntitySpan[] {
  const list = Array.isArray(raw) && raw.length === 1 && Array.isArray(raw[0]) ? raw[0] : raw;
  if (!Array.isArray(list)) throw new Error(`The model answered in a form the page does not know (${shape(raw)}).`);
  const spans: EntitySpan[] = [];
  let cursor = 0;
  for (const item of list) {
    if (!isRecord(item)) continue;
    const label = typeof item.entity_group === "string" ? item.entity_group : typeof item.entity === "string" ? item.entity.replace(/^[BIES]-/, "") : null;
    const score = num(item.score);
    if (label === null || label === "O" || score === null) continue;
    const start = num(item.start);
    const end = num(item.end);
    if (start !== null && end !== null && end > start && end <= text.length) {
      spans.push({ start, end, label, score });
      cursor = end;
      continue;
    }
    if (typeof item.word !== "string") continue;
    const found = findPiece(text, plainPiece(item.word), cursor);
    if (found) {
      spans.push({ ...found, label, score });
      cursor = found.end;
    }
  }
  // Spans that overlap one that came before are dropped: a name cannot be two things in the same place.
  let edge = 0;
  const kept = spans
    .sort((a, b) => a.start - b.start)
    .filter((span) => {
      if (span.start < edge) return false;
      edge = span.end;
      return true;
    });
  // Pieces of a word that the library grouped apart ("Hu" and "gging Face") are one name again: spans of one kind with nothing between them.
  const merged: EntitySpan[] = [];
  for (const span of kept) {
    const last = merged[merged.length - 1];
    if (last && last.label === span.label && last.end === span.start) merged[merged.length - 1] = { start: last.start, end: span.end, label: span.label, score: Math.min(last.score, span.score) };
    else merged.push(span);
  }
  return merged;
}

export interface Segment {
  text: string;
  span?: EntitySpan;
}

/** The text cut into plain stretches and marked ones, in order, so a page can draw the marks without parsing anything. */
export function segments(text: string, spans: EntitySpan[]): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at) out.push({ text: text.slice(at, span.start) });
    out.push({ text: text.slice(span.start, span.end), span });
    at = span.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** The answer of a question-answering pipeline, with where it is in the passage. */
export function answerFrom(context: string, raw: unknown): Extract<HubOutput, { kind: "answer" }> {
  const item = Array.isArray(raw) ? raw[0] : raw;
  if (!isRecord(item) || typeof item.answer !== "string") throw new Error(`The model answered in a form the page does not know (${shape(raw)}).`);
  const given = num(item.start);
  const givenEnd = num(item.end);
  const trimmed = item.answer.trim();
  let start = -1;
  let end = -1;
  if (given !== null && givenEnd !== null && context.slice(given, givenEnd).trim() === trimmed) [start, end] = [given, givenEnd];
  else if (trimmed) {
    const found = findPiece(context, trimmed, 0);
    if (found) [start, end] = [found.start, found.end];
  }
  return { kind: "answer", answer: trimmed, score: num(item.score) ?? 0, context, start, end };
}

/** The text a generation pipeline wrote: `[{generated_text}]`, or the last message of a chat. */
export function generatedText(raw: unknown, key = "generated_text"): string {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (isRecord(first)) {
    const value = first[key];
    if (typeof value === "string") return value.trim();
    if (Array.isArray(value)) {
      const last = value[value.length - 1];
      if (isRecord(last) && typeof last.content === "string") return last.content.trim();
    }
  }
  throw new Error(`The model answered in a form the page does not know (${shape(raw)}).`);
}

/** Boxes of an object-detection answer, as fractions of the picture. */
export function boxesFrom(raw: unknown): Box[] {
  const list = Array.isArray(raw) && raw.length === 1 && Array.isArray(raw[0]) ? raw[0] : raw;
  if (!Array.isArray(list)) throw new Error(`The model answered in a form the page does not know (${shape(raw)}).`);
  return list
    .flatMap((item): Box[] => {
      if (!isRecord(item) || !isRecord(item.box) || typeof item.label !== "string") return [];
      const { xmin, ymin, xmax, ymax } = item.box as Record<string, unknown>;
      const score = num(item.score);
      if (score === null || num(xmin) === null || num(ymin) === null || num(xmax) === null || num(ymax) === null) return [];
      const clamp = (v: number) => Math.max(0, Math.min(1, v));
      return [{ label: item.label, score, box: { xmin: clamp(xmin as number), ymin: clamp(ymin as number), xmax: clamp(xmax as number), ymax: clamp(ymax as number) } }];
    })
    .sort((a, b) => b.score - a.score);
}

/** What a speech pipeline wrote, with its timestamps when it was asked for them. */
export function transcriptFrom(raw: unknown): Extract<HubOutput, { kind: "transcript" }> {
  const item = Array.isArray(raw) ? raw[0] : raw;
  if (!isRecord(item) || typeof item.text !== "string") throw new Error(`The model answered in a form the page does not know (${shape(raw)}).`);
  const chunks = Array.isArray(item.chunks)
    ? item.chunks.flatMap((chunk) => {
        if (!isRecord(chunk) || typeof chunk.text !== "string") return [];
        const stamp = Array.isArray(chunk.timestamp) ? chunk.timestamp : [];
        return [{ text: chunk.text, start: num(stamp[0]), end: num(stamp[1]) }];
      })
    : [];
  return { kind: "transcript", text: item.text.trim(), chunks };
}

/** Seconds as m:ss.s. */
export function clock(seconds: number | null): string {
  if (seconds === null) return "";
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(1).padStart(4, "0")}`;
}
