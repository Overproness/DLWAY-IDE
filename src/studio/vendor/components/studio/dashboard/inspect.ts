// dashboard/inspect.ts
// Inspect document and the accessibility checker, as Office has them: what a dashboard holds that its author may not see (hidden visuals, filters on fields that are gone, parameters and calculated
// fields nothing uses, personal data in the picks) and what makes it hard to use without sight or with low vision (a visual with no title or description, text too small or too pale, two visuals on
// top of each other, series told apart by colour alone). Pure: the report is worked out from the dashboard document and the names of the fields of the datasets it reads.
import { expressionFieldNames } from "@/lib/formula/engine";
import type { CalculatedField, DashboardBookmark, DashboardPage, DashboardParameter, DashboardWidget, FilterCondition } from "./types";

export type IssueSeverity = "error" | "warning" | "tip";
export type IssueCategory = "accessibility" | "hidden" | "unused" | "broken" | "personal";

export interface InspectionIssue {
  /** Stable for the same finding, so a list can keep its place between inspections. */
  id: string;
  severity: IssueSeverity;
  category: IssueCategory;
  message: string;
  /** What to do about it. */
  fix?: string;
  pageId?: string;
  widgetId?: string;
}

export interface InspectionInput {
  pages: readonly DashboardPage[];
  globalFilters?: readonly FilterCondition[];
  bookmarks?: readonly DashboardBookmark[];
  parameters?: readonly DashboardParameter[];
  calculatedFields?: readonly CalculatedField[];
  /** The datasets the dashboard can read, with the names of their fields. A visual whose dataset is not here is broken. */
  datasets: readonly { id: string; name: string; headers: readonly string[] }[];
  /** The colour the visuals are drawn on, to check text against; the checks of contrast are left out when it is not given. */
  background?: string;
}

export interface InspectionReport {
  issues: InspectionIssue[];
  summary: { pages: number; visuals: number; hiddenVisuals: number; filters: number; parameters: number; calculatedFields: number; bookmarks: number; datasetsUsed: number };
  /** The order a screen reader reads each page's visuals in: the order set on them, then top to bottom and left to right. */
  readingOrder: { pageId: string; widgetIds: string[] }[];
}

/** Objects that are decoration or layout, which need no description. */
const DECORATIVE = new Set(["container", "shape", "spacer", "button", "textbox", "slicer", "download", "webpage"]);
const NEEDS_ALT = new Set(["image"]);

function channel(value: number): number {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** A colour written as #rgb or #rrggbb, as red, green and blue; null for anything else. */
export function parseColor(text: string | undefined): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((text ?? "").trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

/** WCAG's contrast ratio between two colours, 1 (the same) to 21 (black on white); null when either is not a colour written as #rgb or #rrggbb. */
export function contrastRatio(foreground: string | undefined, background: string | undefined): number | null {
  const a = parseColor(foreground);
  const b = parseColor(background);
  if (!a || !b) return null;
  const luminance = (c: [number, number, number]) => 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const label = (w: DashboardWidget): string => w.marks.title?.trim() || w.altText?.trim() || `the ${w.chartType} visual`;

/** The visuals of a page in the order they are read: the order given to them first, then rows from the top, left to right within a row. */
export function readingOrderOf(widgets: readonly DashboardWidget[]): string[] {
  const rows = [...widgets];
  return rows
    .map((w, index) => ({ w, index }))
    .sort((a, b) => (a.w.readingOrder ?? Infinity) - (b.w.readingOrder ?? Infinity) || a.w.y - b.w.y || a.w.x - b.w.x || a.index - b.index)
    .map((x) => x.w.id);
}

const overlapArea = (a: DashboardWidget, b: DashboardWidget): number => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

const PERSONAL = /^[^\s@]+@[^\s@]+\.[^\s@]+$|^\+?\d[\d\s().-]{8,}\d$/;

export function inspectDashboard(input: InspectionInput): InspectionReport {
  const issues: InspectionIssue[] = [];
  const add = (issue: InspectionIssue) => issues.push(issue);
  const datasets = new Map(input.datasets.map((d) => [d.id, d]));
  const allWidgets = input.pages.flatMap((p) => p.widgets.map((w) => ({ w, page: p })));
  const parameters = input.parameters ?? [];
  const calculated = input.calculatedFields ?? [];

  for (const page of input.pages) {
    const visuals = page.widgets;
    if (visuals.length === 0) add({ id: `empty:${page.id}`, severity: "tip", category: "hidden", message: `“${page.name}” has nothing on it.`, fix: "Remove the page, or add its visuals.", pageId: page.id });
    if (visuals.length > 25) add({ id: `crowded:${page.id}`, severity: "tip", category: "accessibility", message: `“${page.name}” has ${visuals.length} visuals; a screen reader has to read every one.`, fix: "Split the page, or hide what is not needed.", pageId: page.id });
    const order = visuals.map((w) => w.readingOrder).filter((n): n is number => n !== undefined);
    if (new Set(order).size !== order.length) add({ id: `order:${page.id}`, severity: "warning", category: "accessibility", message: `Two visuals on “${page.name}” have the same reading order.`, fix: "Give each visual its own number, or clear them to read top to bottom.", pageId: page.id });

    for (const w of visuals) {
      const where = { pageId: page.id, widgetId: w.id };
      if (w.hidden) add({ id: `hidden:${w.id}`, severity: "tip", category: "hidden", message: `${label(w)} on “${page.name}” is hidden. It is still in the file.`, fix: "Remove it before sharing, or show it.", ...where });
      // the visual reads a dataset that is not here
      if (w.datasetId && !datasets.has(w.datasetId) && !DECORATIVE.has(w.chartType)) add({ id: `dataset:${w.id}`, severity: "error", category: "broken", message: `${label(w)} on “${page.name}” reads a dataset that is no longer in the project.`, fix: "Pick another dataset for it.", ...where });
      // and fields that are not in the dataset
      const headers = w.datasetId ? datasets.get(w.datasetId)?.headers : undefined;
      if (headers) {
        const calcIds = new Set(calculated.map((c) => `__calc_${c.id}`));
        const missing = [...w.shelves.columns, ...w.shelves.rows, ...w.shelves.color, ...w.shelves.size, ...w.shelves.detail].filter((f) => !f.calc && !f.paramId && !calcIds.has(f.id) && f.id !== "__rows__" && !f.id.includes("::group::") && !headers.includes(f.id));
        if (missing.length > 0) add({ id: `fields:${w.id}`, severity: "error", category: "broken", message: `${label(w)} on “${page.name}” uses ${missing.map((f) => f.name).join(", ")}, which ${missing.length === 1 ? "is" : "are"} not in its dataset.`, fix: "Replace the field.", ...where });
      }

      if (DECORATIVE.has(w.chartType) || w.hidden) {
        if (w.chartType === "textbox" && (w.marks.fontSize ?? 11) < 10) add({ id: `small:${w.id}`, severity: "warning", category: "accessibility", message: `The text on “${page.name}” is ${w.marks.fontSize}px, which is hard to read.`, fix: "Use 10px or larger.", ...where });
        continue;
      }
      if (NEEDS_ALT.has(w.chartType) && !w.altText?.trim()) add({ id: `alt:${w.id}`, severity: "error", category: "accessibility", message: `An image on “${page.name}” has no alternative text.`, fix: "Describe it in the settings, under Accessibility.", ...where });
      else if (!NEEDS_ALT.has(w.chartType) && !w.marks.title?.trim() && !w.altText?.trim()) add({ id: `title:${w.id}`, severity: "warning", category: "accessibility", message: `A ${w.chartType} visual on “${page.name}” has no title or description, so a screen reader can say only what kind of chart it is.`, fix: "Give it a title or an alternative text.", ...where });
      if ((w.marks.fontSize ?? 11) < 10) add({ id: `font:${w.id}`, severity: "warning", category: "accessibility", message: `${label(w)} on “${page.name}” uses ${w.marks.fontSize}px text, which is hard to read.`, fix: "Use 10px or larger.", ...where });
      for (const [what, colour] of [["title", w.marks.titleColor], ["axis labels", w.marks.axisLabelColor]] as const) {
        const ratio = input.background ? contrastRatio(colour, input.background) : null;
        if (ratio !== null && ratio < 4.5) add({ id: `contrast:${what}:${w.id}`, severity: "warning", category: "accessibility", message: `The ${what} of ${label(w)} are ${ratio.toFixed(1)}:1 against the background; 4.5:1 is the least that reads well.`, fix: "Use a darker or lighter colour.", ...where });
      }
      // series told apart by colour alone
      if (w.shelves.color.some((f) => f.type === "dimension") && !w.marks.showLabels && !w.marks.colorVisionMode && w.chartType !== "table") {
        add({ id: `colour:${w.id}`, severity: "tip", category: "accessibility", message: `${label(w)} on “${page.name}” tells its series apart by colour alone.`, fix: "Turn on data labels, or choose a colour-blind safe palette.", ...where });
      }
    }

    // two visuals on top of each other: the reading order is a guess, and one may hide the other
    const solid = visuals.filter((w) => !DECORATIVE.has(w.chartType) && !w.hidden);
    for (let i = 0; i < solid.length; i++) {
      for (let j = i + 1; j < solid.length; j++) {
        const area = overlapArea(solid[i], solid[j]);
        const smaller = Math.min(solid[i].width * solid[i].height, solid[j].width * solid[j].height);
        if (smaller > 0 && area / smaller > 0.2) add({ id: `overlap:${solid[i].id}:${solid[j].id}`, severity: "warning", category: "accessibility", message: `${label(solid[i])} and ${label(solid[j])} on “${page.name}” overlap.`, fix: "Move one of them.", pageId: page.id, widgetId: solid[j].id });
      }
    }

    // filters on fields that are not in the data, and picks that are personal data
    for (const c of page.filterConditions) {
      const fieldsOf = (datasetId: string | null | undefined) => (datasetId ? datasets.get(datasetId)?.headers : undefined);
      const targets = page.widgets.filter((w) => w.datasetId).map((w) => fieldsOf(w.datasetId)).filter((h): h is readonly string[] => !!h);
      const calcIds = new Set(calculated.flatMap((x) => [`__calc_${x.id}`, x.name]));
      if (targets.length > 0 && !c.field.includes("::group::") && !calcIds.has(c.field) && !targets.some((h) => h.includes(c.field))) {
        add({ id: `filter:${c.id}`, severity: "warning", category: "broken", message: `A filter on “${page.name}” is on ${c.field}, which none of its datasets has.`, fix: "Remove the filter or point it at a field that exists.", pageId: page.id });
      }
      if ((c.values ?? []).some((v) => PERSONAL.test(String(v)))) add({ id: `personal:${c.id}`, severity: "warning", category: "personal", message: `A filter on “${page.name}” picks ${c.field} values that look like email addresses or phone numbers.`, fix: "Remove the filter before sharing, or filter on something that is not personal.", pageId: page.id });
    }
    for (const w of page.widgets.filter((x) => x.chartType === "slicer")) {
      if ((w.sliceSelection ?? []).some((v) => PERSONAL.test(String(v)))) add({ id: `personal-slicer:${w.id}`, severity: "warning", category: "personal", message: `A slicer on “${page.name}” has picks that look like email addresses or phone numbers.`, fix: "Clear the slicer before sharing.", pageId: page.id, widgetId: w.id });
    }
  }

  // parameters and calculated fields nothing uses
  const everyExpression = calculated.map((c) => c.expression);
  const textOf = allWidgets.map(({ w }) => `${w.marks.title ?? ""} ${w.marks.text ?? ""}`).join(" ");
  for (const p of parameters) {
    const used =
      allWidgets.some(({ w }) => [...w.shelves.columns, ...w.shelves.rows, ...w.shelves.color].some((f) => f.paramId === p.id) || w.visibleWhen?.parameterId === p.id || w.marks.binsParamId === p.id) ||
      input.pages.some((pg) => pg.filterConditions.some((c) => c.topNParamId === p.id)) ||
      everyExpression.some((e) => expressionFieldNames(e).includes(p.name)) ||
      textOf.includes(`{${p.name}}`) || textOf.includes(`[${p.name}]`) || textOf.includes(`{{${p.name}}}`);
    if (!used) add({ id: `parameter:${p.id}`, severity: "tip", category: "unused", message: `The parameter “${p.name}” is not used by anything.`, fix: "Delete it, or use it in a visual or a formula." });
  }
  for (const c of calculated) {
    const id = `__calc_${c.id}`;
    const onShelf = allWidgets.some(({ w }) => Object.values(w.shelves).some((fields) => (fields as { id: string }[]).some((f) => f.id === id)));
    const inFormula = calculated.some((o) => o.id !== c.id && expressionFieldNames(o.expression).includes(c.name));
    const inFilter = input.pages.some((pg) => pg.filterConditions.some((f) => f.field === id || f.field === c.name)) || (input.globalFilters ?? []).some((f) => f.field === id || f.field === c.name);
    if (!onShelf && !inFormula && !inFilter) add({ id: `calc:${c.id}`, severity: "tip", category: "unused", message: `The calculated field “${c.name}” is not used by any visual.`, fix: "Delete it, or put it on a visual." });
  }
  const used = new Set(allWidgets.map(({ w }) => w.datasetId).filter((d): d is string => !!d));
  for (const d of input.datasets) if (!used.has(d.id)) add({ id: `dataset-unused:${d.id}`, severity: "tip", category: "unused", message: `The dataset “${d.name}” is not used by any visual.` });

  const order = { error: 0, warning: 1, tip: 2 } as const;
  issues.sort((a, b) => order[a.severity] - order[b.severity]);
  return {
    issues,
    summary: {
      pages: input.pages.length,
      visuals: allWidgets.length,
      hiddenVisuals: allWidgets.filter(({ w }) => w.hidden).length,
      filters: input.pages.reduce((n, p) => n + p.filterConditions.length, 0) + (input.globalFilters?.length ?? 0),
      parameters: parameters.length,
      calculatedFields: calculated.length,
      bookmarks: input.bookmarks?.length ?? 0,
      datasetsUsed: used.size,
    },
    readingOrder: input.pages.map((p) => ({ pageId: p.id, widgetIds: readingOrderOf(p.widgets.filter((w) => !w.hidden)) })),
  };
}
