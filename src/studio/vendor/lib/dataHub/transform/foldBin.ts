// Bin numbers into groups, as SQL. The in-memory tool decides its bins from the data (the smallest value, the range, the sorted values) and writes labels with JavaScript's
// number formatting, so a SQL twin that re-derived all of that per row would have to match toFixed(10), String(number) and Math.floor on every double. This one does not try.
// It asks the engine for what the plan needs (count, smallest, largest, and for equal-count bins a few order statistics), makes the plan with the SAME functions the tool uses
// (bin.ts), and then writes each column as a CASE over thresholds it finds by asking the tool's own bin function where its answer changes. A bin number is a monotone function of
// the value, so the thresholds are exact for every double by construction. The result is as exact as the tool itself, with no floating-point emulation to get wrong.
//
// Numbers written as text ("1,200") are read the way the tool reads them. A table whose bins would need more than MAX_BINS branches, a size too small to tell bins apart, or
// values beyond ±1e15 stay on the in-memory path.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { binLabelFor, edgeLabel, type BinLabelStyle } from "../../formula/binning";
import { columnFromDuckType, numberText } from "../../formula/sql";
import { binnedName, equalCountEdges, equalWidthEdges, openEdges, sizedBinNumber, sizedStart } from "../../ml/preprocessing/transforms/cleaning/bin";
import type { PipelineStep } from "../../ml/preprocessing/types";
import type { EngineHandle } from "../engine/types";
import type { FoldResult } from "./compileSql";

const MAX_BINS = 1000;
const MAX_MAGNITUDE = 1e15;

interface Params {
  method?: "equiwidth" | "equidepth" | "size";
  bins?: number;
  binSize?: number;
  start?: number | null;
  columns?: string[];
  labels?: string[];
  returnType?: "integer" | "label";
  ties?: "together" | "split";
  labelStyle?: "numbered" | BinLabelStyle;
  outputMode?: "replace" | "new";
}

type Cell = string | number;

/** The double written so that reading it back gives the same double. */
const dbl = (v: number): string => `CAST(${quoteLiteral(String(v))} AS DOUBLE)`;

/** Where a step function that never goes back changes its answer: the smallest double in (from, to] whose answer differs from `from`'s, or null when none does. */
function nextChange(g: (v: number) => Cell | null, from: number, to: number): number | null {
  const base = g(from);
  if (g(to) === base) return null;
  let low = from;
  let high = to;
  for (;;) {
    const mid = low + (high - low) / 2;
    if (mid <= low || mid >= high) return high;
    if (g(mid) === base) low = mid;
    else high = mid;
  }
}

/** The answers of a bin function over [min, max] as thresholds: [{ below, answer }...] where `answer` holds for values under `below`, and the last answer for the rest. Null when there are too many. */
function steps(g: (v: number) => Cell | null, min: number, max: number): { below: number; answer: Cell }[] | null {
  const out: { below: number; answer: Cell }[] = [];
  let at = min;
  for (;;) {
    const answer = g(at);
    if (answer === null) return null;
    const next = nextChange(g, at, max);
    if (next === null) {
      out.push({ below: Infinity, answer });
      return out;
    }
    out.push({ below: next, answer });
    if (out.length > MAX_BINS) return null;
    at = next;
  }
}

function caseOver(x: string, thresholds: { below: number; answer: Cell }[], integer: boolean): string {
  const value = (answer: Cell) => (integer ? `CAST(${Math.trunc(Number(answer))} AS BIGINT)` : quoteLiteral(String(answer)));
  const branches = thresholds.slice(0, -1).map((t) => `WHEN ${x} < ${dbl(t.below)} THEN ${value(t.answer)}`);
  return `(CASE WHEN ${x} IS NULL THEN NULL ${branches.join(" ")} ELSE ${value(thresholds[thresholds.length - 1].answer)} END)`;
}

export async function foldBin(step: PipelineStep, fromSql: string, engine: EngineHandle): Promise<FoldResult | null> {
  const params = step.params as Params;
  const method = params.method ?? "size";
  const asLabel = (params.returnType ?? "label") === "label";
  const labelStyle = params.labelStyle ?? "numbered";
  const outputMode = params.outputMode ?? "replace";
  if (method === "size" ? !(Number(params.binSize) > 0) : !(Number(params.bins) >= 2)) return null;
  // Splitting equal values across bins deals the rows out in the order they came, which the database does not promise: the tool does it in memory.
  if (method === "equidepth" && params.ties === "split") return null;

  const described = await engine.query(`DESCRIBE ${fromSql}`);
  const types = new Map<string, string>(described.rows.map((row) => [String(row[0]), String(row[1])]));
  const order = [...types.keys()];
  // The columns the tool works on: the ones named, or every number column; a name that is not in the table is skipped, as it is there.
  const wanted = params.columns?.length ? new Set(params.columns) : null;
  const targets: { name: string; x: string }[] = [];
  for (const name of order) {
    const column = columnFromDuckType(types.get(name)!);
    if (wanted ? !wanted.has(name) : !column || (column.kind !== "number" && column.kind !== "integer")) continue;
    if (!column || column.kind === "boolean") continue; // true/false are not numbers; a date or list holds none
    const id = quoteIdent(name);
    // Numbers as the tool reads them: finite numbers, and for text the numbers it is written as.
    const x = column.kind === "text" ? numberText(id) : column.floating ? `(CASE WHEN isfinite(CAST(${id} AS DOUBLE)) THEN CAST(${id} AS DOUBLE) END)` : `CAST(${id} AS DOUBLE)`;
    targets.push({ name, x });
  }
  if (targets.length === 0) return { sql: `SELECT * FROM (${fromSql})` }; // nothing to bin: the table passes through

  const stats = await engine.query(`SELECT ${targets.map((t, i) => `count(${t.x}) AS c${i}, min(${t.x}) AS lo${i}, max(${t.x}) AS hi${i}`).join(", ")} FROM (${fromSql})`);
  const row = stats.rows[0] ?? [];
  const exprs: { name: string; sql: string }[] = [];
  for (let i = 0; i < targets.length; i++) {
    const [count, min, max] = [Number(row[i * 3]), row[i * 3 + 1] as number | null, row[i * 3 + 2] as number | null];
    if (!(count > 0) || min === null || max === null) continue; // a column with no numbers is left as it is
    if (Math.abs(min) > MAX_MAGNITUDE || Math.abs(max) > MAX_MAGNITUDE) return null;
    const { name, x } = targets[i];
    let sql: string | null;

    if (method === "size") {
      const size = Number(params.binSize);
      if (size < 1e-6) return null;
      const start = sizedStart(min, size, params.start);
      const g = (v: number): Cell | null => (asLabel ? binLabelFor(v, size, start, labelStyle === "numbered" ? "auto" : labelStyle) : sizedBinNumber(v, size, start));
      const thresholds = steps(g, min, max);
      sql = thresholds && caseOver(x, thresholds, !asLabel);
    } else {
      const bins = Number(params.bins);
      let real: number[];
      if (method === "equiwidth") real = equalWidthEdges(min, max, bins);
      else {
        // The sorted values at the places the edges are read from: the floor and ceiling of each fraction of the way through.
        const need = new Set<number>();
        for (let k = 0; k <= bins; k++) {
          const at = (k / bins) * (count - 1);
          need.add(Math.floor(at));
          need.add(Math.ceil(at));
        }
        const ordered = await engine.query(
          `SELECT rn, v FROM (SELECT v, row_number() OVER (ORDER BY v) - 1 AS rn FROM (SELECT ${x} AS v FROM (${fromSql})) WHERE v IS NOT NULL) WHERE rn IN (${[...need].join(", ")})`,
        );
        const values = new Map<number, number>(ordered.rows.map((r) => [Number(r[0]), Number(r[1])]));
        if (values.size < need.size) return null;
        real = equalCountEdges((index) => values.get(index) as number, count, bins);
      }
      const edges = openEdges(real);
      const custom = !!params.labels?.length && params.labels.length === bins;
      const label = (index: number): string => (custom || labelStyle === "numbered" ? (params.labels?.[index] ?? `bin_${index}`) : edgeLabel(real[index], real[index + 1], labelStyle, index === real.length - 2));
      const answer = (index: number): Cell => (asLabel ? label(index) : index);
      const thresholds: { below: number; answer: Cell }[] = [];
      for (let index = 0; index < bins; index++) thresholds.push({ below: index === bins - 1 ? Infinity : edges[index + 1], answer: answer(index) });
      // The tool puts a value in the last bin whose lower edge is at or below it, so "below the next edge" picks the same bin (edges nudged apart by rounding included).
      sql = caseOver(x, thresholds, !asLabel);
    }
    if (sql === null) return null;
    exprs.push({ name, sql });
  }

  if (exprs.length === 0) return { sql: `SELECT * FROM (${fromSql})` };
  if (outputMode === "new") {
    const made = exprs.map((e) => binnedName(e.name));
    const replaced = made.filter((name) => types.has(name));
    const keep = replaced.length > 0 ? `* EXCLUDE (${replaced.map(quoteIdent).join(", ")})` : "*";
    return { sql: `SELECT ${keep}, ${exprs.map((e, i) => `${e.sql} AS ${quoteIdent(made[i])}`).join(", ")} FROM (${fromSql})` };
  }
  return { sql: `SELECT * REPLACE (${exprs.map((e) => `${e.sql} AS ${quoteIdent(e.name)}`).join(", ")}) FROM (${fromSql})` };
}

