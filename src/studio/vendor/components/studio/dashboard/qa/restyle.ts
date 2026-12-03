// dashboard/qa/restyle.ts
// A chart made from a description, or restyled in words: "a bar chart of sales by region, sorted from the highest, with labels, titled Regional sales, in blue". The style words are taken out and
// applied to the visual (chart type, sort, labels, title, colour, text size, smoothing, legend); what is left is the question the chart answers, read as in the question box.
import { DEFAULT_MARKS, type DashboardWidget, type MarksConfig } from "../types";
import { parseQuestion, type ParseOptions } from "./parse";
import { queryToVisual, type QaVisual } from "./widget";
import type { QaParse, QaSchema } from "./types";

const CHART_PHRASES: { re: RegExp; type: string; label: string }[] = [
  { re: /\b(?:stacked column|stacked bar|stacked)(?: chart| graph)?\b/i, type: "stacked-column", label: "stacked columns" },
  { re: /\bclustered (?:column|bar)(?: chart| graph)?\b/i, type: "clustered-column", label: "clustered columns" },
  { re: /\b(?:bar|horizontal bar)(?: chart| graph)\b/i, type: "bar", label: "bars" },
  { re: /\b(?:column|vertical bar)(?: chart| graph)\b/i, type: "column", label: "columns" },
  { re: /\b(?:line|trend)(?: chart| graph)\b/i, type: "line", label: "a line" },
  { re: /\b(?:pie|donut|doughnut)(?: chart| graph)?\b/i, type: "donut", label: "a donut" },
  { re: /\barea(?: chart| graph)\b/i, type: "stacked-area", label: "an area" },
  { re: /\bscatter(?: plot| chart)?\b/i, type: "scatter", label: "a scatter" },
  { re: /\btree ?map\b/i, type: "treemap", label: "a treemap" },
  { re: /\bfunnel(?: chart)?\b/i, type: "funnel", label: "a funnel" },
  { re: /\bheat ?map\b/i, type: "heatmap", label: "a heat map" },
  { re: /\bgauge\b/i, type: "gauge", label: "a gauge" },
  { re: /\b(?:table|grid)\b/i, type: "table", label: "a table" },
  { re: /\b(?:single number|number card|card|kpi)\b/i, type: "card", label: "a card" },
];

const COLOURS: Record<string, string> = { blue: "#3b82f6", red: "#ef4444", green: "#22c55e", orange: "#f97316", purple: "#8b5cf6", teal: "#14b8a6", pink: "#ec4899", yellow: "#eab308", gray: "#6b7280", grey: "#6b7280", black: "#111827" };

export interface StylePatch {
  chartType?: string;
  marks: Partial<MarksConfig>;
  customPalette?: string[];
  /** What was understood, one phrase each. */
  applied: string[];
  /** The text left when the style words are taken out. */
  rest: string;
}

/** Takes the style words out of a description. */
export function readStyle(description: string): StylePatch {
  let rest = description;
  const marks: Partial<MarksConfig> = {};
  const applied: string[] = [];
  let chartType: string | undefined;
  let customPalette: string[] | undefined;
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(rest);
    if (!m) return;
    fn(m);
    rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`;
  };
  take(/\b(?:titled|title(?:d)?|called|named)(?:\s+it)?\s+(?:"([^"]+)"|“([^”]+)”|'([^']+)'|([^,;]+?))(?=\s*(?:,|;|\bwith\b|\bin (?:a )?(?:blue|red|green|orange|purple|teal|pink|yellow|gr[ae]y|black)\b|\bsorted\b|\bshow|$))/i, (m) => {
    const title = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
    marks.title = title;
    applied.push(`title “${title}”`);
  });
  for (const c of CHART_PHRASES) {
    if (chartType) break;
    take(c.re, () => { chartType = c.type; applied.push(`chart type: ${c.label}`); });
  }
  take(/\b(?:sorted|sort|ordered|order|ranked)\s*(?:by value\s*)?(?:from\s*)?(?:the\s*)?(descending|desc(?:ending)?|high(?:est)?(?:\s+first)?|largest(?:\s+first)?|biggest(?:\s+first)?|ascending|asc(?:ending)?|low(?:est)?(?:\s+first)?|smallest(?:\s+first)?|alphabetical(?:ly)?|a to z)\b/i, (m) => {
    const w = m[1].toLowerCase();
    const sortOrder = /^(desc|high|large|big)/.test(w) ? "desc" : /^(asc|low|small)/.test(w) ? "asc" : "axis-asc";
    marks.sortOrder = sortOrder;
    applied.push(`sorted: ${sortOrder === "desc" ? "highest first" : sortOrder === "asc" ? "lowest first" : "alphabetically"}`);
  });
  take(/\b(?:without|no|hide)\s+(?:data\s+)?labels\b/i, () => { marks.showLabels = false; applied.push("no data labels"); });
  take(/\b(?:with|show(?:ing)?|add|and)\s+(?:the\s+)?(?:data\s+)?labels\b/i, () => { marks.showLabels = true; applied.push("data labels on"); });
  take(/\b(?:without|no|hide)\s+(?:the\s+)?legend\b/i, () => { marks.showLegend = false; applied.push("no legend"); });
  take(/\b(?:with|show(?:ing)?)\s+(?:a\s+|the\s+)?legend\b/i, () => { marks.showLegend = true; applied.push("legend on"); });
  take(/\b(?:smooth(?:ed)?|curved)\s*(?:line|curve)?s?\b/i, () => { marks.smoothing = 1; applied.push("smooth line"); });
  take(/\b(?:bigger|larger|big|large)\s+(?:font|text|labels)\b/i, () => { marks.fontSize = (DEFAULT_MARKS.fontSize ?? 11) + 3; applied.push("larger text"); });
  take(/\b(?:smaller|small)\s+(?:font|text)\b/i, () => { marks.fontSize = Math.max(8, (DEFAULT_MARKS.fontSize ?? 11) - 2); applied.push("smaller text"); });
  take(/\b(?:in|using|coloured|colored|make it|made|painted)\s+(?:a\s+|the\s+)?(blue|red|green|orange|purple|teal|pink|yellow|gr[ae]y|black)\b(?:\s+colou?r)?/i, (m) => {
    customPalette = [COLOURS[m[1].toLowerCase()]];
    applied.push(`colour: ${m[1].toLowerCase()}`);
  });
  rest = rest.replace(/\b(?:please|create|make|build|draw|plot|show me|show|give me|a|an|the|chart|graph|of|that|which|shows?|where|it)\b/gi, " ").replace(/\s*[,;]\s*/g, " ").replace(/\s+/g, " ").trim();
  return { chartType, marks, customPalette, applied, rest };
}

/** The widget with the style of the words put on it. */
export function applyStyle(widget: DashboardWidget, style: Pick<StylePatch, "chartType" | "marks" | "customPalette">): DashboardWidget {
  return {
    ...widget,
    chartType: (style.chartType ?? widget.chartType) as DashboardWidget["chartType"],
    marks: { ...widget.marks, ...style.marks },
    customPalette: style.customPalette ?? widget.customPalette,
  };
}

export type ChartFromWords = { ok: true; visual: QaVisual; applied: string[]; parse: QaParse & { ok: true } } | { ok: false; reason: string; applied: string[] };

/** A chart from a description: its style words applied to the visual that answers what is left. */
export function chartFromDescription(description: string, schema: QaSchema, options: ParseOptions & { datasetId: string; makeId: () => string }): ChartFromWords {
  const style = readStyle(description);
  const parse = parseQuestion(style.rest || description, schema, options);
  if (!parse.ok) return { ok: false, reason: parse.reason, applied: style.applied };
  const visual = queryToVisual(parse.query, schema, options);
  visual.widgets = visual.widgets.map((w) => applyStyle(w, style));
  return { ok: true, visual, applied: style.applied, parse: parse as QaParse & { ok: true } };
}

/** A visual restyled in words: "make it a line chart in green, sorted from the highest, with labels". Only style is changed; the fields stay. */
export function restyleInWords(widget: DashboardWidget, instruction: string): { widget: DashboardWidget; applied: string[]; unresolved: string } {
  const style = readStyle(instruction);
  const unresolved = style.rest.replace(/\b(?:with|and|in|as|to|into|using|but|also|make|set)\b/gi, " ").replace(/\s+/g, " ").trim();
  return { widget: applyStyle(widget, style), applied: style.applied, unresolved };
}
