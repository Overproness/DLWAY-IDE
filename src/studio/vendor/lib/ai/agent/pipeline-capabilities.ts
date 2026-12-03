import { z } from "zod";
import { registerStudioCapability, getStudioCapability, assertCapabilityDestination, capabilityOffReason } from "./catalog";
import { policyOffReason } from "../policy";
import type { PipelineNode, PipelineEdge, PipelineRevision } from "@/lib/pipelines/types";
import type { EffectiveAiPolicy } from "../policy";
import { agentHash } from "./validation";

export const pipelineNodeSchema = z.object({ id: z.string().min(1).max(100), operationId: z.string().max(150), config: z.record(z.string(), z.unknown()) }).strict();
export const pipelineEdgeSchema = z.object({ sourceNodeId: z.string(), sourcePort: z.string(), targetNodeId: z.string(), targetPort: z.string(), kind: z.enum(["data", "control"]).default("data") }).strict();
export async function assertPipelinePolicy(revision: Pick<PipelineRevision, "nodes" | "projectId">, policy: EffectiveAiPolicy) {
  const reason = policyOffReason(policy, "globalAgent", revision.projectId); if (reason) throw new Error(reason);
  for (const node of revision.nodes) {
    const capability = getStudioCapability(`operation.${node.operationId}`);
    if (!capability) throw new Error(`No agent capability for ${node.operationId}.`);
    const disabled = capabilityOffReason(capability, policy, revision.projectId); if (disabled) throw new Error(`${capability.title}: ${disabled}`);
    if (policy.mode !== "normal" && (capability.effects === "code" || capability.network === "external")) throw new Error(`Industry policy blocks ${capability.title}.`);
    assertCapabilityDestination(capability, { config: node.config }, policy);
    const config = node.config as Record<string, unknown>;
    if (config.projectId !== revision.projectId) throw new Error("Pipeline configuration crosses the approved project boundary.");
    if (["pipeline.run", "control.loop"].includes(node.operationId)) {
      throw new Error("Studio Agent cannot execute nested pipelines yet. Flatten this graph so every operation and destination can be reviewed in one approval. Manual nested pipeline execution remains available.");
    }
  }
}
export function registerPipelineCapabilities() {
  registerStudioCapability({ id: "pipelines.list", domain: "pipelines", title: "List project pipelines", description: "Discover this project's existing pipeline definitions and draft revisions. Project discovery is separate from global functionality search.", inputSchema: z.object({}).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(_input, ctx) {
      const definitions = await (await import("@/lib/pipelines/definitions/revisionStore")).listDefinitionsByProject(ctx.projectId);
      return { outputs: { pipelines: definitions.map(definition => ({ id: definition.id, name: definition.name, contentHash: definition.draft?.contentHash, scheduled: definition.trigger?.enabled === true })) }, summary: `Found ${definitions.length} pipelines in the permitted project.` };
    },
  });
  registerStudioCapability({ id: "pipelines.runs", domain: "pipelines", title: "Inspect pipeline run results", description: "Read actual run status, output references and step failures from the current project without rerunning any work.", inputSchema: z.object({ definitionId: z.string().optional(), runId: z.string().optional() }).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(input, ctx) {
      const store = await import("@/lib/pipelines/runs/store");
      const runs = (await store.queryRunsByProject(ctx.projectId)).filter(run => (!input.definitionId || run.definitionId === input.definitionId) && (!input.runId || run.id === input.runId)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 50);
      const results = await Promise.all(runs.map(async run => ({ id: run.id, definitionId: run.definitionId, revisionId: run.revisionId, status: run.status, failureSummary: run.failureSummary, outputs: run.outputRefs, steps: (await store.getNodeRuns(run.id)).map(step => ({ id: step.nodeId, status: step.status, error: step.errorMessage, warnings: step.warnings, note: step.note, outputs: step.outputCommitRefs })) })));
      return { outputs: { runs: results }, summary: `Inspected ${results.length} existing pipeline run receipts. No work was repeated.` };
    },
  });
  registerStudioCapability({ id: "pipelines.inspect", domain: "pipelines", title: "Inspect pipeline execution scope", description: "Read an existing project's pipeline draft, exact scope hash and network destinations before proposing its execution. Nested pipelines require flattening so all work is visible in one approval.", inputSchema: z.object({ definitionId: z.string() }).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(input, ctx) {
      const definition = await (await import("@/lib/pipelines/definitions/revisionStore")).getDefinition(String(input.definitionId));
      if (!definition?.draft || definition.projectId !== ctx.projectId) throw new Error("The pipeline draft is unavailable in this project.");
      await assertPipelinePolicy({ projectId: ctx.projectId, nodes: definition.draft.nodes }, ctx.policy);
      const destinations = [...new Set(definition.draft.nodes.flatMap(node => getStudioCapability(`operation.${node.operationId}`)?.destinations?.({ config: node.config }) ?? []))];
      return { outputs: { definitionId: definition.id, name: definition.name, nodes: definition.draft.nodes, edges: definition.draft.edges, contentHash: definition.draft.contentHash, scopeHash: await agentHash({ nodes: definition.draft.nodes, edges: definition.draft.edges }), destinations }, summary: "Read the full pipeline graph and its approved execution scope." };
    },
  });
  registerStudioCapability({ id: "pipelines.save", domain: "pipelines", title: "Save reusable pipeline", description: "Save a validated editable pipeline draft. All operation IDs and configs use the existing pipeline adapters. Does not run, schedule, or publish externally.",
    inputSchema: z.object({ name: z.string().min(1).max(200), nodes: z.array(pipelineNodeSchema).min(1).max(100), edges: z.array(pipelineEdgeSchema).max(300) }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      const { getOperationAdapter, portsOf } = await import("@/lib/pipelines/adapters/registry");
      const nodes: PipelineNode[] = [];
      for (const node of z.array(pipelineNodeSchema).parse(input.nodes)) {
        const adapter = getOperationAdapter(node.operationId); if (!adapter) throw new Error(`Unknown operation ${node.operationId}.`);
        const config = { ...node.config, projectId: ctx.projectId };
        const ports = portsOf(node.operationId, config)!;
        nodes.push({ id: node.id, operationId: node.operationId, operationVersion: adapter.operationVersion, config, inputs: ports.inputs.map(port => port.name), outputs: ports.outputs.map(port => port.name) });
      }
      const edges: PipelineEdge[] = z.array(pipelineEdgeSchema).parse(input.edges);
      await assertPipelinePolicy({ projectId: ctx.projectId, nodes }, ctx.policy);
      const { validatePipelineGraph } = await import("@/lib/pipelines/graph/validate");
      const { validateNodeConfigs } = await import("@/lib/pipelines/graph/validateNodes");
      const id = `agent-pipeline-${ctx.idempotencyKey}`;
      const shape = validatePipelineGraph({ id: "preview", projectId: ctx.projectId, definitionId: id, revisionNumber: 0, contentHash: "", nodes, edges, dependencySnapshots: [], requiredCapabilities: [], createdAt: Date.now() });
      const issues = [...shape.issues, ...await validateNodeConfigs(nodes, edges)].filter(issue => issue.severity === "error");
      if (issues.length) throw new Error(issues.map(issue => issue.message).join("; "));
      const { saveDraft } = await import("@/lib/pipelines/definitions/revisionStore");
      const definition = await saveDraft({ projectId: ctx.projectId, definitionId: id, name: String(input.name), nodes, edges, layout: Object.fromEntries(nodes.map((node, i) => [node.id, { x: (i % 5) * 250, y: Math.floor(i / 5) * 180 }])) });
      return { outputs: { definitionId: definition.id, contentHash: definition.draft!.contentHash, scopeHash: await agentHash({ nodes, edges }) }, artifacts: [{ label: definition.name, module: "pipelines", assetId: definition.id }], summary: "Saved a validated reusable pipeline draft. Scheduling is off." };
    },
  });
  registerStudioCapability({ id: "pipelines.execute", domain: "pipelines", title: "Run approved pipeline", description: "Publish a validated pipeline draft as an immutable local revision and run it through the existing coordinator. Its full graph must be reviewed in the approved plan. Does not enable a schedule.",
    inputSchema: z.object({ definitionId: z.string(), expectedContentHash: z.string().min(1), expectedScopeHash: z.string().min(1), destinations: z.array(z.string().url()).max(100).default([]) }).strict(), effects: "external", network: "configured", cancellable: true, retryable: false, destinations: input => input.destinations as string[],
    async execute(input, ctx) {
      const { getDefinition, publishRevision } = await import("@/lib/pipelines/definitions/revisionStore");
      const definition = await getDefinition(String(input.definitionId));
      if (!definition?.draft || definition.projectId !== ctx.projectId) throw new Error("Pipeline draft is unavailable in this project.");
      if (definition.draft.contentHash !== input.expectedContentHash) throw new Error("PIPELINE_CONFLICT: the pipeline changed since approval.");
      if (await agentHash({ nodes: definition.draft.nodes, edges: definition.draft.edges }) !== input.expectedScopeHash) throw new Error("PIPELINE_CONFLICT: the approved execution scope changed.");
      await assertPipelinePolicy({ projectId: ctx.projectId, nodes: definition.draft.nodes }, ctx.policy);
      const destinations = [...new Set(definition.draft.nodes.flatMap(node => getStudioCapability(`operation.${node.operationId}`)?.destinations?.({ config: node.config }) ?? []))];
      if (destinations.some(destination => !(input.destinations as string[]).includes(destination))) throw new Error("This pipeline requires additional destinations. Review a new plan before running it.");
      const revision = await publishRevision({ projectId: ctx.projectId, definitionId: definition.id, name: definition.name, nodes: definition.draft.nodes, edges: definition.draft.edges, parameterSchema: definition.draft.parameters, requiredCapabilities: [] });
      const { startRun, awaitRunTerminal, cancelRun } = await import("@/lib/pipelines/runtime/coordinator");
      const started = await startRun({ projectId: ctx.projectId, revisionId: revision.id, triggerContext: { kind: "manual", via: "studio-agent", agentRunId: ctx.runId, agentStepId: ctx.stepId }, recordRun: async runId => { await ctx.recordJob(`pipeline:${runId}`, true); ctx.signal.throwIfAborted(); } });
      if (!started.ok) throw new Error(started.issues.map(issue => issue.message).join("; "));
      const abort = () => cancelRun(started.runId); ctx.signal.addEventListener("abort", abort, { once: true });
      if (ctx.signal.aborted) abort();
      try {
        const run = await awaitRunTerminal(started.runId);
        if (!["succeeded", "succeeded_with_warnings"].includes(run.status)) throw new Error(run.failureSummary ?? `Pipeline ${run.status}.`);
        return { outputs: { runId: run.id, references: run.outputRefs }, artifacts: run.outputRefs.map(ref => ({ label: ref.label ?? ref.kind, assetId: ref.assetId, path: ref.path, versionId: ref.versionId, module: ref.producedByOperationId?.split(".")[0] ?? "pipelines" })), summary: "The approved pipeline completed; its actual outputs are linked." };
      } finally { ctx.signal.removeEventListener("abort", abort); }
    },
  });
}
