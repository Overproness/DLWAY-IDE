import { z } from "zod";
import { getAsset, recordLineage, upsertAsset } from "@/lib/project-store";
import { registerStudioCapability } from "./catalog";
import { openStudioDb } from "@/lib/idb/schema";
import { get } from "@/lib/idb/db";
import type { Dataset, DatasetVersion } from "@/lib/dataHub/model/types";
import type { PreprocessingPipeline } from "@/lib/ml/preprocessing/types";

/** The dataset and pinned version a `datasetId` names. The Studio Agent's attach list offers a dataset's versions too ("qa.csv, v1"), so a model hands
 *  their id over as the dataset: that is read as that version of its dataset, not refused as "No dataset". */
export async function datasetAndVersionOf(datasetId: string, versionId?: string): Promise<{ datasetId: string; versionId?: string }> {
  if (versionId) return { datasetId, versionId };
  const version = await get<DatasetVersion>(await openStudioDb(), "versions", datasetId);
  return version?.datasetId && version.datasetId !== datasetId ? { datasetId: version.datasetId, versionId: version.id } : { datasetId };
}

export const transformStepsSchema = z.array(z.object({ id: z.string().min(1), transformId: z.string().min(1), params: z.record(z.string(), z.unknown()), enabled: z.boolean().default(true) }).strict()).max(100);
export async function assertTransformSteps(steps: z.infer<typeof transformStepsSchema>, surface: "dataHub" | "prepflow") {
  await import("@/lib/ml/preprocessing/transforms");
  const { isTransformOnSurface } = await import("@/lib/ml/preprocessing/surfaces");
  if (new Set(steps.map(step => step.id)).size !== steps.length) throw new Error("Step ids must be unique.");
  for (const step of steps) if (!isTransformOnSurface(step.transformId, surface)) throw new Error(`${step.transformId} does not belong in ${surface === "dataHub" ? "Transform" : "PrepFlow"}.`);
}
export function registerDataCapabilities() {
  registerStudioCapability({ id: "data.profile", domain: "dataHub", title: "Inspect dataset", description: "Read a pinned dataset's schema and full-data aggregate statistics. Samples are excluded unless enabled in global AI settings. Never returns full rows.",
    inputSchema: z.object({ datasetId: z.string(), versionId: z.string().optional() }).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(given, ctx) {
      const named = await datasetAndVersionOf(String(given.datasetId), given.versionId ? String(given.versionId) : undefined);
      const input = { ...given, ...named };
      const { resolveDatasetVersion } = await import("@/lib/pipelines/assets/resolveDatasetVersion");
      const resolved = await resolveDatasetVersion(ctx.projectId, String(input.datasetId), input.versionId ? { policy: "pinned", versionId: String(input.versionId) } : { policy: "latestReady" });
      if (!resolved.ok) throw new Error(resolved.message);
      const { effectiveLabelOf, masksOf } = await import("@/lib/governance/assets");
      const { isSensitive } = await import("@/lib/governance/labels");
      const { effectivePrivacyOf } = await import("@/lib/governance/assets");
      if (ctx.policy.mode === "normal" && (isSensitive(effectiveLabelOf(ctx.projectId, String(input.datasetId))) || effectivePrivacyOf(ctx.projectId, String(input.datasetId)) === "private")) throw new Error("Sensitive/private dataset content is excluded from external AI context.");
      const { openStepEngine } = await import("@/lib/jobs/handlers/pipelineStep");
      const { registerDatasetVersionTable } = await import("@/lib/pipelines/assets/registerDatasetVersionTable");
      const { quoteIdent } = await import("@/lib/dataHub/engine/sql");
      const engine = await openStepEngine();
      try {
        const table = await registerDatasetVersionTable(ctx.projectId, resolved.version, engine, `agent-profile-${ctx.stepId}`);
        const schema = await engine.query(`SELECT * FROM ${table} LIMIT 0`);
        const excluded = new Set([...ctx.policy.controls.excludedColumns, ...masksOf(String(input.datasetId), ctx.projectId).map(rule => rule.column)]);
        const columns = schema.columns.filter(column => !excluded.has(column.name) && !/password|secret|token|api.?key|email|phone|ssn|credit.?card/i.test(column.name));
        const counts = await engine.query(`SELECT count(*) AS rows${columns.map((column, i) => `, count(${quoteIdent(column.name)}) AS n${i}, count(DISTINCT ${quoteIdent(column.name)}) AS d${i}`).join("")} FROM ${table}`);
        const row = counts.rows[0] ?? [];
        const profile = columns.map((column, index) => ({ name: column.name, type: column.type, nulls: Number(row[0]) - Number(row[1 + 2 * index]), distinct: Number(row[2 + 2 * index]) }));
        const sample: Record<string, unknown>[] = [];
        if (ctx.policy.controls.shareSamples && ctx.policy.controls.sampleRows > 0 && columns.length) {
          const result = await engine.query(`SELECT ${columns.map(column => quoteIdent(column.name)).join(", ")} FROM ${table} LIMIT ${ctx.policy.controls.sampleRows}`);
          for (const values of result.rows) {
            const next = Object.fromEntries(columns.map((column, i) => [column.name, values[i]]));
            if (new TextEncoder().encode(JSON.stringify([...sample, next])).byteLength > ctx.policy.controls.sampleBytes) break;
            sample.push(next);
          }
        }
        return { outputs: { datasetId: input.datasetId, versionId: resolved.version.id, rows: Number(row[0]), completeness: "full", columns: profile, ...(sample.length ? { sample, sampleOnly: true } : {}) }, summary: `Profiled ${Number(row[0]).toLocaleString()} rows; ${columns.length} permitted columns.` };
      } finally { await engine.close(); }
    },
  });
  for (const surface of ["dataHub", "prepflow"] as const) registerStudioCapability({
    id: surface === "dataHub" ? "transform.tools" : "prepflow.tools", domain: surface === "dataHub" ? "dataHub" : "prepFlow", title: `${surface === "dataHub" ? "Transform" : "PrepFlow"} operations`,
    description: "List the real operations owned by this module. Supply up to ten ids for exact parameter definitions before creating steps.", inputSchema: z.object({ ids: z.array(z.string()).max(10).default([]) }).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(input) {
      await import("@/lib/ml/preprocessing/transforms");
      const { getTransformsForSurface } = await import("@/lib/ml/preprocessing/surfaces");
      const ids = input.ids as string[];
      return { outputs: { tools: getTransformsForSurface(surface).filter(transform => !ids.length || ids.includes(transform.id)).map(transform => ({ id: transform.id, name: transform.name, description: transform.description, ...(ids.length ? { paramsSchema: transform.paramsSchema } : {}) })) }, summary: "Loaded available operations and selected parameter definitions." };
    },
  });
  registerStudioCapability({ id: "transform.saveRecipe", domain: "dataHub", title: "Save Transform recipe", description: "Create an editable table-shaping recipe. Returns assetId for operation.dataHub.applyRecipe. ML preprocessing is rejected here.",
    inputSchema: z.object({ name: z.string().min(1).max(200), datasetId: z.string(), versionId: z.string(), steps: transformStepsSchema }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      const steps = transformStepsSchema.parse(input.steps); await assertTransformSteps(steps, "dataHub");
      const dataset = await get<Dataset>(await openStudioDb(), "datasets", String(input.datasetId));
      if (dataset?.projectId !== ctx.projectId) throw new Error("Dataset is outside this project.");
      const { resolveDatasetVersion } = await import("@/lib/pipelines/assets/resolveDatasetVersion");
      const resolved = await resolveDatasetVersion(ctx.projectId, dataset.id, { policy: "pinned", versionId: String(input.versionId) });
      if (!resolved.ok) throw new Error(resolved.message);
      const now = Date.now();
      const pipeline: PreprocessingPipeline = { id: ctx.idempotencyKey, name: String(input.name), steps, fittedStates: {}, version: 1, createdAt: now, updatedAt: now };
      const { saveTransformRecipe } = await import("@/lib/dataHub/transform/recipeStore");
      const saved = await saveTransformRecipe({ projectId: ctx.projectId, datasetId: dataset.id, baseVersionId: resolved.version.id, pipeline });
      return { outputs: saved, artifacts: [{ label: String(input.name), assetId: saved.assetId, module: "dataHub" }], summary: "Saved an editable Transform recipe." };
    },
  });
  registerStudioCapability({ id: "prepflow.save", domain: "prepFlow", title: "Save preprocessing flow", description: "Create an editable ML preprocessing graph. For learned preprocessing, execute ml.splitDataset then ml.fitPreprocessing on training rows and apply the fitted result to held-out rows.",
    inputSchema: z.object({ name: z.string().min(1).max(200), datasetId: z.string(), steps: transformStepsSchema, targetColumns: z.array(z.string()).default([]) }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      const steps = transformStepsSchema.parse(input.steps); await assertTransformSteps(steps, "prepflow");
      if (!getAsset(String(input.datasetId), ctx.projectId)) throw new Error("Dataset does not exist in this project.");
      const source = { id: "source", type: "sourceNode", position: { x: 0, y: 100 }, data: { kind: "source" as const, datasetId: String(input.datasetId), datasetName: getAsset(String(input.datasetId), ctx.projectId)!.name } };
      const nodes = [source, ...steps.map((step, i) => ({ id: step.id, type: "stepNode", position: { x: (i + 1) * 250, y: 100 }, data: { kind: "step" as const, transformId: step.transformId, params: step.params, enabled: step.enabled, status: "configured" as const } }))];
      const edges = nodes.slice(1).map((node, i) => ({ id: `edge-${i}`, source: nodes[i].id, target: node.id }));
      const { serializeGraph } = await import("@/lib/ml/preprocessing/graph/graphSerialization");
      const assetId = `agent-flow-${ctx.idempotencyKey}`;
      const asset = upsertAsset({ id: assetId, type: "prepFlow", module: "prepFlow", name: String(input.name), status: "ready", inputs: [String(input.datasetId)], metadata: { graph: { ...serializeGraph(nodes, edges), outputNodeId: nodes[nodes.length - 1].id, primarySourceDatasetId: input.datasetId, targetColumns: input.targetColumns }, agentRunId: ctx.runId } }, ctx.projectId);
      if (!asset) throw new Error("Could not save the preprocessing flow.");
      recordLineage([String(input.datasetId)], asset.id, ctx.projectId);
      return { outputs: { assetId: asset.id }, artifacts: [{ label: asset.name, assetId: asset.id, module: "prepFlow" }], summary: "Saved an editable ML preprocessing flow." };
    },
  });
}
