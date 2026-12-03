// The execution plan of a query, as a tree a person can read: each operator the engine runs (a scan, a filter, a join, a group by, a sort), what it was given to do, how many rows it was expected to give and — when the query was
// run to measure it — how many it did give and how long it took. It is the engine's own EXPLAIN, read, not a guess; the slowest operators are named so the place to look is clear.
import type { EngineHandle } from "./types";

export interface PlanNode {
  operator: string;
  /** What the operator does: its tables, conditions, groups, sorts. */
  details: string[];
  /** How many rows the engine expected, and (for a measured plan) how many it produced. */
  estimatedRows?: number;
  rows?: number;
  /** Seconds the operator itself took (a measured plan only). */
  seconds?: number;
  children: PlanNode[];
}

export interface QueryPlan {
  root: PlanNode;
  /** The query was run and the plan carries what happened. */
  measured: boolean;
  /** Seconds the whole query took, when measured. */
  totalSeconds?: number;
}

type Json = { [key: string]: unknown };

function detailLines(info: unknown): string[] {
  if (!info || typeof info !== "object") return [];
  const out: string[] = [];
  for (const [key, value] of Object.entries(info as Json)) {
    if (key === "Estimated Cardinality") continue;
    const text = Array.isArray(value) ? value.map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v))).join("; ") : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
    if (text.trim() !== "") out.push(`${key}: ${text}`);
  }
  return out;
}

const numberOf = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

function nodeOf(raw: Json): PlanNode {
  const info = (raw.extra_info ?? {}) as Json;
  const operator = String(raw.operator_type ?? raw.operator_name ?? raw.name ?? "?").replace(/^\s+|\s+$/g, "");
  return {
    operator,
    details: detailLines(info),
    estimatedRows: numberOf(info["Estimated Cardinality"]),
    rows: numberOf(raw.operator_cardinality),
    seconds: numberOf(raw.operator_timing),
    children: ((raw.children as Json[] | undefined) ?? []).map(nodeOf),
  };
}

/** The tree from the JSON the engine writes for `EXPLAIN (FORMAT JSON)` or `EXPLAIN (ANALYZE, FORMAT JSON)`. */
export function planFromJson(text: string): QueryPlan | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const measured = !Array.isArray(parsed);
  let rootRaw: Json | undefined;
  let totalSeconds: number | undefined;
  if (Array.isArray(parsed)) {
    rootRaw = parsed[0] as Json | undefined;
  } else if (parsed && typeof parsed === "object") {
    const top = parsed as Json;
    totalSeconds = numberOf(top.latency);
    // the first child is the EXPLAIN ANALYZE wrapper itself
    let child = ((top.children as Json[] | undefined) ?? [])[0];
    while (child && String(child.operator_type ?? child.operator_name) === "EXPLAIN_ANALYZE") child = ((child.children as Json[] | undefined) ?? [])[0];
    rootRaw = child;
  }
  if (!rootRaw) return null;
  return { root: nodeOf(rootRaw), measured, ...(totalSeconds !== undefined ? { totalSeconds } : {}) };
}

/** Runs EXPLAIN (and, when asked, the query too, to measure it) and reads the plan. */
export async function explainQuery(engine: EngineHandle, sql: string, options: { analyze?: boolean } = {}): Promise<QueryPlan> {
  const body = sql.trim().replace(/;+\s*$/, "");
  const result = await engine.query(`EXPLAIN (${options.analyze ? "ANALYZE, " : ""}FORMAT JSON) ${body}`);
  const text = result.rows.map((r) => String(r[1] ?? r[0])).find((t) => t.trim().startsWith("[") || t.trim().startsWith("{"));
  const plan = text ? planFromJson(text) : null;
  if (!plan) throw new Error("The engine gave no plan for this query.");
  return plan;
}

const seconds = (s: number): string => (s >= 1 ? `${s.toFixed(2)} s` : `${Math.round(s * 1000)} ms`);

/** The plan as lines of text: one for each operator, indented under the one that reads its rows, with the rows and the time. */
export function planLines(plan: QueryPlan): string[] {
  const lines: string[] = [];
  const walk = (node: PlanNode, depth: number) => {
    const bits = [
      node.rows !== undefined ? `${node.rows.toLocaleString()} rows` : node.estimatedRows !== undefined ? `~${node.estimatedRows.toLocaleString()} rows` : "",
      node.seconds !== undefined ? seconds(node.seconds) : "",
    ].filter(Boolean);
    lines.push(`${"  ".repeat(depth)}${node.operator}${bits.length > 0 ? ` (${bits.join(", ")})` : ""}`);
    for (const d of node.details) lines.push(`${"  ".repeat(depth + 1)}· ${d}`);
    for (const child of node.children) walk(child, depth + 1);
  };
  walk(plan.root, 0);
  return lines;
}

/** The operators that took longest (a measured plan), the slowest first. */
export function slowestOperators(plan: QueryPlan, count = 3): { operator: string; seconds: number; rows?: number }[] {
  const all: { operator: string; seconds: number; rows?: number }[] = [];
  const walk = (n: PlanNode) => {
    if (n.seconds !== undefined) all.push({ operator: n.operator, seconds: n.seconds, rows: n.rows });
    n.children.forEach(walk);
  };
  walk(plan.root);
  return all.sort((a, b) => b.seconds - a.seconds).slice(0, count);
}

/** Every table the plan scans, with the rows it read. */
export function scansOf(plan: QueryPlan): { operator: string; table: string; rows?: number }[] {
  const out: { operator: string; table: string; rows?: number }[] = [];
  const walk = (n: PlanNode) => {
    if (/SCAN/i.test(n.operator)) {
      const table = n.details.find((d) => /^(Table|Function)/i.test(d))?.replace(/^[^:]+:\s*/, "") ?? "?";
      out.push({ operator: n.operator, table, rows: n.rows ?? n.estimatedRows });
    }
    n.children.forEach(walk);
  };
  walk(plan.root);
  return out;
}
