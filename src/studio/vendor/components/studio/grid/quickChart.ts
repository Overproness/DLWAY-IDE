// components/studio/grid/quickChart.ts
// A chart suggested by Quick Analysis as a visual of the project's dashboard: the fields on the shelves, on the page that is open (or a new one).
import { createDashboardPage, createShelfState, DEFAULT_MARKS, type DashboardWidget, type Field } from "../dashboard/types";
import type { DashboardDocument } from "../../../lib/dashboard-store";
import type { QuickAnalysis } from "./special";

export function quickChartWidget(chart: QuickAnalysis["charts"][number], datasetId: string, at: { x: number; y: number }, makeId: () => string): DashboardWidget {
  const shelves = createShelfState();
  if (chart.dimension) shelves.columns = [{ id: chart.dimension, name: chart.dimension, type: "dimension" } as Field];
  const measures = chart.measures.map((m): Field => ({ id: m, name: m, type: "measure", agg: "sum" }));
  if (chart.chartType === "scatter") shelves.rows = measures.slice(0, 2);
  else shelves.rows = measures;
  return { id: makeId(), datasetId, chartType: chart.chartType as DashboardWidget["chartType"], shelves, marks: { ...DEFAULT_MARKS, title: chart.label }, x: at.x, y: at.y, width: 420, height: 280 } as DashboardWidget;
}

/** The dashboard document with the visual added at the bottom of its open page; a new document when the project has none. */
export function withQuickChart(doc: DashboardDocument | null, widget: DashboardWidget): DashboardDocument {
  if (!doc) {
    const page = { ...createDashboardPage("Dashboard 1"), widgets: [widget] };
    return { pages: [page], activePageId: page.id, globalFilters: [], bookmarks: [], parameters: [], calculatedFields: [], fieldTypeOverrides: {} };
  }
  const activeId = doc.pages.some((p) => p.id === doc.activePageId) ? doc.activePageId : doc.pages[0].id;
  return {
    ...doc,
    pages: doc.pages.map((p) => (p.id === activeId ? { ...p, widgets: [...p.widgets, { ...widget, y: Math.max(0, ...p.widgets.map((w) => w.y + w.height)) + 16 }] } : p)),
  };
}
