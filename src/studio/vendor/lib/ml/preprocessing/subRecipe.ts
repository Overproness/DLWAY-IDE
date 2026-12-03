// A recipe run inside a step. "Run a saved recipe here" and "Apply steps to each group" work out a list of steps on a table of their own, in order, in one go, and give the table that comes out. The steps are the ordinary
// tools; the ones that need a second table, the Python or browser-worker tools and the ones that wait for an answer cannot run here, and the step says which.
import { resolvePipeline } from "../../dataHub/transform/parameters";
import { validateStepAgainstSchema } from "./columnBindingEngine";
import { validateFormula } from "@/lib/formula/validate";
import { requireTransform } from "./registry";
import type { DataFrame, PipelineStep, RecipeParameter } from "./types";

/** A saved recipe, kept inside a step: its name, its steps as they were when it was picked, the arguments it takes, and the values given to them. */
export interface RecipeRef {
  /** The saved recipe it was taken from. */
  id: string;
  name: string;
  steps: PipelineStep[];
  parameters?: RecipeParameter[];
  /** The values for the recipe's parameters, by name: the arguments of the call. */
  values?: Record<string, unknown>;
  /** "snapshot": the steps picked stay as they are. "latest": when the recipe is opened or applied, the newest saved recipe of this name is taken (lib/dataHub/transform/usedRecipes.ts). */
  follow?: "snapshot" | "latest";
}

export class SubRecipeError extends Error {}

export const isRecipeRef = (value: unknown): value is RecipeRef => !!value && typeof value === "object" && Array.isArray((value as RecipeRef).steps) && typeof (value as RecipeRef).name === "string";

/** The steps of a recipe with the values of its parameters put in. Throws a sentence naming a parameter that has no usable value. */
export function stepsOfRecipe(ref: RecipeRef): PipelineStep[] {
  const resolved = resolvePipeline({ id: ref.id, name: ref.name, steps: ref.steps, parameters: ref.parameters, fittedStates: {}, version: 1, createdAt: 0, updatedAt: 0 } as never, ref.values);
  if (resolved.issues.length > 0) throw new SubRecipeError(`${ref.name}: ${resolved.issues[0].message}`);
  return resolved.pipeline.steps;
}

/** The steps on a table, one after the other; the table that comes out. */
export function runSteps(df: DataFrame, steps: readonly PipelineStep[], where = "the recipe"): DataFrame {
  let current = df;
  for (const step of steps) {
    if (!step.enabled) continue;
    const tool = requireTransform(step.transformId);
    if (tool.multiInput) throw new SubRecipeError(`${tool.name} needs a second table, so it cannot be used inside ${where}.`);
    if (tool.fitAsync || tool.mainThreadOnly || tool.workerRequired) throw new SubRecipeError(`${tool.name} runs in the background, so it cannot be used inside ${where}.`);
    const name = step.label ?? tool.name;
    // what the form of the step would have said, said here: a setting left empty, a column the table does not have
    const unfilled = tool.validateParams?.(step.params as never);
    if (unfilled) throw new SubRecipeError(`${name}: ${unfilled}`);
    const absent = validateStepAgainstSchema(step, { columns: current.columns.map((c) => ({ name: c.name, type: c.type })) } as never).errors.find((e) => e.severity === "error");
    if (absent) throw new SubRecipeError(`${name}: ${absent.message}`);
    for (const [key, field] of Object.entries(tool.paramsSchema.properties)) {
      if (field.type !== "formula" || typeof step.params[key] !== "string") continue;
      const wrong = validateFormula(step.params[key] as string, current.columns.map((c) => c.name)).find((i) => i.level === "error");
      if (wrong) throw new SubRecipeError(`${name}: ${wrong.message}`);
    }
    try {
      const { result } = tool.fitTransform(current, step.params as never);
      // a step that says it did not hold (a formula that could not be read, an assertion that failed) stops the recipe rather than going on with the table as it was
      if (result.assertionPassed === false) throw new Error(result.diagnostics.join("; ") || "It did not hold.");
      current = result.df;
    } catch (err) {
      throw new SubRecipeError(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return current;
}

/** The rows of a table at these positions, as a table. */
export function rowsOf(df: DataFrame, positions: readonly number[]): DataFrame {
  return { rowCount: positions.length, columns: df.columns.map((c) => ({ ...c, values: positions.map((i) => c.values[i]) })), ...(df.metadata ? { metadata: df.metadata } : {}) };
}
