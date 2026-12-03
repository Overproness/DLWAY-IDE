import { z } from "zod";
import { registerStudioCapability } from "./catalog";
import { getAsset, recordLineage, upsertAsset } from "@/lib/project-store";
import { writeAgentFile } from "./files";
import { agentHash, projectInputRevisions } from "./validation";
import type { DashboardWidget, ChartType } from "@/components/studio/dashboard/types";

const graphSchema = z.object({ nodes: z.array(z.object({ id: z.string(), type: z.string(), x: z.number(), y: z.number(), config: z.record(z.string(), z.union([z.string(), z.number()])) }).strict()).min(1).max(300), connections: z.array(z.object({ id: z.string(), fromNode: z.string(), fromPort: z.number().int().nonnegative(), toNode: z.string(), toPort: z.number().int().nonnegative() }).strict()).max(1000) }).strict();
export function registerDocumentCapabilities() {
  registerStudioCapability({ id: "models.catalog", domain: "modelBuilder", title: "Discover model layers and templates", description: "Find supported model nodes and parameter definitions by type/name query. Up to twenty matches. Complete template graphs are opt-in to keep model context bounded.", inputSchema: z.object({ query: z.string().max(200).default(""), limit: z.number().int().min(1).max(20).default(8), includeTemplates: z.boolean().default(false) }).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(input) {
      const [{ LAYER_REGISTRY }, { TEMPLATES }] = await Promise.all([import("@/components/studio/builder/layerRegistry"), import("@/components/studio/builder/templates")]);
      const terms = String(input.query).toLowerCase().split(/\s+/).filter(Boolean), matches = (text: string) => !terms.length || terms.some(term => text.toLowerCase().includes(term));
      return { outputs: { layers: LAYER_REGISTRY.filter(layer => matches(`${layer.type} ${layer.label} ${layer.category}`)).slice(0, Number(input.limit)).map(({ type, label, description, inputs, outputs, fields }) => ({ type, label, description, inputs, outputs, fields })), templates: TEMPLATES.filter(template => matches(`${template.name} ${template.category}`)).slice(0, input.includeTemplates ? 3 : 15).map(template => input.includeTemplates ? template : { name: template.name, description: template.description, category: template.category }) }, summary: "Loaded matching model definitions." };
    },
  });
  registerStudioCapability({ id: "models.save", domain: "modelBuilder", title: "Create model design", description: "Create a new editable Model Builder graph with explicit features/target and training settings. Does not train. Use a supported operation to train and evaluate.",
    inputSchema: z.object({ name: z.string().min(1).max(200), datasetId: z.string(), graph: graphSchema, epochs: z.number().int().min(1).max(10000).default(10), batchSize: z.number().int().min(1).max(65536).default(32), shuffle: z.boolean().default(true) }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      if (!getAsset(String(input.datasetId), ctx.projectId)) throw new Error("Dataset is outside this project.");
      const graph = graphSchema.parse(input.graph);
      const { getLayerDef } = await import("@/components/studio/builder/layerRegistry");
      const ids = new Set(graph.nodes.map(node => node.id));
      if (ids.size !== graph.nodes.length) throw new Error("Model node IDs must be unique.");
      for (const node of graph.nodes) if (!getLayerDef(node.type)) throw new Error(`Unsupported model layer: ${node.type}`);
      for (const edge of graph.connections) if (!ids.has(edge.fromNode) || !ids.has(edge.toNode)) throw new Error("A model connection references a missing node.");
      const [{ saveModelGraph }, { DEFAULT_TRAINING }] = await Promise.all([import("@/lib/ml/modelDesigns"), import("@/components/studio/builder/types")]);
      const asset = saveModelGraph(ctx.projectId, null, { graph, training: { ...DEFAULT_TRAINING, modelName: String(input.name), epochs: Number(input.epochs), batchSize: Number(input.batchSize), shuffle: Boolean(input.shuffle) }, gridSnap: true }, { activate: false, newId: `agent-model-${ctx.idempotencyKey}` });
      if (!asset) throw new Error("Model design could not be saved.");
      upsertAsset({ ...asset, inputs: [String(input.datasetId)], metadata: { ...asset.metadata, graph: { ...(asset.metadata.graph as object), datasetId: input.datasetId }, agentRunId: ctx.runId } }, ctx.projectId);
      recordLineage([String(input.datasetId)], asset.id, ctx.projectId);
      return { outputs: { assetId: asset.id }, artifacts: [{ label: asset.name, module: "modelBuilder", assetId: asset.id }], summary: "Saved an editable model design. Training has not run yet." };
    },
  });
  registerStudioCapability({ id: "dashboard.read", domain: "visuals", title: "Read dashboard", description: "Read the current dashboard layout, including unsaved user edits.", inputSchema: z.object({}).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(_, ctx) { const { currentDashboardDocument } = await import("@/lib/dashboard-store"); const document = currentDashboardDocument(ctx.projectId); return { outputs: { document, documentHash: await agentHash(document) }, summary: "Read the current dashboard." }; },
  });
  registerStudioCapability({ id: "dashboard.catalog", domain: "visuals", title: "Discover chart types", description: "Read the supported chart identifiers and descriptions before creating dashboard visuals.", inputSchema: z.object({}).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute() { const { CHART_REGISTRY } = await import("@/components/studio/chart-registry"); return { outputs: { charts: CHART_REGISTRY.filter(chart => !chart.comingSoon) }, summary: "Loaded supported dashboard chart types." }; },
  });
  const widgetSchema = z.object({ title: z.string().max(200), chartType: z.string().max(100), datasetId: z.string(), dimensions: z.array(z.string()).max(5), measures: z.array(z.object({ column: z.string(), aggregation: z.enum(["sum", "avg", "count", "distinct", "min", "max", "none"]) }).strict()).max(8) }).strict();
  registerStudioCapability({ id: "dashboard.addPage", domain: "visuals", title: "Create dashboard page", description: "Add an editable dashboard page with dataset-bound charts. Existing pages and unsaved edits are preserved. Uses real dataset columns and full-data dashboard aggregation.",
    inputSchema: z.object({ title: z.string().min(1).max(200), widgets: z.array(widgetSchema).min(1).max(30) }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      const { currentDashboardDocument, acceptExternalDashboard, saveDashboardDocument, saveDatasetPin } = await import("@/lib/dashboard-store");
      const { createDashboardPage, createShelfState, DEFAULT_MARKS } = await import("@/components/studio/dashboard/types");
      const { resolveDatasetVersion } = await import("@/lib/pipelines/assets/resolveDatasetVersion");
      const widgets = z.array(widgetSchema).parse(input.widgets);
      const { CHART_REGISTRY } = await import("@/components/studio/chart-registry");
      for (const widget of widgets) if (!CHART_REGISTRY.some(chart => chart.key === widget.chartType && !chart.comingSoon)) throw new Error(`Unsupported chart type ${widget.chartType}.`);
      const pins: { datasetId: string; versionId: string }[] = [];
      for (const widget of widgets) {
        const resolved = await resolveDatasetVersion(ctx.projectId, widget.datasetId, { policy: "latestReady" });
        if (!resolved.ok) throw new Error(resolved.message);
        const columns = new Set(resolved.version.schema?.columns.map(column => column.name) ?? []);
        for (const field of [...widget.dimensions, ...widget.measures.map(item => item.column)]) if (columns.size && !columns.has(field)) throw new Error(`Dashboard field ${field} does not exist in the bound dataset.`);
        pins.push({ datasetId: widget.datasetId, versionId: resolved.version.id });
      }
      const baseline = currentDashboardDocument(ctx.projectId);
      const page = createDashboardPage(String(input.title)); page.id = `agent-page-${ctx.idempotencyKey}`;
      page.widgets = widgets.map((widget, index): DashboardWidget => ({ id: `${page.id}-${index}`, datasetId: widget.datasetId, chartType: widget.chartType as ChartType,
        shelves: { ...createShelfState(), columns: widget.dimensions.map(name => ({ id: name, name, type: "dimension" })), rows: widget.measures.map(item => ({ id: item.column, name: item.column, type: "measure", agg: item.aggregation })) },
        marks: { ...DEFAULT_MARKS, title: widget.title }, altText: widget.title, x: (index % 2) * 600, y: Math.floor(index / 2) * 360, width: 580, height: 340 }));
      const document = baseline ?? { pages: [], activePageId: page.id, globalFilters: [], bookmarks: [], parameters: [], calculatedFields: [], fieldTypeOverrides: {} };
      const merged = acceptExternalDashboard(ctx.projectId, { ...document, pages: [...document.pages.filter(item => item.id !== page.id), page], activePageId: page.id }, baseline);
      saveDashboardDocument(merged, ctx.projectId);
      for (const pin of pins) saveDatasetPin(pin.datasetId, pin.versionId, ctx.projectId);
      recordLineage(pins.map(pin => pin.versionId), "visual-report-main", ctx.projectId);
      return { outputs: { pageId: page.id, assetId: "visual-report-main" }, writtenRevisions: await projectInputRevisions(ctx.projectId, ["visual-report-main"]), artifacts: [{ label: page.name, module: "visuals", assetId: "visual-report-main" }], summary: `Created ${widgets.length} dataset-bound visuals while preserving existing pages.` };
    },
  });
  const metricSchema = z.object({ key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), label: z.string().max(200), datasetId: z.string(), versionId: z.string(), column: z.string(), aggregation: z.enum(["sum", "avg", "count", "min", "max"]) }).strict();
  registerStudioCapability({ id: "report.create", domain: "visuals", title: "Create validated report", description: "Compute metrics against full pinned datasets and create an editable Markdown report. Use {{metric:key}} placeholders in narrative text; values are substituted from actual computations. Returns metrics and report path.",
    inputSchema: z.object({ title: z.string().min(1).max(200), path: z.string().min(1).max(300), sections: z.array(z.object({ heading: z.string().max(200), text: z.string().max(10000) }).strict()).min(1).max(30), metrics: z.array(metricSchema).min(1).max(100), limitations: z.array(z.string().max(1000)).max(30).default([]) }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      const { openStepEngine } = await import("@/lib/jobs/handlers/pipelineStep");
      const { resolveDatasetVersion } = await import("@/lib/pipelines/assets/resolveDatasetVersion");
      const { registerDatasetVersionTable } = await import("@/lib/pipelines/assets/registerDatasetVersionTable");
      const { quoteIdent } = await import("@/lib/dataHub/engine/sql");
      const engine = await openStepEngine(), metrics: Record<string, unknown> = {}, sources: string[] = [];
      try {
        for (const metric of z.array(metricSchema).parse(input.metrics)) {
          const resolved = await resolveDatasetVersion(ctx.projectId, metric.datasetId, { policy: "pinned", versionId: metric.versionId });
          if (!resolved.ok) throw new Error(resolved.message);
          const table = await registerDatasetVersionTable(ctx.projectId, resolved.version, engine, `agent-report-${metric.key}`);
          const result = await engine.query(`SELECT ${metric.aggregation}(${metric.column === "*" && metric.aggregation === "count" ? "*" : quoteIdent(metric.column)}) AS value FROM ${table}`);
          metrics[metric.key] = result.rows[0]?.[0] ?? null;
          sources.push(`${metric.label}: dataset ${metric.datasetId}, version ${metric.versionId}, ${metric.aggregation}(${metric.column})`);
        }
      } finally { await engine.close(); }
      const substitute = (text: string) => text.replace(/\{\{metric:([a-zA-Z][a-zA-Z0-9_]*)\}\}/g, (_, key: string) => { if (!(key in metrics)) throw new Error(`Unknown report metric ${key}.`); return String(metrics[key] ?? "Unavailable"); });
      const sections = input.sections as { heading: string; text: string }[];
      const content = `# ${input.title}\n\n${sections.map(section => `## ${section.heading}\n\n${substitute(section.text)}`).join("\n\n")}\n\n## Computed metrics\n\n${Object.entries(metrics).map(([key, value]) => `- ${key}: ${value ?? "Unavailable"}`).join("\n")}\n\n## Sources and reproducibility\n\n${sources.map(source => `- ${source}`).join("\n")}\n\n## Limitations\n\n${(input.limitations as string[]).map(item => `- ${item}`).join("\n") || "No additional limitations specified."}\n`;
      const saved = await writeAgentFile(ctx, String(input.path), content);
      return { outputs: { ...saved, metrics, completeness: "full" }, artifacts: [{ label: String(input.title), module: "code", ...saved }], summary: "Saved a report with computed metrics and pinned source references." };
    },
  });
}
