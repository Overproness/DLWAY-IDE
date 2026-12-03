// dashboard/templates.ts
// Whole dashboards to start from. A template says which visuals a page has and what each is for (a trend over time, a split by category, the main number); the fields of the dataset
// are matched to those roles — the first date-like field is the time, the first text field the category, the first numbers the values — so the same template fits any table.
import { createShelfState, DEFAULT_MARKS, type DashboardWidget, type Field } from "./types";
import type { CanvasSize } from "./canvasView";

export interface TemplateRoles {
  /** A date or time field (a field whose name says date, month, year …, or the first one). */
  time?: Field;
  category?: Field;
  secondCategory?: Field;
  /** The numbers, most important first. */
  values: Field[];
}

const TIME_NAME = /(^|[^a-z])(date|datetime|time|month|year|quarter|week|day|period)([^a-z]|$)|(_|^)(dt|ts)(_|$)/i;

/** The roles a dataset's fields can play. The row count is never a value when there is a real number. */
export function pickRoles(dimensions: readonly Field[], measures: readonly Field[]): TemplateRoles {
  const real = measures.filter((m) => m.id !== "__rows__");
  const values = real.length > 0 ? real : [...measures];
  const time = dimensions.find((d) => TIME_NAME.test(d.name));
  const categories = dimensions.filter((d) => d !== time && !/(^|_)id$/i.test(d.name));
  return { time, category: categories[0], secondCategory: categories[1], values };
}

export interface DashboardTemplate {
  id: string;
  label: string;
  description: string;
  /** The visuals, placed on a page of this size. A visual whose fields the dataset does not have is left out. */
  build: (roles: TemplateRoles, page: CanvasSize, dataset: { id: string | null; name: string }, makeId: () => string) => DashboardWidget[];
}

type Place = { x: number; y: number; width: number; height: number };

function widget(chartType: string, makeId: () => string, datasetId: string | null, place: Place, shelves: Partial<DashboardWidget["shelves"]> = {}, marks: Partial<DashboardWidget["marks"]> = {}): DashboardWidget {
  return { id: makeId(), chartType, datasetId, shelves: { ...createShelfState(), ...shelves }, marks: { ...DEFAULT_MARKS, ...marks }, ...place };
}

const measureOf = (f: Field | undefined, agg: Field["agg"] = "sum"): Field[] => (f ? [{ ...f, agg }] : []);

/** A grid of cells on the page: `cols` across, with a title strip above, each cell `span` wide. */
function grid(page: CanvasSize, cols: number, rows: number, top = 70, gap = 14) {
  const w = (page.width - gap * (cols + 1)) / cols, h = (page.height - top - gap * (rows + 1)) / rows;
  return (col: number, row: number, spanCols = 1, spanRows = 1): Place => ({
    x: Math.round(gap + col * (w + gap)),
    y: Math.round(top + gap + row * (h + gap)),
    width: Math.round(w * spanCols + gap * (spanCols - 1)),
    height: Math.round(h * spanRows + gap * (spanRows - 1)),
  });
}

const heading = (title: string, page: CanvasSize, makeId: () => string, datasetId: string | null): DashboardWidget =>
  widget("textbox", makeId, datasetId, { x: 14, y: 12, width: page.width - 28, height: 48 }, {}, { text: title, textSize: 24, textBold: true });

export const DASHBOARD_TEMPLATES: DashboardTemplate[] = [
  {
    id: "executive-overview",
    label: "Executive overview",
    description: "A headline, three key numbers, the trend over time and the split by category.",
    build(roles, page, dataset, makeId) {
      const at = grid(page, 3, 3);
      const out: DashboardWidget[] = [heading(`${dataset.name}: overview`, page, makeId, dataset.id)];
      roles.values.slice(0, 3).forEach((v, i) => out.push(widget("card", makeId, dataset.id, at(i, 0), { rows: measureOf(v) }, { title: v.name })));
      if (roles.time && roles.values[0]) out.push(widget("line", makeId, dataset.id, at(0, 1, 3, 1), { columns: [roles.time], rows: measureOf(roles.values[0]) }, { title: `${roles.values[0].name} over time`, sortOrder: "axis-asc" }));
      if (roles.category && roles.values[0]) out.push(widget("bar", makeId, dataset.id, at(0, 2, 2, 1), { columns: [roles.category], rows: measureOf(roles.values[0]) }, { title: `${roles.values[0].name} by ${roles.category.name}`, sortOrder: "desc" }));
      if (roles.category && roles.values[0]) out.push(widget("donut", makeId, dataset.id, at(2, 2), { columns: [roles.category], rows: measureOf(roles.values[0]) }, { title: "Share" }));
      return out;
    },
  },
  {
    id: "explorer",
    label: "Explorer",
    description: "Slicers on top, a pivot table, a scatter of the first two numbers and a bar by category.",
    build(roles, page, dataset, makeId) {
      const at = grid(page, 3, 2, 120);
      const out: DashboardWidget[] = [heading(`${dataset.name}: explorer`, page, makeId, dataset.id)];
      const strip: Place[] = [0, 1, 2].map((i) => ({ x: 14 + i * Math.round((page.width - 28) / 3), y: 62, width: Math.round((page.width - 28) / 3) - 10, height: 50 }));
      [roles.category, roles.secondCategory, roles.time].forEach((f, i) => {
        if (f) out.push({ ...widget("slicer", makeId, dataset.id, strip[i], { columns: [f] }, { slicerStyle: "dropdown", title: f.name }) });
      });
      if (roles.category && roles.values[0]) out.push(widget("matrix", makeId, dataset.id, at(0, 0, 2, 1), { columns: [roles.category], rows: roles.values.slice(0, 3).map((v) => ({ ...v, agg: "sum" as const })), ...(roles.secondCategory ? { color: [roles.secondCategory] } : {}) }, { title: "Pivot" }));
      if (roles.values.length >= 2) out.push(widget("scatter", makeId, dataset.id, at(2, 0), { rows: measureOf(roles.values[0], "sum"), columns: measureOf(roles.values[1], "sum"), ...(roles.category ? { detail: [roles.category] } : {}) }, { title: `${roles.values[0].name} against ${roles.values[1].name}` }));
      if (roles.category && roles.values[0]) out.push(widget("column", makeId, dataset.id, at(0, 1, 3, 1), { columns: [roles.category], rows: measureOf(roles.values[0]) }, { title: `${roles.values[0].name} by ${roles.category.name}` }));
      return out;
    },
  },
  {
    id: "distribution",
    label: "Distribution analysis",
    description: "How a number is spread: a histogram, a box plot by category and the rows behind it.",
    build(roles, page, dataset, makeId) {
      const at = grid(page, 2, 2);
      const v = roles.values[0];
      const out: DashboardWidget[] = [heading(`${dataset.name}: distribution`, page, makeId, dataset.id)];
      if (v) out.push(widget("histogram", makeId, dataset.id, at(0, 0), { rows: measureOf(v, "sum") }, { title: `${v.name}: distribution` }));
      if (v && roles.category) out.push(widget("boxplot", makeId, dataset.id, at(1, 0), { columns: [roles.category], rows: measureOf(v, "sum") }, { title: `${v.name} by ${roles.category.name}` }));
      if (roles.category && roles.values.length > 0) out.push(widget("table", makeId, dataset.id, at(0, 1, 2, 1), { columns: [roles.category], rows: roles.values.slice(0, 4).map((m) => ({ ...m, agg: "sum" as const })) }, { title: "The numbers" }));
      return out;
    },
  },
  {
    id: "kpi-scorecard",
    label: "KPI scorecard",
    description: "Up to six key numbers as cards and one table that breaks them down by category.",
    build(roles, page, dataset, makeId) {
      const at = grid(page, 3, 3);
      const out: DashboardWidget[] = [heading(`${dataset.name}: scorecard`, page, makeId, dataset.id)];
      roles.values.slice(0, 6).forEach((v, i) => out.push(widget("card", makeId, dataset.id, at(i % 3, Math.floor(i / 3)), { rows: measureOf(v) }, { title: v.name })));
      if (roles.category) out.push(widget("table", makeId, dataset.id, at(0, 2, 3, 1), { columns: [roles.category], rows: roles.values.slice(0, 5).map((m) => ({ ...m, agg: "sum" as const })) }, { title: `By ${roles.category.name}` }));
      return out;
    },
  },
];

/** The widgets of a template for a dataset's fields, on a page of this size. */
export function buildFromTemplate(templateId: string, dimensions: readonly Field[], measures: readonly Field[], page: CanvasSize, dataset: { id: string | null; name: string }, makeId: () => string): DashboardWidget[] {
  const template = DASHBOARD_TEMPLATES.find((t) => t.id === templateId);
  if (!template) throw new Error(`There is no template "${templateId}".`);
  return template.build(pickRoles(dimensions, measures), page, dataset, makeId);
}
