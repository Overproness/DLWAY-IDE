// The recipes saved in a project, as the references a step keeps ("Run a saved recipe", "Apply steps to each group"), and the update of a step that follows the newest saved copy of its recipe.
import type { PipelineStep } from "@/lib/ml/preprocessing/types";
import { isRecipeRef, type RecipeRef } from "@/lib/ml/preprocessing/subRecipe";
import { listRecipesForProject, type TransformRecipeRecord } from "./recipeStore";

export const refOf = (record: TransformRecipeRecord, follow: RecipeRef["follow"] = "snapshot"): RecipeRef => ({
  id: record.id,
  name: record.pipeline.name || "Recipe",
  steps: record.pipeline.steps,
  ...(record.pipeline.parameters && record.pipeline.parameters.length > 0 ? { parameters: record.pipeline.parameters } : {}),
  follow,
});

/** The distinct recipes saved in a project, newest first (the same one applied to many versions is stored once for each, and listed once). */
export async function listSavedRecipes(projectId: string): Promise<RecipeRef[]> {
  const all = await listRecipesForProject(projectId).catch(() => [] as TransformRecipeRecord[]);
  const seen = new Set<string>();
  return all
    .sort((a, b) => b.createdAt - a.createdAt)
    .filter((r) => r.pipeline.steps.length > 0 && !seen.has(r.hash) && seen.add(r.hash))
    .map((r) => refOf(r));
}

/** A recipe that follows the newest saved copy, brought up to date: the newest saved recipe of the same name gives its steps (the values given to the parameters stay for the parameters the new copy still has). A copy that keeps its steps ("snapshot") is returned as it is. */
export function refreshedRef(ref: RecipeRef, saved: readonly RecipeRef[]): RecipeRef {
  if (ref.follow !== "latest") return ref;
  const newest = saved.find((s) => s.name === ref.name);
  if (!newest) return ref;
  const known = new Set((newest.parameters ?? []).map((p) => p.name));
  const values = Object.fromEntries(Object.entries(ref.values ?? {}).filter(([name]) => known.has(name)));
  return { ...newest, follow: "latest", ...(Object.keys(values).length > 0 ? { values } : {}) };
}

const recipeOf = (s: PipelineStep): RecipeRef | null => {
  const recipe = (s.params as Record<string, unknown>).recipe;
  return isRecipeRef(recipe) ? recipe : null;
};

/** The steps with every recipe they follow brought up to date, against the recipes saved. The same array when nothing changed. */
export function refreshStepRecipes(steps: PipelineStep[], saved: readonly RecipeRef[]): PipelineStep[] {
  let changed = false;
  const next = steps.map((s) => {
    const before = recipeOf(s);
    if (!before || before.follow !== "latest") return s;
    const after = refreshedRef(before, saved);
    if (JSON.stringify(after.steps) === JSON.stringify(before.steps) && JSON.stringify(after.parameters) === JSON.stringify(before.parameters)) return s;
    changed = true;
    return { ...s, params: { ...s.params, recipe: after } };
  });
  return changed ? next : steps;
}

/** The same, reading the project's saved recipes. Nothing is read when no step follows one. */
export async function refreshUsedRecipes(steps: PipelineStep[], projectId: string): Promise<PipelineStep[]> {
  if (!steps.some((s) => recipeOf(s)?.follow === "latest")) return steps;
  return refreshStepRecipes(steps, await listSavedRecipes(projectId));
}
