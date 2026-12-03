// dashboard/queryBatching.ts
// A page of visuals that read a table kept in a database (or streamed) used to send one question for each visual. Visuals that group the same table by the same field are asked for together — one question with every measure
// any of them needs — and each gets back its own columns. Two visuals that ask the very same thing share one answer. This plans the batches and cuts a batch's answer back to what each visual asked for.
import type { AggregateResult } from "./aggregateCursor";

export interface AggregationRequest {
  /** The visual's key in the cache of answers. */
  key: string;
  sourceId: string;
  groupBy: string;
  measures: string[];
}

export interface AggregationBatch {
  sourceId: string;
  groupBy: string;
  /** Every measure any visual of the batch needs, once, in the order first met. */
  measures: string[];
  /** The visuals' keys the answer is for. */
  keys: string[];
}

export function batchAggregations(requests: readonly AggregationRequest[]): AggregationBatch[] {
  const batches = new Map<string, AggregationBatch>();
  for (const r of requests) {
    const id = JSON.stringify([r.sourceId, r.groupBy]);
    const batch = batches.get(id) ?? { sourceId: r.sourceId, groupBy: r.groupBy, measures: [], keys: [] };
    for (const m of r.measures) if (!batch.measures.includes(m)) batch.measures.push(m);
    if (!batch.keys.includes(r.key)) batch.keys.push(r.key);
    batches.set(id, batch);
  }
  return [...batches.values()];
}

/** The part of a batch's answer one visual asked for: the groups, and only its measures. */
export function sliceBatchResult(result: AggregateResult, measures: readonly string[]): AggregateResult {
  const keep = new Set(["name", ...measures]);
  return { ...result, chartData: result.chartData.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => keep.has(k)))) as AggregateResult["chartData"] };
}
