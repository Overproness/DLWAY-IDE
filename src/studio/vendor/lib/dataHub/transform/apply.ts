// Dual-path recipe execution — the plan's own "why DuckDB is here" logic: prefer the SQL-folded
// path (out-of-core, arbitrary row count) and fall back to the JS PipelineRunner, guarded by a
// row-count ceiling, when any step doesn't fold.
//
// Scope note: this runs the *whole* pipeline in JS on fallback, not the plan's ideal hybrid
// ("folded prefix in SQL, unfolded tail in JS on the prefix's output") — that needs converting a
// DuckDB query result back into a DataFrame mid-pipeline, which isn't built yet. Correct, just
// not as fast as the hybrid would be for a mostly-foldable pipeline; `folding.blockedAtStepId`
// still reports exactly where folding would have stopped, so a caller can show the same "folded
// through step N" indicator the plan describes.
//
// Also scope note: this covers execution only (steps 2-3 of the plan's 7-step applyRecipe:
// "execute" and "produce storable bytes"). Wiring the result into datasetStore.addVersion,
// putBlob, profiling, and lineage needs a live dataset/project context to integrate against
// meaningfully — deferred as a separate follow-on, same reasoning as chunks 3/5/7's live-wiring
// deferrals.

import { PipelineRunner } from "../../ml/preprocessing/pipeline";
import { getTransform } from "../../ml/preprocessing/registry";
import { dataHubLabel } from "../../ml/preprocessing/surfaces";
import { stepTitle } from "./stepNames";
import type { DataFrame, PreprocessingPipeline } from "../../ml/preprocessing/types";
import { compileSteps } from "./compileSql";
import { compileStepsWithMultiInput } from "./compileMultiInputSql";
import { dataFrameToCsv } from "./dataFrameToCsv";
import { copySelectToParquet } from "../engine/convert";
import { dataFrameToParquet } from "../engine/dataFrameToParquet";
import type { EngineHandle } from "../engine/types";
import { putBlob } from "../storage/opfs";
import { useDatasetStore } from "../store/datasetStore";
import { saveTransformRecipe } from "./recipeStore";
import { profileTableSql } from "../engine/profile";
import { putCachedProfile } from "../profile/profileStore";
import { getFormat } from "../formats/registry";
import { resolvePipeline, type ParameterValues } from "./parameters";
import { deriveColumnFormats, resolveAutoPercentages, type ColumnFormats } from "./columnFormats";
import type { ContentHash, DatasetAsset, DatasetVersion } from "../model/types";

/** Above this row count, the JS fallback refuses rather than risk exhausting memory or hanging
 *  the tab. Only applies when the pipeline has to run in JS — the fully-folded SQL path is
 *  out-of-core and has no such limit, which is the entire point of preferring it. */
export const TRANSFORM_JS_MAX_ROWS = 2_000_000;

export interface ExecuteRecipeInput {
  pipeline: PreprocessingPipeline;
  engine: EngineHandle;
  /** FROM-clause reference for the source (a FormatDescriptor.duckdbReader(...) result). */
  baseTableSql: string;
  /** Needed only to fold a join/union step (compileMultiInputSql.ts's compileStepsWithMultiInput
   *  resolves its secondary dataset via loadDatasetSource, which needs a projectId) — omit it and
   *  a pipeline containing one always takes the JS fallback below, exactly as before this was
   *  wired up. */
  projectId?: string;
  /** Only invoked if the JS fallback ends up running — lazy so a fully-folding pipeline never
   *  has to materialize the whole source. */
  loadBaseDataFrame: () => Promise<DataFrame>;
  /** Loads the *full* secondary dataset for a multiInput step (join/union), keyed by step id. Used
   *  when the step doesn't fold to SQL — no dataset picked, fuzzy matching on (join), a non-empty
   *  per-input column mapping (union), or the schema probe itself fails; see
   *  compileMultiInputSql.ts's foldMultiInputStep for the exact scope of what folds. Scoped to
   *  exactly one secondary DataFrame per step, matching the same scope cut useTransformSession.ts's
   *  preview loading already makes. */
  loadSecondaryDataFrames?: Record<string, () => Promise<DataFrame>>;
  /** Values for the pipeline's parameters; unset ones use their defaults. */
  parameterValues?: ParameterValues;
}

export interface FoldingSummary {
  totalSteps: number;
  foldedCount: number;
  blockedAtStepId: string | null;
}

export type ExecuteRecipeResult =
  /** `log` is present when the rows went through the JavaScript path rather than being folded into SQL. */
  | { ok: true; format: "parquet"; bytes: Uint8Array; rowCount: number; columns: string[]; folding: FoldingSummary; log?: string[] }
  | { ok: true; format: "csv"; bytes: Uint8Array; rowCount: number; columns: string[]; folding: FoldingSummary; log: string[] }
  | { ok: false; reason: "too-many-rows-for-js-fallback"; rowCount: number; maxRows: number; folding: FoldingSummary };

export async function executeRecipe(rawInput: ExecuteRecipeInput): Promise<ExecuteRecipeResult> {
  // Callers may pass a template with {{parameter}} references; run it with its defaults, or with
  // the values applyRecipe already resolved. An unresolvable reference refuses to run rather than
  // folding a literal "{{min_age}}" into SQL.
  const resolved = resolvePipeline(rawInput.pipeline, rawInput.parameterValues);
  if (resolved.issues.length > 0) throw new Error(resolved.issues[0].message);
  const input = { ...rawInput, pipeline: resolved.pipeline };
  // compileStepsWithMultiInput is a strict superset of compileSteps (every single-input step folds
  // identically; a join/union step now folds too when possible) — only fall back to the plain sync
  // compiler when there's no projectId to resolve a secondary dataset with, which also means any
  // multiInput step in the pipeline will correctly refuse to fold either way.
  const compiled = input.projectId
    ? await compileStepsWithMultiInput(input.pipeline.steps, input.baseTableSql, { projectId: input.projectId, engine: input.engine })
    : compileSteps(input.pipeline.steps, input.baseTableSql);
  const folding: FoldingSummary = {
    totalSteps: input.pipeline.steps.filter((s) => s.enabled).length,
    foldedCount: compiled.foldedCount,
    blockedAtStepId: compiled.blockedAtStepId,
  };

  if (compiled.sql !== null && compiled.blockedAtStepId === null) {
    const { bytes, rowCount } = await copySelectToParquet(input.engine, compiled.sql);
    const probe = await input.engine.query(`${compiled.sql} LIMIT 0`);
    const columns = probe.columns.map((c) => c.name);
    return { ok: true, format: "parquet", bytes, rowCount, columns, folding };
  }

  const baseDf = await input.loadBaseDataFrame();
  if (baseDf.rowCount > TRANSFORM_JS_MAX_ROWS) {
    return {
      ok: false,
      reason: "too-many-rows-for-js-fallback",
      rowCount: baseDf.rowCount,
      maxRows: TRANSFORM_JS_MAX_ROWS,
      folding,
    };
  }

  const secondaryInputs: Record<string, DataFrame[]> = {};
  for (const step of input.pipeline.steps) {
    if (!step.enabled) continue;
    const t = getTransform(step.transformId);
    if (!t?.multiInput) continue;
    const loader = input.loadSecondaryDataFrames?.[step.id];
    if (!loader) continue; // unconfigured — fitStep's own error surfaces this, same as preview
    const secondaryDf = await loader();
    if (secondaryDf.rowCount > TRANSFORM_JS_MAX_ROWS) {
      return {
        ok: false,
        reason: "too-many-rows-for-js-fallback",
        rowCount: secondaryDf.rowCount,
        maxRows: TRANSFORM_JS_MAX_ROWS,
        folding,
      };
    }
    secondaryInputs[step.id] = [secondaryDf];
  }

  const jsResult = await PipelineRunner.fitTransform(input.pipeline, baseDf, { secondaryInputs });
  const columns = jsResult.df.columns.map((c) => c.name);
  // Typed Parquet, not CSV: a CSV is read back by guessing, which turned "00123" into the number 123 and a column
  // the person had made Text back into numbers. CSV remains only as the way out when the engine can't write the file.
  try {
    const written = await dataFrameToParquet(input.engine, jsResult.df);
    return { ok: true, format: "parquet", bytes: written.bytes, rowCount: jsResult.df.rowCount, columns: written.columns, folding, log: jsResult.log };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const bytes = new TextEncoder().encode(dataFrameToCsv(jsResult.df));
    return { ok: true, format: "csv", bytes, rowCount: jsResult.df.rowCount, columns, folding, log: [...jsResult.log, `Saved as CSV because the table couldn't be written as Parquet (${reason}). Column types are guessed again when it is read.`] };
  }
}

// ── applyRecipe: executeRecipe + storage + a real dataset version ─────────────────────────────
// Completes the plan's 7-step applyRecipe for the M1 "simple wrangling" scope: single primary
// asset, no sidecars/media (those are M2's structure-manager territory, not this surface's).
// datasetStore.addVersion (chunk 2) already does steps 4/6/7 internally — build the tree,
// upsertAsset, recordLineage, and flip dataset.currentVersionId — so this is mostly execute,
// store, and hand addVersion a correctly-shaped DatasetAsset.
//
// Profiling the new version (profileStore.ts's putCachedProfile, backed by chunk 6's
// profileTableSql) *is* built and wired in below, best-effort — see the note beside its call.
// No UI reads this cache yet (that's M3's full profile view, artboard 8a), but writing it now,
// keyed [versionId, assetPath] per the plan's own schema, means it's already there once that UI
// exists rather than a second migration pass having to backfill it.
//
// Recipe persistence (recipeStore.ts's saveTransformRecipe) *is* built and wired in below: the
// pipeline JSON is hashed and stored as a real transformRecipe asset before the new version is
// created, and DatasetVersion.recipeRef is populated from it — completing the plan's own
// applyRecipe sketch. It's saved before addVersion (not after) so the lineage edge the plan
// specifies (transformRecipe: inputs=[baseVersionId]) only ever needs the *parent* version to
// already exist, never the not-yet-created one.

export interface ApplyRecipeInput {
  projectId: string;
  datasetId: string;
  /** Publish the result as a new version of this dataset instead of `datasetId` (which then only
   *  names the input the recipe was built against). Its previous version becomes the new one's
   *  parent. */
  outputDatasetId?: string;
  pipeline: PreprocessingPipeline;
  engine: EngineHandle;
  baseTableSql: string;
  loadBaseDataFrame: () => Promise<DataFrame>;
  loadSecondaryDataFrames?: Record<string, () => Promise<DataFrame>>;
  label?: string;
  /** The version this recipe was built against. Defaults to the dataset's current version at call
   *  time — the same version addVersion() would otherwise implicitly use as parentVersionId. */
  baseVersionId?: string;
  /** Values for the pipeline's parameters; stored on the new version's recipeRef. */
  parameterValues?: ParameterValues;
  /** Re-applying an already-saved recipe (a pipeline run): stamp the new version with that
   *  recipe's own ref instead of saving a duplicate recipe asset on every run. Also avoids
   *  saveTransformRecipe's project-asset write, whose change notification triggers the studio's
   *  project sync — which empties the dataset store just before addVersion reads it. */
  existingRecipeRef?: { assetId: string; recipeHash: ContentHash };
}

export type ApplyRecipeResult =
  | { ok: true; version: DatasetVersion }
  | { ok: false; reason: "too-many-rows-for-js-fallback"; rowCount: number; maxRows: number; folding: FoldingSummary }
  | { ok: false; reason: "storage-error"; message: string }
  | { ok: false; reason: "parameter-error"; message: string };

/** Asks the finished file whatever a saved format left open (today: a percentage's "stored as 0.42 or as 42"). A failure
 *  just leaves the format as it was; readers then decide from the rows they have. */
async function resolveFormatsAgainstResult(
  engine: EngineHandle,
  executed: Extract<ExecuteRecipeResult, { ok: true }>,
  formats: ColumnFormats,
): Promise<ColumnFormats> {
  const open = Object.values(formats).some((spec) => spec.kind === "percentage" && spec.percentageStored === "auto");
  if (!open) return formats;
  const duckdbReader = getFormat(executed.format)?.duckdbReader;
  if (!duckdbReader) return formats;
  const name = `fmt-${crypto.randomUUID()}.${executed.format}`;
  try {
    await engine.registerFile(name, new File([new Uint8Array(executed.bytes)], name));
    return await resolveAutoPercentages(engine, duckdbReader(name), formats);
  } catch {
    return formats;
  } finally {
    await engine.dropFile(name).catch(() => {});
  }
}

/** What a version made by a recipe is called in the history when nobody named it: what its steps did. */
function recipeLabel(steps: PreprocessingPipeline["steps"]): string | undefined {
  const label = steps
    .filter((step) => step.enabled)
    .map((step) => {
      const tool = getTransform(step.transformId);
      return stepTitle(step, tool ? dataHubLabel(tool) : undefined);
    })
    .join(" → ");
  return label.length > 110 ? `${label.slice(0, 109)}…` : label || undefined;
}

export async function applyRecipe(input: ApplyRecipeInput): Promise<ApplyRecipeResult> {
  const { values: parameterValues, pipeline: resolvedPipeline, issues } = resolvePipeline(input.pipeline, input.parameterValues);
  if (issues.length > 0) return { ok: false, reason: "parameter-error", message: issues[0].message };
  const executed = await executeRecipe({
    parameterValues,
    pipeline: input.pipeline,
    engine: input.engine,
    baseTableSql: input.baseTableSql,
    projectId: input.projectId,
    loadBaseDataFrame: input.loadBaseDataFrame,
    loadSecondaryDataFrames: input.loadSecondaryDataFrames,
  });
  if (!executed.ok) return executed;

  const fileName = executed.format === "parquet" ? "data.parquet" : "data.csv";
  const contentType = executed.format === "parquet" ? "application/vnd.apache.parquet" : "text/csv";

  let stored;
  try {
    stored = await putBlob(input.projectId, new File([new Uint8Array(executed.bytes)], fileName, { type: contentType }));
  } catch (err) {
    return { ok: false, reason: "storage-error", message: err instanceof Error ? err.message : String(err) };
  }

  const now = Date.now();
  const asset: DatasetAsset = {
    treeId: "", // datasetStore.addVersion recomputes and overwrites this for every asset
    path: fileName,
    parentPath: "",
    name: fileName,
    nameLower: fileName.toLowerCase(),
    kind: "file",
    role: "primary",
    formatId: executed.format,
    blob: { hash: stored.hash, size: stored.size, contentType },
    headers: executed.columns,
    rowCount: executed.rowCount,
    addedAt: now,
  };

  // Best-effort: recipe persistence is an enhancement to the new version, not a precondition for
  // it. A freshly-created dataset always has a v1 (addDataset creates one automatically), so
  // baseVersionId should always resolve in practice — but if it somehow doesn't, skip saving the
  // recipe rather than fail the whole apply over it; recipeRef just stays undefined, same as today.
  const baseVersionId = input.baseVersionId ?? useDatasetStore.getState().datasets?.[input.datasetId]?.currentVersionId;
  let recipeRef: DatasetVersion["recipeRef"];
  if (input.existingRecipeRef) {
    recipeRef = input.pipeline.parameters?.length ? { ...input.existingRecipeRef, parameterValues } : input.existingRecipeRef;
  } else if (baseVersionId) {
    try {
      recipeRef = await saveTransformRecipe({
        projectId: input.projectId,
        datasetId: input.datasetId,
        baseVersionId,
        pipeline: input.pipeline,
      });
      if (input.pipeline.parameters?.length) recipeRef = { ...recipeRef, parameterValues };
    } catch {
      recipeRef = undefined;
    }
  }

  // The display formats the recipe leaves, on top of those the base version already had. They are read off the steps (a
  // folded recipe has no table in memory to carry them), and a percentage left to "decide from the data" is decided here,
  // on the finished column, so the saved format reads the same everywhere.
  const baseFormats = baseVersionId ? useDatasetStore.getState().versions?.[baseVersionId]?.columnFormats : undefined;
  const derivedFormats = deriveColumnFormats(resolvedPipeline.steps, executed.columns, baseFormats);
  const columnFormats = await resolveFormatsAgainstResult(input.engine, executed, derivedFormats);

  const version = await useDatasetStore.getState().addVersion(input.outputDatasetId ?? input.datasetId, {
    createdBy: "transform",
    assets: [asset],
    primaryAssetPath: fileName,
    stats: {
      fileCount: 1,
      totalBytes: stored.size,
      rowCount: executed.rowCount,
      columnCount: executed.columns.length,
    },
    label: input.label ?? recipeLabel(resolvedPipeline.steps),
    recipeRef,
    columnFormats,
  });

  // Best-effort, same reasoning as recipe persistence above: a profiling failure shouldn't fail
  // an otherwise-successful apply. Reuses the bytes already produced by executeRecipe (both the
  // parquet and CSV paths are formats DuckDB reads natively) rather than re-running the pipeline
  // or decoding them back into a DataFrame — one extra registerFile + a schema probe, on the
  // engine the caller already holds open.
  try {
    const descriptor = getFormat(executed.format);
    const duckdbReader = descriptor?.duckdbReader;
    if (duckdbReader) {
      const profileFileName = `profile-${version.id}-${fileName}`;
      await input.engine.registerFile(profileFileName, new File([new Uint8Array(executed.bytes)], profileFileName));
      const tableSql = duckdbReader(profileFileName);
      const probe = await input.engine.query(`SELECT * FROM ${tableSql} LIMIT 0`);
      const profiles = await profileTableSql(input.engine, tableSql, probe.columns);
      await putCachedProfile(version.id, fileName, profiles);
      await input.engine.dropFile(profileFileName).catch(() => {});
    }
  } catch {
    // No cached profile for this version — a later reader (M3's profile view) falls back to
    // computing one on demand via profile/index.ts's dispatcher, same as it would if this whole
    // block didn't exist.
  }

  return { ok: true, version };
}
