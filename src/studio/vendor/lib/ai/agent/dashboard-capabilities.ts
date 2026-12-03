import { z } from "zod";
import { registerStudioCapability } from "./catalog";
import { agentHash, projectInputRevisions } from "./validation";

const filterSchema = z.object({ id: z.string(), field: z.string(), fieldType: z.enum(["dimension", "measure"]), op: z.enum(["in", "not_in", "contains", "starts_with", "ends_with", "is_blank", "not_blank", "gt", "gte", "lt", "lte", "between", "date_range", "top_n"]), scope: z.enum(["visual", "visuals", "page", "all_pages", "dataset"]), values: z.array(z.union([z.string(), z.number()])).max(200).optional(), numValue: z.number().optional(), numValue2: z.number().optional(), topN: z.number().int().positive().max(10000).optional(), topNMeasure: z.string().optional(), widgetId: z.string().optional(), widgetIds: z.array(z.string()).optional(), datasetId: z.string().optional() }).strict();
const calculatedSchema = z.object({ id: z.string(), name: z.string().min(1).max(200), expression: z.string().min(1).max(10000), resultType: z.enum(["measure", "dimension"]), datasetId: z.string() }).strict();
const parameterSchema = z.object({ id: z.string(), name: z.string().min(1).max(200), kind: z.enum(["number", "list", "text", "boolean", "date", "datetime", "set"]), currentValue: z.union([z.string(), z.number()]), numberRange: z.object({ min: z.number(), max: z.number(), step: z.number().positive() }).strict().optional(), listValues: z.array(z.string()).max(200).optional(), members: z.array(z.string()).max(200).optional() }).strict();
const mergeIds = <T extends { id: string }>(current: T[], incoming: T[]) => [...current.filter(item => !incoming.some(next => next.id === item.id)), ...incoming];
export function registerDashboardCapabilities() {
  registerStudioCapability({ id: "dashboard.configure", domain: "visuals", title: "Configure dashboard analysis", description: "Add or update dataset-bound measures, filters and parameters in an existing dashboard. Supply expectedDocumentHash from dashboard.read to protect unsaved manual edits. Omitted controls and pages are preserved.",
    inputSchema: z.object({ expectedDocumentHash: z.string(), pageId: z.string().optional(), globalFilters: z.array(filterSchema).max(100).default([]), pageFilters: z.array(filterSchema).max(100).default([]), calculatedFields: z.array(calculatedSchema).max(100).default([]), parameters: z.array(parameterSchema).max(100).default([]) }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      const dashboard = await import("@/lib/dashboard-store"); const baseline = dashboard.currentDashboardDocument(ctx.projectId); if (!baseline) throw new Error("Create a dashboard before configuring it.");
      if (await agentHash(baseline) !== input.expectedDocumentHash) throw new Error("DASHBOARD_CONFLICT: the dashboard changed since it was reviewed.");
      const fields = z.array(calculatedSchema).parse(input.calculatedFields), globals = z.array(filterSchema).parse(input.globalFilters), filters = z.array(filterSchema).parse(input.pageFilters), parameters = z.array(parameterSchema).parse(input.parameters);
      if (filters.length && !baseline.pages.some(page => page.id === input.pageId)) throw new Error("Select an existing page for its filters.");
      const { getAsset } = await import("@/lib/project-store");
      const { parseExpression } = await import("@/lib/formula/engine");
      for (const field of fields) { if (!getAsset(field.datasetId, ctx.projectId)) throw new Error("Calculated field dataset is outside this project."); parseExpression(field.expression); }
      for (const filter of [...globals, ...filters]) {
        if (filter.datasetId && !getAsset(filter.datasetId, ctx.projectId)) throw new Error("Filter dataset is outside this project.");
        if (filter.widgetId && !baseline.pages.some(page => page.widgets.some(widget => widget.id === filter.widgetId))) throw new Error("Filter references a missing visual.");
      }
      // Validate again immediately before the synchronous mutation, after lazy imports.
      if (await agentHash(dashboard.currentDashboardDocument(ctx.projectId)) !== input.expectedDocumentHash) throw new Error("DASHBOARD_CONFLICT: edits arrived while validating the dashboard.");
      const document = { ...baseline, globalFilters: mergeIds(baseline.globalFilters, globals), calculatedFields: mergeIds(baseline.calculatedFields, fields), parameters: mergeIds(baseline.parameters, parameters), pages: baseline.pages.map(page => page.id === input.pageId ? { ...page, filterConditions: mergeIds(page.filterConditions ?? [], filters) } : page) };
      const saved = dashboard.acceptExternalDashboard(ctx.projectId, document, baseline); dashboard.saveDashboardDocument(saved, ctx.projectId);
      return { outputs: { assetId: "visual-report-main", documentHash: await agentHash(saved) }, writtenRevisions: await projectInputRevisions(ctx.projectId, ["visual-report-main"]), artifacts: [{ label: "Dashboard controls", assetId: "visual-report-main", module: "visuals" }], summary: "Saved measures, filters and parameters while preserving other dashboard work." };
    },
  });
  registerStudioCapability({ id: "dashboard.updateWidget", domain: "visuals", title: "Edit dashboard visual", description: "Update an existing chart's title, chart type or layout, guarded by the exact reviewed dashboard hash. Bindings are preserved; new dataset-bound charts use dashboard.addPage.", inputSchema: z.object({ expectedDocumentHash: z.string(), widgetId: z.string(), title: z.string().max(200).optional(), chartType: z.string().optional(), x: z.number().nonnegative().optional(), y: z.number().nonnegative().optional(), width: z.number().min(80).max(5000).optional(), height: z.number().min(80).max(5000).optional() }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      const dashboard = await import("@/lib/dashboard-store"); const baseline = dashboard.currentDashboardDocument(ctx.projectId);
      if (!baseline || await agentHash(baseline) !== input.expectedDocumentHash) throw new Error("DASHBOARD_CONFLICT: inspect the current dashboard before editing it.");
      const { CHART_REGISTRY } = await import("@/components/studio/chart-registry");
      if (input.chartType && !CHART_REGISTRY.some(chart => chart.key === input.chartType && !chart.comingSoon)) throw new Error("Unsupported chart type.");
      let found = false;
      const document = { ...baseline, pages: baseline.pages.map(page => ({ ...page, widgets: page.widgets.map(widget => { if (widget.id !== input.widgetId) return widget; found = true; return { ...widget, ...(input.title !== undefined ? { marks: { ...widget.marks, title: String(input.title) } } : {}), ...(input.chartType ? { chartType: input.chartType as typeof widget.chartType } : {}), ...Object.fromEntries(["x", "y", "width", "height"].filter(key => input[key] !== undefined).map(key => [key, input[key]])) }; }) })) };
      if (!found) throw new Error("The visual is unavailable.");
      const saved = dashboard.acceptExternalDashboard(ctx.projectId, document, baseline); dashboard.saveDashboardDocument(saved, ctx.projectId);
      return { outputs: { documentHash: await agentHash(saved) }, writtenRevisions: await projectInputRevisions(ctx.projectId, ["visual-report-main"]), artifacts: [{ label: "Edited dashboard", assetId: "visual-report-main", module: "visuals" }], summary: "Updated the reviewed dashboard visual." };
    },
  });
}
