import type { PaperDocument, PaperPage } from "../types";
import type { SourceChunk } from "./evidence";
/** Where a block's text came from: what produced the block, else the kind of source it is in. */
export function chunkMethod(document: PaperDocument, block: PaperPage["blocks"][number]): SourceChunk["method"] {
  return block.origin ?? (document.source === 'manual' ? 'manual' : 'text');
}
export function documentChunks(document: PaperDocument, pages: PaperPage[]): SourceChunk[] {
  return pages.flatMap(page => page.blocks.flatMap(block => {
    const chunks: SourceChunk[] = [];
    // Where the block sits on the page (left, baseline), so that the cells of a table row can be put back together.
    const at: [number, number] | undefined = block.bbox ? [Math.round(block.bbox[0]), Math.round(block.bbox[1] + block.bbox[3])] : undefined;
    for (let start = 0; start < block.text.length; start += 12000) chunks.push({ documentId: document.id, documentHash: document.hash, page: page.page, blockId: block.id, start, text: block.text.slice(start, start + 12000), method: chunkMethod(document, block), ...(at ? { at } : {}) });
    return chunks;
  }));
}
export const EXTRACTION_STAGES = ["inventory", "architecture", "training", "data", "figures", "results"] as const;
/** A request takes at most this many characters of source and this many blocks; a page of table rows reaches the second long before the first. */
export function chunkBatches(chunks: SourceChunk[], maxCharacters = 16000, maxChunks = 500): SourceChunk[][] {
  const batches: SourceChunk[][] = []; let batch: SourceChunk[] = [], size = 0;
  for (const chunk of chunks) { if ((size + chunk.text.length > maxCharacters || batch.length >= maxChunks) && batch.length) { batches.push(batch); batch = []; size = 0; } batch.push(chunk); size += chunk.text.length; }
  if (batch.length) batches.push(batch); return batches;
}
export function retrieveChunks(chunks: SourceChunk[], stage: typeof EXTRACTION_STAGES[number]): SourceChunk[] {
  const keywords = { inventory: /abstract|experiment|dataset|model|propos|method/i, architecture: /layer|convol|residual|architecture|network|hidden|relu|dropout|kernel|pool|dense|MLP/i, training: /train|optim|learning|batch|epoch|momentum|decay|seed|Adam|SGD/i, data: /dataset|split|preprocess|normaliz|feature|class|evaluation|accuracy|precision|recall|error/i, figures: /fig(?:ure)?\.?\s*\d|caption|curve|confusion|ablation|comparison|ROC/i, results: /table\s*\d|accuracy|error rate|test error|top-?[15]|F1|RMSE|AUC|results?|outperform|achiev|%/i };
  // Whole pages, not matching lines: a PDF's blocks are its lines, so a line by itself is half a sentence, and the rows of a table (where the numbers are) hold none of these words.
  const pages = new Set(chunks.filter(chunk => keywords[stage].test(chunk.text)).map(chunk => `${chunk.documentId}\n${chunk.page}`));
  return pages.size ? chunks.filter(chunk => pages.has(`${chunk.documentId}\n${chunk.page}`)) : chunks;
}

/** Whole pages together up to `size` characters; a page larger than that goes alone, split only if a request cannot hold it. */
export function pageBatches(chunks: SourceChunk[], size: number): SourceChunk[][] {
  const pages: SourceChunk[][] = [];
  for (const chunk of chunks) { const last = pages[pages.length - 1]; if (last && last[0].page === chunk.page && last[0].documentId === chunk.documentId) last.push(chunk); else pages.push([chunk]); }
  const length = (list: SourceChunk[]) => list.reduce((sum, c) => sum + c.text.length, 0);
  const batches: SourceChunk[][] = [];
  for (const page of pages) {
    const last = batches[batches.length - 1];
    if (last && length(last) + length(page) <= size && last.length + page.length <= 500) last.push(...page);
    else batches.push(...chunkBatches(page));
  }
  return batches;
}

/**
 * The requests of one stage. A model on this machine gets less at a time (it reads better and finishes in time), and for the network it reads the pages that talk most about layers
 * first: the first description it finds of an experiment's network is the one kept.
 */
export function stageBatches(chunks: SourceChunk[], stage: typeof EXTRACTION_STAGES[number], local: boolean): SourceChunk[][] {
  // For results, a local model gets whole pages: a table cut between two requests loses its caption or half its rows.
  const batches = local && stage === "results" ? pageBatches(retrieveChunks(chunks, stage), 6000) : chunkBatches(retrieveChunks(chunks, stage), local ? 10000 : 16000);
  if (!local || stage !== "architecture") return batches;
  const weight = (batch: SourceChunk[]) => batch.map(c => c.text).join(" ").match(/layer|convol|pooling|relu|softmax|dropout|hidden units?|fully[- ]connected|filters?/gi)?.length ?? 0;
  return [...batches].sort((a, b) => weight(b) - weight(a)).slice(0, 4);
}

/** The records of a local model's analysis with, for each experiment, only its most complete reading of the network. */
export function bestNetworks<T extends { stage: string; documentId: string; data: { experiments: { id: string; operations: unknown[]; inputShape: number[] }[] } }>(records: T[]): T[] {
  const best = new Map<string, { record: T; score: number }>();
  const score = (e: { operations: unknown[]; inputShape: number[] }) => (e.inputShape.length && e.operations.length ? 1000 : 0) + e.operations.length;
  for (const record of records) if (record.stage === "architecture") for (const e of record.data.experiments) {
    const key = `${record.documentId}\n${e.id}`;
    if (score(e) > (best.get(key)?.score ?? -1)) best.set(key, { record, score: score(e) });
  }
  return records.map(record => record.stage !== "architecture" ? record : { ...record, data: { ...record.data, experiments: record.data.experiments.filter(e => best.get(`${record.documentId}\n${e.id}`)?.record === record) } });
}

/** Which experiments a request asks about. A local model is not asked again for a network it has already given: two partial readings merged are not a network. */
export function experimentsToAsk(records: readonly { stage: string; data: { experiments: { id: string; title: string; operations: unknown[]; inputShape?: number[] }[] } }[], stage: string, local: boolean): { id: string; title: string }[] {
  const all = new Map<string, string>();
  for (const record of records) if (record.stage === "inventory") for (const e of record.data.experiments) if (!all.has(e.id)) all.set(e.id, e.title);
  const done = new Set(local && stage === "architecture" ? records.filter(r => r.stage === "architecture").flatMap(r => r.data.experiments.filter(e => e.operations.length > 1 && (e.inputShape?.length ?? 0) > 0).map(e => e.id)) : []);
  return [...all].filter(([id]) => !done.has(id)).slice(0, 20).map(([id, title]) => ({ id, title }));
}
