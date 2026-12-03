import { z } from "zod";
import type { EvidenceRef, PaperExtraction, ReportedExtraction } from "../types";
import { AIError } from "@/lib/ai/errors";
export const chunkSchema = z.object({ documentId: z.string().max(160), documentHash: z.string().regex(/^[a-f0-9]{64}$/), page: z.number().int().positive().max(200), blockId: z.string().max(160), start: z.number().int().nonnegative(), text: z.string().min(1).max(20000), method: z.enum(['text', 'manual', 'ocr', 'vision']).default('text'), at: z.tuple([z.number(), z.number()]).optional() }).strict();
export type SourceChunk = z.infer<typeof chunkSchema>;
/** Derive offsets from a unique exact quote; provider character arithmetic is not evidence. */
function aligner(chunks: SourceChunk[]) {
  return (ref: EvidenceRef) => {
    const matches = chunks.filter(chunk => chunk.documentId === ref.documentId && chunk.documentHash === ref.documentHash && chunk.page === ref.page && chunk.blockId === ref.blockId && chunk.method === ref.method);
    if (matches.some(chunk => ref.start >= chunk.start && ref.end <= chunk.start + chunk.text.length && ref.end > ref.start && chunk.text.slice(ref.start - chunk.start, ref.end - chunk.start) === ref.quote)) return;
    const positions: number[] = [];
    for (const chunk of matches) {
      for (let position = chunk.text.indexOf(ref.quote); position !== -1; position = chunk.text.indexOf(ref.quote, position + 1)) positions.push(chunk.start + position);
    }
    const unique = [...new Set(positions)];
    if (unique.length === 1) { ref.start = unique[0]; ref.end = ref.start + ref.quote.length; }
  };
}
// What the model is shown and asked for. A PDF's blocks are its lines, so a paper is thousands of very short blocks: sending each with its document id, hash and offsets (and again as a
// copyable template) made a request many times the size of the text in it. The model is shown the lines page by page and answers with { blockId, quote }; the address is put back here,
// from the source itself, and then verified exactly as before.

/** The source as the model sees it: page by page, one [blockId, text] pair for each line. */
export function modelSource(chunks: SourceChunk[]) {
  const pages: { page: number; method: SourceChunk["method"]; lines: [string, string][] }[] = [];
  for (const chunk of chunks) {
    const last = pages[pages.length - 1];
    if (last && last.page === chunk.page && last.method === chunk.method) last.lines.push([chunk.blockId, chunk.text]);
    else pages.push({ page: chunk.page, method: chunk.method, lines: [[chunk.blockId, chunk.text]] });
  }
  return pages;
}

/** A provider schema with every evidence reference reduced to what the model has to say. */
export function compactEvidenceSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(compactEvidenceSchema);
  if (!schema || typeof schema !== "object") return schema;
  const properties = (schema as { properties?: Record<string, unknown> }).properties;
  if (properties && "blockId" in properties && "quote" in properties && "documentHash" in properties) {
    return { type: "object", properties: { blockId: { type: "string" }, quote: { type: "string", maxLength: 500 } }, required: ["blockId", "quote"], additionalProperties: false };
  }
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, compactEvidenceSchema(value)]));
}

type Loose = Record<string, unknown>;

/**
 * Only what a stage was asked for is kept, as its instructions say. A small model also fills the other stages' fields (operations while listing experiments, say), and those would
 * be checked, failing the whole stage on text it should not have quoted, and merged into the specification.
 */
export function keepToStage(stage: string, data: unknown): unknown {
  if (!data || typeof data !== "object" || stage === "results") return data;
  const out: Loose = { ...(data as Loose) };
  if (stage === "inventory" || stage === "data") out.experiments = (Array.isArray(out.experiments) ? out.experiments : []).map((e) => (e && typeof e === "object" ? { ...(e as Loose), operations: [] } : e));
  if (stage === "training" || stage === "figures") out.experiments = [];
  if (stage === "inventory" || stage === "architecture" || stage === "figures") out.facts = [];
  if (stage !== "figures") out.figures = [];
  return out;
}
const isRef = (value: unknown): value is Loose => !!value && typeof value === "object" && typeof (value as Loose).blockId === "string" && typeof (value as Loose).quote === "string";
/** The most lines one quote may run over: as many references as the strictest evidence list takes. */
const MAX_LINES = 5;

function addressed(chunk: SourceChunk, from: number, quote: string): EvidenceRef {
  return { documentId: chunk.documentId, documentHash: chunk.documentHash, page: chunk.page, blockId: chunk.blockId, method: chunk.method, start: chunk.start + from, end: chunk.start + from + quote.length, quote };
}

/**
 * A quote found across neighbouring lines, or with other spacing than the source's: one exact reference per line, or null. Runs of white space count as one space, and a word
 * split by a hyphen at the end of a line may be read either way; every reference returned is a substring of the source as it stands, never of the model's wording.
 */
function acrossLines(quote: string, lines: SourceChunk[], mustTouch: SourceChunk | null): EvidenceRef[] | null {
  const wanted = quote.replace(/\s+/g, " ").trim();
  if (!wanted) return null;
  for (const dehyphenate of [false, true]) {
    let joined = "";
    const from: { line: number; at: number }[] = [];
    lines.forEach((chunk, line) => {
      if (joined && !joined.endsWith(" ")) {
        const hyphenated = joined.endsWith("-");
        if (hyphenated && dehyphenate) {
          joined = joined.slice(0, -1);
          from.pop();
        } else if (!hyphenated) {
          joined += " ";
          from.push({ line: -1, at: -1 });
        }
      }
      for (let at = 0; at < chunk.text.length; at++) {
        const space = /\s/.test(chunk.text[at]);
        if (space && (!joined || joined.endsWith(" "))) continue;
        joined += space ? " " : chunk.text[at];
        from.push({ line, at });
      }
    });
    const found = joined.indexOf(wanted);
    if (found === -1 || joined.indexOf(wanted, found + 1) !== -1) continue;
    const spans = new Map<number, [number, number]>();
    for (const { line, at } of from.slice(found, found + wanted.length)) {
      if (line < 0) continue;
      const span = spans.get(line);
      spans.set(line, span ? [span[0], at + 1] : [at, at + 1]);
    }
    if (spans.size > MAX_LINES || (mustTouch && ![...spans.keys()].some((line) => lines[line] === mustTouch))) continue;
    const refs = [...spans].flatMap(([line, [start, end]]) => {
      const text = lines[line].text.slice(start, end).trim();
      return text ? [addressed(lines[line], lines[line].text.indexOf(text, start), text)] : [];
    });
    if (refs.length) return refs;
  }
  return null;
}

/** The full references one { blockId, quote } stands for. A reference that came with its own address is left exactly as it is. */
function completeRef(ref: Loose, chunks: SourceChunk[]): unknown[] {
  if (ref.documentId !== undefined) return [ref];
  const quote = String(ref.quote);
  const named = chunks.filter((chunk) => chunk.blockId === ref.blockId);
  for (const chunk of named) {
    const at = chunk.text.indexOf(quote);
    if (quote && at !== -1) return [addressed(chunk, at, quote)];
  }
  // The sentence may run over the lines around the one named.
  for (const chunk of named) {
    const index = chunks.indexOf(chunk);
    const near = chunks.slice(Math.max(0, index - MAX_LINES + 1), index + MAX_LINES).filter((other) => other.documentId === chunk.documentId && other.page === chunk.page);
    const spanned = acrossLines(quote, near, chunk);
    if (spanned) return spanned;
  }
  // The wrong line named: taken only when the words are in exactly one place in all that was sent.
  const holders = chunks.filter((chunk) => quote && chunk.text.includes(quote));
  if (holders.length === 1 && holders[0].text.indexOf(quote) === holders[0].text.lastIndexOf(quote)) return [addressed(holders[0], holders[0].text.indexOf(quote), quote)];
  const anywhere = acrossLines(quote, chunks, null);
  if (anywhere) return anywhere;
  // Not in the source. Given an address with an empty span, so that it is refused as evidence rather than as a malformed answer.
  const chunk = named[0] ?? chunks[0];
  return [{ documentId: chunk.documentId, documentHash: chunk.documentHash, page: chunk.page, blockId: String(ref.blockId) || chunk.blockId, method: chunk.method, start: 0, end: 0, quote: quote || "?" }];
}

/** The model's answer with every { blockId, quote } turned into the full evidence references the schema keeps. */
export function completeEvidence(data: unknown, chunks: SourceChunk[]): unknown {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      if (!node.some(isRef)) return node.map(walk);
      const refs = node.flatMap((item) => (isRef(item) ? completeRef(item, chunks) : [walk(item)]));
      // A quote split over lines may make a list longer than the model's; never longer than the shortest list the schema takes.
      return refs.slice(0, Math.max(node.length, MAX_LINES));
    }
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]));
    return node;
  };
  return walk(data);
}
export function alignReportedEvidence(data: ReportedExtraction, chunks: SourceChunk[]): ReportedExtraction {
  const result = structuredClone(data);
  const align = aligner(chunks);
  result.results.forEach(item => item.evidence.forEach(align));
  return result;
}
export function validateReportedEvidence(data: ReportedExtraction, chunks: SourceChunk[]): void {
  for (const item of data.results) item.evidence.forEach(ref => verifyEvidence(ref, chunks));
}
export function alignExtractionEvidence(data: PaperExtraction, chunks: SourceChunk[]): PaperExtraction {
  const result = structuredClone(data);
  const align = aligner(chunks);
  result.facts.forEach(fact => fact.evidence.forEach(align));
  result.experiments.forEach(exp => exp.operations.forEach(op => op.evidence.forEach(align)));
  result.figures.forEach(figure => { figure.evidence.forEach(align); figure.reported.forEach(value => value.evidence.forEach(align)); });
  return result;
}
export function verifyEvidence(ref: EvidenceRef, chunks: SourceChunk[]): void {
  const chunk = chunks.find(c => c.documentId === ref.documentId && c.documentHash === ref.documentHash && c.page === ref.page && c.blockId === ref.blockId && ref.start >= c.start && ref.end <= c.start + c.text.length);
  if (!chunk || ref.method !== chunk.method || ref.end <= ref.start || chunk.text.slice(ref.start - chunk.start, ref.end - chunk.start) !== ref.quote) throw new AIError("EVIDENCE_INVALID", `A reported fact has an invalid source quote/address at page ${ref.page}, block ${ref.blockId}. Copy the words exactly from one source line and give that line's blockId.`);
}
export function validateExtractionEvidence(data: PaperExtraction, chunks: SourceChunk[]): void {
  for (const fact of data.facts) fact.evidence.forEach(ref => verifyEvidence(ref, chunks));
  for (const exp of data.experiments) for (const op of exp.operations) {
    if (!op.evidence.length) throw new AIError("EVIDENCE_INVALID", "A model operation lacks source evidence.");
    op.evidence.forEach(ref => verifyEvidence(ref, chunks));
  }
  for (const figure of data.figures) { if (!figure.evidence.length) throw new AIError("EVIDENCE_INVALID", "A paper figure lacks source evidence."); figure.evidence.forEach(ref => verifyEvidence(ref, chunks)); figure.reported.forEach(value => value.evidence.forEach(ref => verifyEvidence(ref, chunks))); }
}
