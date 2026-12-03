// Executes a saved PrepFlow graph headlessly against explicitly pinned/latest dataset versions —
// the "Preparation: execute saved PrepFlow" node from the plan's catalogue (§8.5), and (for free)
// the "Validation: data-quality report; assert metric threshold" one too: PrepFlow already has
// real, registered assertion transforms (assert-not-null, assert-range, assert-unique) that set
// TransformResult.assertionPassed, and graphRunner.ts already converts a failed assertion into a
// per-node {status:"error"} — this adapter just needs to propagate that correctly, so no separate
// validation adapter is built.
//
// v2: multi-source. `config.sources` binds every source node of the saved graph (keyed by its node
// id) to a dataset and a version policy. Every source must be bound: runGraph silently skips any
// node downstream of an unseeded source, so a missing binding would otherwise turn into a graph
// that "succeeds" without producing its output. The result is published into a dedicated output
// dataset (see assets/outputDataset.ts) and never into one of the sources.
//
// Self-registers the transform registry (see the import below) so this adapter works even if
// PrepFlow's own editor was never opened this session — a pipeline run must not depend on which
// panels happen to be open, matching the plan's own "no active-UI dependencies" framing.
import "@/lib/ml/preprocessing/transforms/index";

import { getAsset } from "@/lib/project-store";
import { ensureCustomStepsRegistered } from "@/lib/ml/preprocessing/customSteps/store";
import { runGraph, type GraphRunCallbacks } from "@/lib/ml/preprocessing/graph/graphRunner";
import { deserializeGraph, type SerializedGraph } from "@/lib/ml/preprocessing/graph/graphSerialization";
import { isSourceNode, type NodeResult } from "@/lib/ml/preprocessing/graph/types";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { resolveDatasetVersion, type DatasetVersionPolicy } from "../assets/resolveDatasetVersion";
import { prepFlowGraphAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateIssue, ValidateResult } from "../types";

export interface PrepFlowSourceBinding {
  datasetId: string;
  policy: DatasetVersionPolicy;
}

export interface PrepFlowGraphAdapterConfig {
  projectId: string;
  prepFlowAssetId: string;
  /** Keyed by the saved graph's source node id. */
  sources: Record<string, PrepFlowSourceBinding>;
  /** Where the result goes; defaults to a dedicated dataset for this node. */
  output?: DatasetOutputPolicy;
}

/** The shape PrepFlowPanel's handleSave saves at a `prepFlow` asset's `metadata.graph` — a
 *  SerializedGraph plus the fields this adapter (and the editor's node-config sheet) need beyond
 *  what serializeGraph itself produces. `outputNodeId` is a STEP node id (the same "displayNodeId"
 *  concept PrepFlowPanel's own flatten path already uses) — never an "output"-kind node, since
 *  those are pure materialize markers runGraph never computes a result for. */
export interface SavedPrepFlowGraph extends SerializedGraph {
  outputNodeId?: string;
  targetColumns?: string[];
  primarySourceDatasetId?: string;
}

type LoadedGraph =
  | { ok: true; raw: SavedPrepFlowGraph & { outputNodeId: string }; deserialized: NonNullable<ReturnType<typeof deserializeGraph>>; assetName: string }
  | { ok: false; message: string };

export function loadSavedGraph(projectId: string, prepFlowAssetId: string, pinned?: Record<string, unknown>): LoadedGraph {
  const asset = getAsset(prepFlowAssetId, projectId);
  const raw = (pinned?.[prepFlowAssetId] ?? asset?.metadata?.graph) as SavedPrepFlowGraph | undefined;
  if (!raw) return { ok: false, message: `PrepFlow asset "${prepFlowAssetId}" has no saved graph, re-save it from the PrepFlow editor.` };
  if (!raw.outputNodeId) return { ok: false, message: `PrepFlow asset "${prepFlowAssetId}"'s saved graph has no designated output node.` };
  const deserialized = deserializeGraph(raw);
  if (!deserialized) return { ok: false, message: `PrepFlow asset "${prepFlowAssetId}"'s saved graph is invalid.` };
  return { ok: true, raw: raw as SavedPrepFlowGraph & { outputNodeId: string }, deserialized, assetName: asset?.name ?? "PrepFlow" };
}

/** The version a source reads: the one the step wired into "after" just made, when it is a version of the same dataset; otherwise what the binding says. */
export function versionPolicyFor(binding: PrepFlowSourceBinding, after: ArtifactReference | undefined): DatasetVersionPolicy {
  return after?.kind === "Dataset" && after.assetId === binding.datasetId && after.versionId ? { policy: "pinned", versionId: after.versionId } : binding.policy;
}

/** Every source node must be bound and no binding may point at a node the graph doesn't have. */
function bindingIssues(sourceNodeIds: string[], sources: Record<string, PrepFlowSourceBinding>): string[] {
  const issues: string[] = [];
  for (const id of sourceNodeIds) {
    if (!sources[id]) issues.push(`Source "${id}" has no dataset bound to it.`);
  }
  for (const id of Object.keys(sources)) {
    if (!sourceNodeIds.includes(id)) issues.push(`A dataset is bound to "${id}", which is not a source of this PrepFlow graph.`);
  }
  return issues;
}

export const prepFlowGraphAdapter: OperationAdapter<PrepFlowGraphAdapterConfig> = {
  operationId: "prepFlow.runGraph",
  operationVersion: 2,
  owningModule: "prepFlow",
  // "after" is optional and changes nothing for a step that does not use it: wire a step that makes a dataset (a recording, an upsert) into it, and this one runs
  // after it and reads THAT version of the dataset for every source bound to the same dataset, rather than whichever is the latest when this step starts.
  inputPorts: [{ name: "after", kind: "Dataset", required: false }],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: PrepFlowGraphAdapterConfig): Promise<ValidateResult> {
    const parsed = prepFlowGraphAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const graph = loadSavedGraph(config.projectId, config.prepFlowAssetId);
    if (!graph.ok) return { ok: false, issues: [{ severity: "error", message: graph.message }] };

    const issues: ValidateIssue[] = [];
    const sourceNodeIds = graph.deserialized.nodes.filter(isSourceNode).map((n) => n.id);
    for (const message of bindingIssues(sourceNodeIds, config.sources)) issues.push({ severity: "error", message });
    for (const [sourceNodeId, binding] of Object.entries(config.sources)) {
      if (!sourceNodeIds.includes(sourceNodeId)) continue;
      const resolved = await resolveDatasetVersion(config.projectId, binding.datasetId, binding.policy);
      if (!resolved.ok) issues.push({ severity: "error", message: `Source "${sourceNodeId}": ${resolved.message}` });
    }
    if (config.output?.mode === "existing") {
      const target = await getDatasetRow(config.projectId, config.output.datasetId);
      if (!target || target.deletedAt) issues.push({ severity: "error", message: `Output dataset "${config.output.datasetId}" doesn't exist in this project.` });
      else if (Object.values(config.sources).some((s) => s.datasetId === target.id)) {
        issues.push({ severity: "error", message: `The output can't go into "${target.name}", one of this graph's own sources.` });
      }
    }
    return { ok: issues.every((i) => i.severity !== "error"), issues };
  },

  async execute(ctx: ExecuteContext<PrepFlowGraphAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("prepFlowGraphAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    // A flow may use steps a person wrote: they are put in the registry first, as the PrepFlow tab does.
    await ensureCustomStepsRegistered(config.projectId).catch(() => []);
    const graph = loadSavedGraph(config.projectId, config.prepFlowAssetId, ctx.pinnedAssets);
    if (!graph.ok) return fail(graph.message);
    const { raw, deserialized } = graph;

    const sourceNodes = deserialized.nodes.filter(isSourceNode);
    const missing = bindingIssues(sourceNodes.map((n) => n.id), config.sources);
    if (missing.length > 0) return fail(missing[0]);

    // Pre-seeded with every resolved source, then mutated in place by onNodeResult as runGraph
    // computes each step — runGraph itself only ever returns Promise<void>, so this callback is
    // the only way to observe results (it operates on its own internal copy of what's passed in).
    const capturedResults: Record<string, NodeResult> = {};
    const inputDatasetIds: string[] = [];
    const inputVersionIds: string[] = [];
    for (const [index, sourceNode] of sourceNodes.entries()) {
      const binding = config.sources[sourceNode.id];
      const resolved = await resolveDatasetVersion(config.projectId, binding.datasetId, versionPolicyFor(binding, ctx.inputs.after));
      if (!resolved.ok) return fail(`Source "${sourceNode.data.datasetName || sourceNode.id}": ${resolved.message}`);
      let tableSql: string;
      try {
        tableSql = await registerDatasetVersionTable(config.projectId, resolved.version, engine, `pipe-prepflow-${ctx.runId}-${ctx.nodeId}-s${index}`);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      capturedResults[sourceNode.id] = { status: "ok", df: engineResultToDataFrame(await engine.query(`SELECT * FROM ${tableSql}`)), log: [] };
      inputDatasetIds.push(binding.datasetId);
      inputVersionIds.push(resolved.version.id);
    }

    const callbacks: GraphRunCallbacks = {
      onNodeResult: (nodeId, result) => {
        capturedResults[nodeId] = result;
      },
      onNodeStatus: () => {},
    };

    try {
      // Cycle detection and an unknown transform id both throw synchronously from inside runGraph
      // itself (outside its own per-node try/catch) — this catch turns either into an adapter
      // failure rather than an unhandled rejection.
      await runGraph(deserialized.nodes, deserialized.edges, capturedResults, callbacks, raw.targetColumns);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }

    const outputResult = capturedResults[raw.outputNodeId];
    if (!outputResult || outputResult.status !== "ok") {
      return fail(
        outputResult?.status === "error"
          ? outputResult.error
          : `PrepFlow graph's output node "${raw.outputNodeId}" never produced a result, check its inputs are all connected and configured.`,
      );
    }

    let outputDatasetId: string;
    try {
      const primarySourceId = raw.primarySourceDatasetId && inputDatasetIds.includes(raw.primarySourceDatasetId) ? raw.primarySourceDatasetId : inputDatasetIds[0];
      const resolvedOutput = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "preprocessing_output",
        defaultName: `${graph.assetName} output`,
        inputDatasetIds,
        inheritMlSchemaFrom: primarySourceId,
      });
      outputDatasetId = resolvedOutput.datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }

    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
      datasetId: outputDatasetId,
      df: outputResult.df,
      createdBy: "prepflow",
      inputVersionIds,
    });

    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: outputDatasetId,
      versionId: version.id,
      producedByOperationId: "prepFlow.runGraph",
      completeness: "full",
    };
    return { ok: true, outputs: { output }, diagnostics: [] };
  },
};
