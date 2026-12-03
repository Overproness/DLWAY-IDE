// dashboard/qa/answer.ts
// An answer in words, with its numbers linked back to what they came from: each number carries the group it belongs to, the measure and the query that made it, so it can be traced to a visual.
import type { QaQuery, QaResult, QaSchema } from "./types";

export interface QaCitation {
  /** The number as written in the answer. */
  text: string;
  value: number;
  /** The group it belongs to (empty for a total). */
  keys: string[];
  measure: string;
}

export interface QaAnswer {
  text: string;
  citations: QaCitation[];
  /** The query the numbers came from. */
  query: string;
  /** The visual that shows them, once there is one. */
  widgetId?: string;
}

export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return "–";
  return Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(Math.round(v * 100) / 100);
}

export function describeAnswer(query: QaQuery, result: QaResult, queryText: string, options: { maxRows?: number } = {}): QaAnswer {
  const max = options.maxRows ?? 8;
  const citations: QaCitation[] = [];
  const cite = (value: number, keys: string[], measure: string): string => {
    const text = formatNumber(value);
    citations.push({ text, value, keys, measure });
    return text;
  };
  if (result.rows.length === 0 || result.matched === 0) return { text: "Nothing matches that.", citations, query: queryText };
  const label = (i: number) => query.measures[i].label;
  let text: string;
  if (query.groupBy.length === 0) {
    const row = result.rows[0];
    text = query.measures.map((m, i) => `${capital(label(i))} is ${cite(row.values[i], [], label(i))}`).join("; ") + ".";
  } else if (query.topN && query.topN.n === 1) {
    const row = result.rows[0];
    const i = Math.max(0, query.measures.findIndex((m) => m.field === query.topN!.measure));
    text = `${row.keys.join(" / ")} has the ${query.topN.direction === "top" ? "highest" : "lowest"} ${label(i)}: ${cite(row.values[i], row.keys, label(i))}.`;
  } else {
    const shown = result.rows.slice(0, max);
    const parts = shown.map((r) => `${r.keys.join(" / ")} ${r.values.map((v, i) => cite(v, r.keys, label(i))).join(", ")}`);
    text = `${capital(query.measures.map((_, i) => label(i)).join(" and "))} by ${result.columns.slice(0, query.groupBy.length).join(" and ").toLowerCase()}: ${parts.join("; ")}${result.rows.length > max ? `; and ${result.rows.length - max} more` : ""}.`;
  }
  return { text, citations, query: queryText };
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export type { QaSchema };

/** The answer with the visual that shows its numbers. */
export function linkAnswer(answer: QaAnswer, widgetId: string): QaAnswer {
  return { ...answer, widgetId };
}
