// Run a saved recipe, as SQL: the steps of the recipe are folded one after the other, each onto the query of the one before, so a recipe used inside another still runs in the data engine on
// a table too big for the page. It folds only when EVERY step of the recipe folds (and would be allowed to run inside a step: no second table, nothing that runs in the background, no setting
// left empty, no column the table lacks, no formula that cannot be read); otherwise the step stays in memory, which says why when it stops. The table, and the one line the step writes
// ("Ran “name”: 3 steps"), are the step's in memory (lib/ml/preprocessing/transforms/structural/applyPerGroup.ts); live proof in __tests__/live/recipeFold.live.test.ts.
//
// What the checks of `runSteps` (lib/ml/preprocessing/subRecipe.ts) look at is looked at here, with the columns the engine says the table has at that point. The types come from the engine's
// own names for them, the way the page reads a table the engine holds; a step in memory works out its own types, and a column of one type there and another here could in principle let a
// step through that the step in memory would stop at. The folds give the same cells as the steps, so that does not change a table that is made.

import type { ColumnType, PipelineStep } from "../../ml/preprocessing/types";
import type { EngineHandle } from "../engine/types";
import { isRecipeRef, stepsOfRecipe, type RecipeRef } from "../../ml/preprocessing/subRecipe";
import { getTransform } from "../../ml/preprocessing/registry";
import { validateStepAgainstSchema } from "../../ml/preprocessing/columnBindingEngine";
import { validateFormula } from "../../formula/validate";
import type { FoldResult } from "./compileSql";
import { engineResultToDataFrame } from "./loadDatasetSource";

/** What folds a single step onto a query: the typed folders, then the plain ones. Null when it does not fold. */
export type FoldAny = (step: PipelineStep, fromSql: string, engine: EngineHandle) => Promise<FoldResult | null>;

/** A recipe is no longer than this many steps, which keeps the nested query from growing past what the engine's parser takes. */
const MAX_STEPS = 60;

/** The names and types of a query's columns, as the page reads a table the engine holds; null when the engine cannot bind the query. */
async function columnsOf(engine: EngineHandle, sql: string): Promise<{ name: string; type: ColumnType }[] | null> {
  try {
    return engineResultToDataFrame(await engine.query(`SELECT * FROM (${sql}) AS recipe_step LIMIT 0`)).columns.map((c) => ({ name: c.name, type: c.type }));
  } catch {
    return null;
  }
}

export async function foldUseRecipe(step: PipelineStep, fromSql: string, engine: EngineHandle, foldAny: FoldAny): Promise<FoldResult | null> {
  const recipe = (step.params as Record<string, unknown>).recipe;
  if (!isRecipeRef(recipe)) return null;
  const ref: RecipeRef = recipe;
  let steps: PipelineStep[];
  try {
    steps = stepsOfRecipe(ref);
  } catch {
    return null;
  }
  const enabled = steps.filter((s) => s.enabled);
  if (enabled.length > MAX_STEPS) return null;
  let current = fromSql;
  let columns = await columnsOf(engine, current);
  if (!columns) return null;
  for (const inner of enabled) {
    const tool = getTransform(inner.transformId);
    if (!tool || tool.multiInput || tool.fitAsync || tool.mainThreadOnly || tool.workerRequired) return null;
    if (tool.validateParams?.(inner.params as never)) return null;
    if (validateStepAgainstSchema(inner, { columns } as never).errors.some((e) => e.severity === "error")) return null;
    for (const [key, field] of Object.entries(tool.paramsSchema.properties)) {
      if (field.type !== "formula" || typeof inner.params[key] !== "string") continue;
      if (validateFormula(inner.params[key] as string, columns.map((c) => c.name)).some((i) => i.level === "error")) return null;
    }
    const folded = await foldAny(inner, current, engine);
    // a check that did not hold stops the recipe in memory; the step in memory says so
    if (!folded || folded.assertionPassed === false) return null;
    current = folded.sql;
    // a query the engine cannot bind (a folder that wrote a column the table does not have: the step in memory says what it does about that) keeps the step in memory
    columns = await columnsOf(engine, current);
    if (!columns) return null;
  }
  const note = `Ran “${ref.name}”: ${ref.steps.filter((s) => s.enabled).length} step${ref.steps.length === 1 ? "" : "s"}${ref.follow === "latest" ? ", the newest saved copy" : ""}`;
  return { sql: `SELECT * FROM (${current}) AS recipe_result`, notes: [note] };
}
