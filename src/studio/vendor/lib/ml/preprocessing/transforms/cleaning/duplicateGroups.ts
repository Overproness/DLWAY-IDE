// Which rows are the same thing written twice. Exact duplicates share a key; near duplicates (fuzzy) are keys within a few characters of each other. Comparing every
// key with every other grows with the square of the rows, so a blocking column narrows it: only keys that share the start of that column's value are compared,
// the way a record-linkage tool "blocks" before it matches. Shared by Remove duplicates and Merge duplicates.

import { withinDistance } from "../../stringDistance";
import type { CellValue, DataFrame } from "../../types";

/** A block with more different keys than this is not compared pair by pair: its keys are sorted and each is compared with its neighbours (see windowedGroups). */
export const MAX_FUZZY_KEYS = 400;

/** How many neighbours on each side of a key are compared in a large block, in the sorted order of the keys and of the keys reversed. */
export const NEIGHBOUR_WINDOW = 30;

export interface GroupingOptions {
  fuzzy: boolean;
  threshold: number;
  /** The column whose value (lower-cased, and cut to `blockLength` characters) a row's block is, or empty for no blocking. */
  blockColumn?: string;
  /** How many leading characters of the blocking value make the block; 0 or less means the whole value. */
  blockLength?: number;
}

export interface Grouping {
  /** The group each row belongs to: rows of one group share the number. Groups are numbered in the order they first appear. */
  groupOf: number[];
  groupCount: number;
  /** Kept for callers that report it: fuzzy matching is no longer skipped, a large block is compared by sorted neighbourhood instead. Always false. */
  skippedFuzzy: boolean;
  /** How many blocks were too large to compare pair by pair and were compared by sorted neighbourhood. */
  windowedBlocks: number;
  /** How many comparisons of two keys were made: the cost the blocking column cuts. */
  comparisons: number;
}

export function rowKeys(df: DataFrame, columnNames: readonly string[]): string[] {
  const columns = columnNames.length ? columnNames.map((n) => df.columns.find((c) => c.name === n)).filter((c): c is NonNullable<typeof c> => !!c) : df.columns;
  return Array.from({ length: df.rowCount }, (_, i) => JSON.stringify(columns.map((c) => c.values[i])));
}

const blockValue = (value: CellValue, length: number): string => {
  const text = value === null || value === undefined ? "" : String(value).trim().toLowerCase();
  return length > 0 ? text.slice(0, length) : text;
};

/** The groups of a large block: keys within the threshold of a neighbour (in the sorted order of the keys, and of the keys reversed, so a mistake near either end still leaves the pair side by side) are joined. Not every
 *  pair is looked at, so a pair that sorts far apart in both orders can be missed; every pair that is looked at is judged exactly. Returns, for each key, the first-appearing key of its group, and the comparisons made. */
function windowedGroups(keys: readonly string[], threshold: number): { representative: string[]; comparisons: number } {
  const n = keys.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  let comparisons = 0;
  const pass = (order: number[], text: (i: number) => string): void => {
    for (let p = 0; p < order.length; p++) {
      const a = order[p];
      const ta = text(a);
      for (let q = p + 1; q < Math.min(order.length, p + 1 + NEIGHBOUR_WINDOW); q++) {
        const b = order[q];
        if (find(a) === find(b)) continue;
        comparisons++;
        if (withinDistance(ta, text(b), threshold)) {
          // The group keeps the earlier-appearing key as its representative.
          const [ra, rb] = [find(a), find(b)];
          if (ra < rb) parent[rb] = ra;
          else parent[ra] = rb;
        }
      }
    }
  };
  const forward = Array.from({ length: n }, (_, i) => i).sort((a, b) => (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : 0));
  pass(forward, (i) => keys[i]);
  const reversed = keys.map((k) => [...k].reverse().join(""));
  const backward = Array.from({ length: n }, (_, i) => i).sort((a, b) => (reversed[a] < reversed[b] ? -1 : reversed[a] > reversed[b] ? 1 : 0));
  pass(backward, (i) => reversed[i]);
  return { representative: keys.map((_, i) => keys[find(i)]), comparisons };
}

export function groupDuplicates(df: DataFrame, keyColumns: readonly string[], options: GroupingOptions): Grouping {
  const keys = rowKeys(df, keyColumns);
  const blockCol = options.blockColumn ? df.columns.find((c) => c.name === options.blockColumn) : undefined;
  const blockOfRow = (i: number): string => (blockCol ? blockValue(blockCol.values[i], options.blockLength ?? 3) : "");
  const canonical = new Map<string, string>(); // exact key (with its block) → the key it is grouped under
  let comparisons = 0;
  let windowedBlocks = 0;
  if (options.fuzzy) {
    // The different keys of each block, in the order they first appear.
    const distinctOfBlock = new Map<string, string[]>();
    const seen = new Set<string>();
    for (let i = 0; i < df.rowCount; i++) {
      const block = blockOfRow(i);
      const own = `${block}\u0000${keys[i]}`;
      if (seen.has(own)) continue;
      seen.add(own);
      const list = distinctOfBlock.get(block);
      if (list) list.push(keys[i]);
      else distinctOfBlock.set(block, [keys[i]]);
    }
    for (const [block, distinct] of distinctOfBlock) {
      if (distinct.length > MAX_FUZZY_KEYS) {
        windowedBlocks++;
        const grouped = windowedGroups(distinct, options.threshold);
        comparisons += grouped.comparisons;
        distinct.forEach((key, k) => canonical.set(`${block}\u0000${key}`, `${block}\u0000${grouped.representative[k]}`));
        continue;
      }
      // A small block: each key is compared with the keys that stand for the groups so far, and joins the first within the threshold.
      const members: string[] = [];
      for (const key of distinct) {
        let match: string | null = null;
        for (const existing of members) {
          comparisons++;
          if (withinDistance(key, existing, options.threshold)) {
            match = existing;
            break;
          }
        }
        if (match === null) members.push(key);
        canonical.set(`${block}\u0000${key}`, `${block}\u0000${match ?? key}`);
      }
    }
  }
  const groupNumber = new Map<string, number>();
  const groupOf = new Array<number>(df.rowCount);
  for (let i = 0; i < df.rowCount; i++) {
    const own = `${blockOfRow(i)}\u0000${keys[i]}`;
    const key = options.fuzzy ? canonical.get(own)! : keys[i];
    let g = groupNumber.get(key);
    if (g === undefined) {
      g = groupNumber.size;
      groupNumber.set(key, g);
    }
    groupOf[i] = g;
  }
  return { groupOf, groupCount: groupNumber.size, skippedFuzzy: false, windowedBlocks, comparisons };
}

/** Compares two cells for "which is larger": numbers by value, anything else by its text; an empty cell is smaller than any value. */
export function compareCells(a: CellValue, b: CellValue): number {
  const empty = (v: CellValue) => v === null || v === undefined || v === "";
  if (empty(a) && empty(b)) return 0;
  if (empty(a)) return -1;
  if (empty(b)) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export const isFilled = (v: CellValue): boolean => v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "");
