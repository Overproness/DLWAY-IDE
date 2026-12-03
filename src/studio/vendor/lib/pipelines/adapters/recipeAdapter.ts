// One real OperationAdapter wrapping applyRecipe (lib/dataHub/transform/apply.ts) that executes a
// saved transform recipe headlessly against an EXPLICITLY pinned dataset version — for both the
// primary input and any join/union secondary — instead of applyRecipe/executeRecipe's own implicit
// "current version" shortcuts.
//
// v2: the primary input is the node's connected upstream dataset when its `primary` port has an
// edge (that exact version), otherwise the dataset + version policy in its own config. The result
// is published into the node's OUTPUT dataset (dedicated by default, see assets/outputDataset.ts) —
// never back into an input, which made a "latest" input re-read its own previous output.
//
// Verified design decision (see plan §"pinning a secondary dataset" in the P0 plan): a join/union
// step's secondary is normally resolved by compileMultiInputSql.ts's foldMultiInputStep via
// loadDatasetSource(...) — current-version-only. Its very first line is
// `if (!secondaryDatasetId) return null`, and executeRecipe only takes the SQL-folded path when
// `compiled.blockedAtStepId === null` (apply.ts). So this adapter clones the pipeline and strips
// `secondaryDatasetId` from every multiInput step's params before calling applyRecipe — forcing
// that step (and, since compileStepsWithMultiInput stops folding at the first unfoldable step,
// every step from it onward) through the JS fallback, which sources each multiInput step's
// secondary exclusively from the caller-supplied `loadSecondaryDataFrames[step.id]` closure built
// here from the resolver's pinned version. A pure single-source recipe is unaffected and still
// gets the fast SQL-folded path, since `baseTableSql` is caller-supplied either way.
//
// Named follow-up: give compileMultiInputSql.ts's MultiInputContext an injectable secondary-table-
// SQL resolver so a pinned join can fold too, instead of always paying the JS fallback's
// TRANSFORM_JS_MAX_ROWS ceiling.

import { getTransform } from "@/lib/ml/preprocessing/registry";
import { applyRecipe } from "@/lib/dataHub/transform/apply";
import { stampPipelineCommit } from "../assets/commitProvenance";
import { getRecipe } from "@/lib/dataHub/transform/recipeStore";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import { recordLineage } from "@/lib/project-store";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DataFrame, PipelineStep, PreprocessingPipeline } from "@/lib/ml/preprocessing/types";
import type { ParameterValues } from "@/lib/dataHub/transform/parameters";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion, type DatasetVersionPolicy } from "../assets/resolveDatasetVersion";
import { recipeAdapterConfigSchema } from "../schemas";
import { recipeIsDeterministic } from "../data/determinism";
import type {
  ArtifactReference,
  DatasetOutputPolicy,
  ExecuteContext,
  ExecuteResult,
  OperationAdapter,
  ValidateContext,
  ValidateResult,
} from "../types";

export interface RecipeAdapterConfig {
  projectId: string;
  /** The primary input dataset — used only while the node's `primary` port is unconnected. */
  datasetId: string;
  primary: DatasetVersionPolicy;
  recipeAssetId: string;
  /** stepId -> version policy for that multiInput step's secondary dataset. The secondary
   *  dataset's *identity* still comes from the recipe's own saved `secondaryDatasetId` (a Data
   *  Hub authoring choice); this only overrides *which version* of it to pin — matching the
   *  plan's "configure only orchestration decisions" binding model (§4.1 step 5). A step with no
   *  entry here defaults to that dataset's latest ready version. */
  secondary?: Record<string, DatasetVersionPolicy>;
  label?: string;
  parameterValues?: ParameterValues;
  /** Where the result goes; defaults to a dedicated dataset for this node. */
  output?: DatasetOutputPolicy;
}

/** Clones `steps`, deleting `secondaryDatasetId` from every multiInput step's params — see this
 *  file's header comment for why. Non-multiInput steps and steps with no secondaryDatasetId set
 *  are returned unchanged (same object reference; nothing to strip). */
function stripSecondaryDatasetIds(steps: PipelineStep[]): PipelineStep[] {
  return steps.map((step) => {
    if (!getTransform(step.transformId)?.multiInput) return step;
    if (!("secondaryDatasetId" in step.params)) return step;
    const params = { ...step.params };
    delete (params as Record<string, unknown>).secondaryDatasetId;
    return { ...step, params };
  });
}

/** The primary input for this run: the connected upstream dataset version, else the configured one. */
function primaryInput(config: RecipeAdapterConfig, upstream: ArtifactReference | undefined): { datasetId: string; policy: DatasetVersionPolicy } | { error: string } {
  if (!upstream) return { datasetId: config.datasetId, policy: config.primary };
  if (!upstream.assetId || !upstream.versionId) return { error: "The connected input has no dataset version to read." };
  return { datasetId: upstream.assetId, policy: { policy: "pinned", versionId: upstream.versionId } };
}

export const recipeAdapter: OperationAdapter<RecipeAdapterConfig> = {
  operationId: "dataHub.applyRecipe",
  operationVersion: 2,
  owningModule: "dataHub",
  inputPorts: [{ name: "primary", kind: "Dataset", required: false }],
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
  // The same recipe over the same data gives the same table, so a run reuses the last result when the recipe, the primary input and every secondary dataset it joins are as they were
  // (a "latest" setting is resolved to the version it points at now, so a new version is a new key). A recipe that reads the clock is run every time, and so is one that writes into an existing dataset.
  cacheResult: true,
  async cacheIdentity({ projectId, config, inputs }) {
    if (config.output?.mode === "existing") return null;
    const recipe = await getRecipe(config.recipeAssetId);
    if (!recipe || !recipeIsDeterministic(recipe.pipeline.steps)) return null;
    const input = primaryInput(config, inputs.primary);
    if ("error" in input) return null;
    const primary = await resolveDatasetVersion(projectId, input.datasetId, input.policy);
    if (!primary.ok) return null;
    const secondaries: Record<string, string> = {};
    for (const step of recipe.pipeline.steps) {
      if (!getTransform(step.transformId)?.multiInput) continue;
      const secondaryDatasetId = (step.params as { secondaryDatasetId?: string }).secondaryDatasetId;
      if (!secondaryDatasetId) continue;
      const resolved = await resolveDatasetVersion(projectId, secondaryDatasetId, config.secondary?.[step.id] ?? { policy: "latestReady" });
      if (!resolved.ok) return null;
      secondaries[step.id] = resolved.version.id;
    }
    return { recipeHash: recipe.hash, primary: primary.version.id, secondaries };
  },

  async validate(config: RecipeAdapterConfig, context?: ValidateContext): Promise<ValidateResult> {
    const parsed = recipeAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    // Read-only resolvability spot-check — never executes the recipe (plan §9.1: "Validation must
    // not execute custom code or mutate outputs"). A connected primary port is resolved at run time
    // from the upstream node's output, so only the configured fallback is checked here.
    if (!context?.connectedInputPorts.includes("primary")) {
      const primary = await resolveDatasetVersion(config.projectId, config.datasetId, config.primary);
      if (!primary.ok) {
        return { ok: false, issues: [{ severity: "error", message: `Primary dataset version: ${primary.message}`, portName: "primary" }] };
      }
    }
    const recipe = await getRecipe(config.recipeAssetId);
    if (!recipe) {
      return { ok: false, issues: [{ severity: "error", message: `Recipe asset "${config.recipeAssetId}" not found.` }] };
    }
    if (config.output?.mode === "existing") {
      const target = await getDatasetRow(config.projectId, config.output.datasetId);
      if (!target || target.deletedAt) {
        return { ok: false, issues: [{ severity: "error", message: `Output dataset "${config.output.datasetId}" doesn't exist in this project.` }] };
      }
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RecipeAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("recipeAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const recipe = await getRecipe(config.recipeAssetId);
    if (!recipe) return fail(`Recipe asset "${config.recipeAssetId}" not found.`);

    const input = primaryInput(config, ctx.inputs.primary);
    if ("error" in input) return fail(input.error);
    const primaryResolved = await resolveDatasetVersion(config.projectId, input.datasetId, input.policy);
    if (!primaryResolved.ok) return fail(`Primary dataset version: ${primaryResolved.message}`);

    let baseTableSql: string;
    try {
      baseTableSql = await registerDatasetVersionTable(config.projectId, primaryResolved.version, engine, `pipe-primary-${ctx.runId}-${ctx.nodeId}`);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }

    const strippedPipeline: PreprocessingPipeline = { ...recipe.pipeline, steps: stripSecondaryDatasetIds(recipe.pipeline.steps) };

    const loadSecondaryDataFrames: Record<string, () => Promise<DataFrame>> = {};
    const inputDatasetIds = [input.datasetId];
    const inputVersionIds = [primaryResolved.version.id];
    for (const step of recipe.pipeline.steps) {
      if (!getTransform(step.transformId)?.multiInput) continue;
      const secondaryDatasetId = (step.params as { secondaryDatasetId?: string }).secondaryDatasetId;
      if (!secondaryDatasetId) continue; // unconfigured join/union — same as today, the transform's own validation surfaces this

      const policy: DatasetVersionPolicy = config.secondary?.[step.id] ?? { policy: "latestReady" };
      const resolved = await resolveDatasetVersion(config.projectId, secondaryDatasetId, policy);
      if (!resolved.ok) return fail(`Secondary dataset for step "${step.id}": ${resolved.message}`);
      inputDatasetIds.push(secondaryDatasetId);
      inputVersionIds.push(resolved.version.id);

      let secondarySql: string;
      try {
        secondarySql = await registerDatasetVersionTable(config.projectId, resolved.version, engine, `pipe-secondary-${ctx.runId}-${ctx.nodeId}-${step.id}`);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      loadSecondaryDataFrames[step.id] = async () => engineResultToDataFrame(await engine.query(`SELECT * FROM ${secondarySql}`));
    }

    let outputDatasetId: string;
    try {
      const inputName = (await getDatasetRow(config.projectId, input.datasetId))?.name ?? "dataset";
      const resolvedOutput = await resolveOutputDataset({
        projectId: config.projectId,
        definitionId: ctx.definitionId,
        nodeId: ctx.nodeId,
        policy: config.output,
        origin: "transform",
        defaultName: `${inputName} (transformed)`,
        inputDatasetIds,
        inheritMlSchemaFrom: input.datasetId,
      });
      outputDatasetId = resolvedOutput.datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }

    const result = await applyRecipe({
      projectId: config.projectId,
      datasetId: input.datasetId,
      outputDatasetId,
      pipeline: strippedPipeline,
      engine,
      baseTableSql,
      loadBaseDataFrame: async () => engineResultToDataFrame(await engine.query(`SELECT * FROM ${baseTableSql}`)),
      loadSecondaryDataFrames: Object.keys(loadSecondaryDataFrames).length > 0 ? loadSecondaryDataFrames : undefined,
      label: config.label,
      baseVersionId: primaryResolved.version.id,
      parameterValues: config.parameterValues,
      // A run re-applies THIS saved recipe — its version's provenance points at it, rather than at
      // a fresh duplicate recipe asset minted on every run.
      existingRecipeRef: { assetId: recipe.id, recipeHash: recipe.hash },
    });
    if (!result.ok) {
      return fail(result.reason === "storage-error" || result.reason === "parameter-error" ? result.message : result.reason);
    }

    recordLineage(inputVersionIds, result.version.id, config.projectId);
    stampPipelineCommit(config.projectId, result.version.id, { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId });

    const output: ArtifactReference = {
      kind: "Dataset",
      projectId: config.projectId,
      assetId: outputDatasetId,
      versionId: result.version.id,
      producedByOperationId: "dataHub.applyRecipe",
      completeness: "full",
    };
    return { ok: true, outputs: { output }, diagnostics: [] };
  },
};
