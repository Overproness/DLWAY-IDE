// dashboard/qa/page.ts
// A whole page from a description: "a sales overview by region and category for 2024" becomes a page with a number for each measure, the trend over time, the measure by each dimension named (or
// by the first dimensions of the data), and the leaders — every visual made by asking a question of the data, so the numbers are the ones the question box gives. What the description narrows
// (a region, a year) narrows every visual.
import { createDashboardPage, type DashboardPage, type DashboardWidget, type FilterCondition } from "../types";
import { parseQuestion, type ParseOptions } from "./parse";
import { defaultMeasure } from "./schema";
import { suggestQuestions } from "./suggest";
import type { QaField, QaQuery, QaSchema } from "./types";
import { queryToVisual } from "./widget";

export interface PageFromDescription {
  page: DashboardPage;
  /** The questions the visuals answer, in order. */
  questions: string[];
  understood: QaQuery["understood"];
}

const PAGE_WORDS = /\b(?:a|an|the|page|dashboard|report|overview|summary|of|for|about|that|shows?|showing|create|make|build|give|me|please|new)\b/gi;

const titleCase = (s: string): string => s.trim().replace(/\s+/g, " ").replace(/^./, (c) => c.toUpperCase());

/** The name for the page: the description without the words that only ask for a page. */
export function pageNameOf(description: string): string {
  const core = description.replace(/\b(?:create|make|build|give me|please)\b/gi, "").replace(/\b(?:a|an|new)\b/gi, "").replace(/\b(?:page|dashboard|report)\b/gi, "").replace(/\s+/g, " ").trim();
  return titleCase(core.length > 0 ? core : "Overview");
}

/** A page of visuals for a description, or null when the data has no measure to build it on. */
export function pageFromDescription(description: string, schema: QaSchema, options: ParseOptions & { datasetId: string; makeId: () => string; width?: number }): PageFromDescription | null {
  const makeId = options.makeId;
  const read = parseQuestion(description.replace(PAGE_WORDS, (w) => (/^(?:for|of)$/i.test(w) ? w : " ")), schema, options);
  const named = read.ok ? read.query : null;
  const measures = named ? named.measures.filter((m) => m.field !== "*") : [];
  const fallback = defaultMeasure(schema);
  const measureFields: QaField[] = (measures.length > 0 ? measures.map((m) => schema.fields.find((f) => f.id === m.field)!).filter(Boolean) : fallback ? [fallback] : []).slice(0, 3);
  if (measureFields.length === 0) return null;
  const main = measureFields[0];
  // what the description narrows: every condition but a ranking
  const narrowing: FilterCondition[] = named ? named.filters.filter((c) => c.op !== "top_n") : [];
  const dimensions: QaField[] = (named?.groupBy ?? []).map((g) => schema.fields.find((f) => f.id === g)!).filter(Boolean);
  const defaults = schema.fields.filter((f) => f.kind === "dimension" && !f.grain && (f.values?.length ?? 0) >= 2 && (f.values?.length ?? 0) <= 12 && !/(^|[_\s-])(id|key|code|name)$/i.test(f.id));
  const chosen = (dimensions.length > 0 ? dimensions : defaults).slice(0, 3);
  const time = schema.fields.find((f) => f.grain === "month") ?? schema.fields.find((f) => f.kind === "date") ?? schema.fields.find((f) => f.grain);
  const questions: string[] = [
    ...measureFields.map((m) => `total ${m.name}`),
    ...(time ? [`${main.name} by ${time.grain ?? time.name}`] : []),
    ...chosen.map((d) => `${main.name} by ${d.name}`),
    ...(chosen[0] ? [`top 5 ${chosen[0].name} by ${main.name}`] : []),
  ];
  // the questions, read against the same data; a description that narrows is applied to each
  const page = createDashboardPage(pageNameOf(description));
  const widgets: DashboardWidget[] = [];
  const conditions: FilterCondition[] = [];
  let cards = 0, charts = 0;
  const cardW = 220, cardH = 120, chartW = 420, chartH = 280, gap = 16, margin = 20;
  for (const q of questions) {
    const parsed = parseQuestion(q, schema, options);
    if (!parsed.ok) continue;
    const query: QaQuery = { ...parsed.query, filters: [...narrowing.map((c) => ({ ...c, id: makeId() })), ...parsed.query.filters.filter((c) => !narrowing.some((n) => n.field === c.field && n.op === c.op))] };
    const isCard = query.groupBy.length === 0;
    const at = isCard ? { x: margin + cards * (cardW + gap), y: margin } : { x: margin + (charts % 2) * (chartW + gap), y: margin + cardH + gap + Math.floor(charts / 2) * (chartH + gap) };
    const visual = queryToVisual(query, schema, { datasetId: options.datasetId, makeId, at, size: isCard ? { width: cardW, height: cardH } : { width: chartW, height: chartH } });
    widgets.push(...visual.widgets);
    conditions.push(...visual.conditions);
    if (isCard) cards++;
    else charts++;
  }
  if (widgets.length === 0) return null;
  const width = Math.max(1280, margin * 2 + Math.max(cards * (cardW + gap), 2 * chartW + gap));
  const height = Math.max(720, margin + cardH + gap + Math.ceil(charts / 2) * (chartH + gap) + margin);
  return { page: { ...page, widgets, filterConditions: conditions, canvas: { width, height } }, questions, understood: named?.understood ?? [] };
}

export { suggestQuestions };
