// The dedicated "pipeline step" job kind/dispatcher (plan §6.3) — gives each pipeline node
// execution real Job Centre visibility and a share of the existing concurrency pool, without
// replacing any existing handler. Mirrors handlers/profile.ts's structure: a `registered` guard,
// registerJobHandler("pipelineStep", ...), lazy createEngine()/finally close().

import { registerJobHandler } from "../runner";
import { createEngine } from "@/lib/dataHub/engine";
import { getOperationAdapter } from "@/lib/pipelines/adapters/registry";
import { explainFailureReason, explainStepError } from "@/lib/pipelines/runtime/stepErrors";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { ArtifactReference, ExecuteContext, ExecuteResult, ParameterValue } from "@/lib/pipelines/types";
import type { JobContext, JobProgress } from "../types";

/** Job.input shape for kind "pipelineStep" — matches every other job kind's convention (see
 *  ProfileJobInput) of typing `ctx.job.input as ThisKindsInput` inside the handler rather than
 *  adding kind-specific fields to the generic Job interface. */
export interface PipelineStepJobInput {
  agentRunId?: string;
  definitionId: string;
  pipelineRunId: string;
  nodeId: string;
  attemptId: string;
  projectId: string;
  operationId: string;
  operationVersion: number;
  config: unknown;
  inputs: Record<string, ArtifactReference>;
  parameters?: Record<string, unknown>;
  /** The run's variables so far (see lib/pipelines/variables.ts). */
  variables?: Record<string, ParameterValue>;
  /** The revision's pinned graphs, by asset id (see lib/pipelines/assets/pinnedContent.ts). */
  pinned?: Record<string, unknown>;
}

let engineFactoryOverride: (() => Promise<EngineHandle>) | null = null;

/** Test-only seam: DuckDB-WASM is confirmed non-functional under Vitest's Node environment (see
 *  recipeAdapter.test.ts) — the real createEngine() must be swappable for a fake so the
 *  coordinator's own fixture-DAG tests can run at all. */
export function setPipelineStepEngineFactoryForTests(factory: (() => Promise<EngineHandle>) | null): void {
  engineFactoryOverride = factory;
}

/** A connection to the engine for a step that runs in the coordinator and needs one only now and then (a loop listing columns or cutting a table into chunks). The caller closes it. */
export async function openStepEngine(): Promise<EngineHandle> {
  return engineFactoryOverride ? engineFactoryOverride() : createEngine();
}

let extraRuntimeServices: Record<string, unknown> | null = null;

/** Test-only seam, the sibling of the engine one: TensorFlow.js can't run under Vitest either, so a journey test that drives the real
 *  training / evaluation / prediction adapters through the coordinator hands them a fake worker factory here (`tfjsWorkerFactory`). */
export function setPipelineStepRuntimeServicesForTests(services: Record<string, unknown> | null): void {
  extraRuntimeServices = services;
}

/** engine/duckdb.ts hands every caller a connection to ONE shared DuckDB instance, and files
 *  registered on it outlive the connection — so without this, each run would leak a virtual file
 *  per node for the life of the tab. Tracks whatever an adapter registers and drops it all when the
 *  node finishes. */
function withFileCleanup(engine: EngineHandle): EngineHandle & { dropRegisteredFiles(): Promise<void> } {
  const registeredNames = new Set<string>();
  return {
    ...engine,
    registerFile: async (name, file) => {
      await engine.registerFile(name, file);
      registeredNames.add(name);
    },
    registerFileURL: async (name, url) => {
      await engine.registerFileURL(name, url);
      registeredNames.add(name);
    },
    dropFile: async (name) => {
      await engine.dropFile(name);
      registeredNames.delete(name);
    },
    async dropRegisteredFiles() {
      for (const name of registeredNames) await engine.dropFile(name).catch(() => {});
      registeredNames.clear();
    },
  };
}

let registered = false;

export function registerPipelineStepJobHandler(): void {
  if (registered) return;
  registered = true;

  registerJobHandler("pipelineStep", async (ctx: JobContext) => {
    const input = ctx.job.input as PipelineStepJobInput;
    if (input.agentRunId || ctx.job.id.startsWith("studio-agent:")) await (await import("@/lib/ai/agent/execution-policy")).assertAgentJobAllowed(input.agentRunId ?? input.pipelineRunId, input.projectId, input.operationId, input.config);

    const adapter = getOperationAdapter(input.operationId);
    if (!adapter) throw new Error(`No registered adapter for operation "${input.operationId}".`);
    if (adapter.operationVersion !== input.operationVersion) {
      throw new Error(`Adapter for "${input.operationId}" is v${adapter.operationVersion}, expected v${input.operationVersion}.`);
    }

    // Adapters that never touch DuckDB (model training, evaluation) opt out with usesEngine: false; one that
    // needs it only for some settings (a branch counting rows) says so with a function.
    const needsEngine = typeof adapter.usesEngine === "function" ? adapter.usesEngine(input.config) : adapter.usesEngine !== false;
    const engine = needsEngine ? withFileCleanup(engineFactoryOverride ? await engineFactoryOverride() : await createEngine()) : null;
    try {
      const executeContext: ExecuteContext = {
        projectId: input.projectId,
        definitionId: input.definitionId,
        runId: input.pipelineRunId,
        nodeId: input.nodeId,
        attemptId: input.attemptId,
        config: input.config,
        inputs: input.inputs,
        parameters: input.parameters,
        variables: input.variables,
        pinnedAssets: input.pinned,
        runtimeServices: {
          ...extraRuntimeServices,
          ...(engine ? { engine } : {}),
        },
        cancellationSignal: ctx.signal,
        onProgress: (fraction, message) => {
          const patch: Partial<JobProgress> =
            fraction == null
              ? { stage: message }
              : {
                  unit: "steps",
                  pct: Math.round(fraction * 100),
                  done: Math.round(fraction * 100),
                  total: 100,
                  stage: message,
                };
          ctx.report(patch);
        },
        onLog: (level, message) => ctx.log(level, message),
      };

      let result: ExecuteResult;
      try {
        result = await adapter.execute(executeContext);
      } catch (err) {
        throw explainStepError(err);
      }
      if (!result.ok) {
        // Carries whether the failure can pass by itself, so the run can decide to try again.
        throw Object.assign(new Error(explainFailureReason(result.reason ?? "Operation failed with no reason given.")), { transient: result.transient === true });
      }
      return { executeResult: result };
    } finally {
      if (engine) {
        await engine.dropRegisteredFiles();
        await engine.close().catch(() => {});
      }
    }
  });
}
