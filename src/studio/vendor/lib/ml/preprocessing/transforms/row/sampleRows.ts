// A sample of the rows: a number or a share of them, drawn at random with a seed (the same seed gives the same rows), every Nth, or the first ones. A stratified sample draws from each
// group in proportion to its size, so a rare group is still seen: with "at least one from each group" a group of three rows among a million is not lost.

import type { CellValue, DataFrame, TransformResult } from "../../types";
import { statelessTool } from "../wrangle/wrangleTools";

type Params = Record<string, unknown>;

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);

/** A small seeded random generator (mulberry32): the same seed always gives the same draws. */
export function seededRandom(seed: number): () => number {
  let a = Math.floor(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** n distinct row numbers out of `from`, in table order, drawn with the seeded generator (a partial Fisher–Yates shuffle). */
export function drawRows(from: readonly number[], n: number, random: () => number): number[] {
  const pool = [...from];
  const take = Math.min(Math.max(0, Math.floor(n)), pool.length);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, take).sort((a, b) => a - b);
}

/** How many to take from each group so the sample is `total` in all, in proportion to the groups' sizes (largest remainders), with at least `minimum` from each group that has that many. */
export function allocate(sizes: readonly number[], total: number, minimum: number): number[] {
  const all = sizes.reduce((a, b) => a + b, 0);
  if (all === 0) return sizes.map(() => 0);
  const target = Math.min(total, all);
  const base = sizes.map((s) => Math.min(s, Math.max(minimum, 0)));
  const floorPart = sizes.map((s) => Math.floor((s * target) / all));
  const exact = sizes.map((s) => (s * target) / all);
  let take = sizes.map((s, i) => Math.min(s, Math.max(base[i], floorPart[i])));
  let used = take.reduce((a, b) => a + b, 0);
  // Give the rows still owed to the groups with the largest remainders; if the minimums took too many, remove them from the largest groups.
  const order = sizes.map((_, i) => i).sort((a, b) => exact[b] - floorPart[b] - (exact[a] - floorPart[a]) || sizes[b] - sizes[a]);
  for (const i of order) {
    if (used >= target) break;
    if (take[i] < sizes[i]) (take[i]++, used++);
  }
  while (used > target) {
    const largest = take.map((t, i) => [t - base[i], i] as const).sort((a, b) => b[0] - a[0])[0];
    if (!largest || largest[0] <= 0) break;
    take[largest[1]]--;
    used--;
  }
  take = take.map((t, i) => Math.min(t, sizes[i]));
  return take;
}

export const sampleRows = statelessTool({
  id: "sample-rows",
  name: "Sample rows",
  category: "row",
  description: "Keep a sample of the rows: a number or a share, drawn at random with a seed, every Nth row, or the first ones. A stratified sample draws from each group in proportion to its size, so a rare group is not lost.",
  paramsSchema: {
    properties: {
      method: {
        type: "select",
        label: "Draw",
        enum: ["random", "stratified", "systematic", "first"],
        options: [
          { value: "random", label: "At random" },
          { value: "stratified", label: "At random from each group", hint: "In proportion to the size of the groups" },
          { value: "systematic", label: "Every Nth row", hint: "Evenly spread through the table" },
          { value: "first", label: "The first rows" },
        ],
        default: "random",
      },
      sizeBy: {
        type: "select",
        label: "How much",
        enum: ["count", "percent"],
        options: [{ value: "count", label: "A number of rows" }, { value: "percent", label: "A share of the rows" }],
        default: "count",
      },
      count: { type: "number", label: "Rows", minimum: 0, default: 100, visibleWhen: { field: "sizeBy", in: ["count"] } },
      percent: { type: "number", label: "Percent of the rows", minimum: 0, maximum: 100, default: 10, visibleWhen: { field: "sizeBy", in: ["percent"] } },
      stratifyBy: { type: "multiselect", label: "Groups (columns that split the rows)", default: [], columnRole: "input", visibleWhen: { field: "method", in: ["stratified"] } },
      minPerGroup: { type: "number", label: "At least this many from each group (when it has them)", minimum: 0, default: 1, visibleWhen: { field: "method", in: ["stratified"] } },
      seed: { type: "number", label: "Seed (the same seed gives the same rows)", default: 42, visibleWhen: { field: "method", in: ["random", "stratified"] } },
    },
    required: [],
  },
  validateParams: (p: { method?: unknown; stratifyBy?: unknown; sizeBy?: unknown; count?: unknown; percent?: unknown }) => {
    if (p.method === "stratified" && names(p.stratifyBy).length === 0) return "Choose the columns that split the rows into groups.";
    if (p.sizeBy === "percent" ? !(num(p.percent, -1) >= 0 && num(p.percent, -1) <= 100) : !(num(p.count, -1) >= 0)) return "Say how many rows, or what share, to keep.";
    return null;
  },
  transform: (df: DataFrame, p: Params): TransformResult => {
    const method = typeof p.method === "string" ? p.method : "random";
    const n = df.rowCount;
    const wanted = p.sizeBy === "percent" ? Math.round((n * num(p.percent, 10)) / 100) : Math.floor(num(p.count, 100));
    const target = Math.min(n, Math.max(0, wanted));
    const all = Array.from({ length: n }, (_, i) => i);
    let chosen: number[];
    let note = "";
    if (method === "first") chosen = all.slice(0, target);
    else if (method === "systematic") {
      chosen = target === 0 ? [] : Array.from({ length: target }, (_, i) => Math.min(n - 1, Math.floor(((i + 0.5) * n) / target)));
      chosen = [...new Set(chosen)];
    } else if (method === "stratified") {
      const keys = names(p.stratifyBy).map((name) => df.columns.find((c) => c.name === name)).filter((c): c is NonNullable<typeof c> => !!c);
      const groups = new Map<string, number[]>();
      for (let i = 0; i < n; i++) {
        const key = JSON.stringify(keys.map((c) => c.values[i] ?? null));
        const bucket = groups.get(key);
        if (bucket) bucket.push(i);
        else groups.set(key, [i]);
      }
      const members = [...groups.values()];
      const take = allocate(members.map((m) => m.length), target, Math.max(0, Math.floor(num(p.minPerGroup, 1))));
      const random = seededRandom(num(p.seed, 42));
      chosen = members.flatMap((m, g) => drawRows(m, take[g], random)).sort((a, b) => a - b);
      note = ` from ${members.length} group${members.length === 1 ? "" : "s"}`;
    } else chosen = drawRows(all, target, seededRandom(num(p.seed, 42)));
    const columns = df.columns.map((c) => ({ ...c, values: chosen.map((i) => c.values[i] as CellValue) }));
    return { df: { ...df, columns, rowCount: chosen.length }, diagnostics: [`Kept ${chosen.length} of ${n} rows${note}`] };
  },
});
