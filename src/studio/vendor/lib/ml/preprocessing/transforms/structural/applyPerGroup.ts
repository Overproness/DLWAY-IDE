// Steps run on a table of their own: once for each group of rows (the customers, each with their own orders: sort them, number them, keep the top two), or once for each row (a recipe used as a function, with the columns of the row
// as its table), and a recipe saved elsewhere run right here, with the values given to its parameters. The steps come from a saved recipe (see lib/ml/preprocessing/subRecipe.ts); what each run gives is stacked into one table, or
// reduced to a single value that is added to the rows it was worked out for.
import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { isRecipeRef, rowsOf, runSteps, stepsOfRecipe, SubRecipeError, type RecipeRef } from "../../subRecipe";

type Params = Record<string, unknown>;
type State = Record<string, never>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
const MAX_RUNS = 100_000;

function stateless(def: { id: string; name: string; description: string; paramsSchema: Transform["paramsSchema"]; validateParams?: (p: Params) => string | null; transform: (df: DataFrame, p: Params) => TransformResult }): void {
  const tool: Transform<Params, State> = {
    id: def.id,
    name: def.name,
    category: "structural",
    priority: 6,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: def.paramsSchema,
    ...(def.validateParams ? { validateParams: def.validateParams } : {}),
    fit: () => ({}) as State,
    transform: (df, params) => def.transform(df, params),
    fitTransform(df, params) {
      return { result: this.transform(df, params, {} as State), state: {} as State };
    },
  };
  registerTransform(tool);
}

/** The tables stacked one under the other, matched by column name; a column a table lacks is empty there. */
export function stackTables(tables: readonly DataFrame[]): DataFrame {
  const order: string[] = [];
  const types = new Map<string, ColumnType>();
  for (const t of tables) {
    for (const c of t.columns) {
      if (!types.has(c.name)) {
        order.push(c.name);
        types.set(c.name, c.type);
      } else if (types.get(c.name) !== c.type) {
        const a = types.get(c.name)!;
        types.set(c.name, (a === "int64" && c.type === "float64") || (a === "float64" && c.type === "int64") ? "float64" : a === "unknown" ? c.type : "string");
      }
    }
  }
  const rowCount = tables.reduce((n, t) => n + t.rowCount, 0);
  const columns: Column[] = order.map((name) => {
    const values: CellValue[] = [];
    for (const t of tables) {
      const own = t.columns.find((c) => c.name === name);
      for (let i = 0; i < t.rowCount; i++) values.push(own ? own.values[i] : null);
    }
    return { name, type: types.get(name)!, values };
  });
  return { rowCount, columns };
}

const keyOf = (v: CellValue): string => (v === null || v === undefined ? "\u0000" : `${typeof v}:${String(v)}`);

stateless({
  id: "apply-per-group",
  name: "Apply Steps to Each Group",
  description: "Run a saved recipe on the rows of each group, or on each row, as a table of its own: sort the customer's orders and keep the first two, number the rows of each store, work out a value for every row. The results are stacked into one table, or reduced to one value added to the rows.",
  paramsSchema: {
    properties: {
      mode: { type: "select", label: "Run it for", enum: ["group", "row"], default: "group", options: [{ value: "group", label: "Each group", hint: "The rows that share a value in the columns chosen" }, { value: "row", label: "Each row", hint: "The row's columns are the table the steps work on" }] },
      groupColumns: { type: "multiselect", label: "Groups (rows that share a value in these columns)", default: [], columnRole: "input", visibleWhen: { field: "mode", in: ["group"] } },
      recipe: { type: "recipe", label: "Steps to run (a saved recipe)", default: null },
      output: { type: "select", label: "What each run gives back", enum: ["stack", "value"], default: "stack", options: [{ value: "stack", label: "Its table", hint: "The tables of all the runs, one under the other" }, { value: "value", label: "One value", hint: "The last column of its first row, added to the rows it was run for" }] },
      resultColumn: { type: "string", label: "Name of the column for the value", default: "result", allowNewColumn: true, visibleWhen: { field: "output", in: ["value"] } },
    },
  },
  validateParams: (p) => {
    if (!isRecipeRef(p.recipe)) return "Pick the recipe to run: save one as a template first.";
    if (text(p.mode, "group") === "group" && names(p.groupColumns).length === 0) return "Pick the columns that make the groups, or run it for each row.";
    return null;
  },
  transform(df, p) {
    if (!isRecipeRef(p.recipe)) throw new SubRecipeError("Pick the recipe to run.");
    const steps = stepsOfRecipe(p.recipe as RecipeRef);
    const mode = text(p.mode, "group");
    const keys = mode === "group" ? names(p.groupColumns).map((n) => df.columns.find((c) => c.name === n) ?? (() => { throw new SubRecipeError(`There is no column "${n}".`); })()) : [];
    // the rows of each run, in the order the groups first appear
    const runs: number[][] = [];
    if (mode === "row") for (let i = 0; i < df.rowCount; i++) runs.push([i]);
    else {
      const seen = new Map<string, number[]>();
      for (let i = 0; i < df.rowCount; i++) {
        const key = keys.map((k) => keyOf(k.values[i])).join("\u0001");
        const run = seen.get(key);
        if (run) run.push(i);
        else {
          const created = [i];
          seen.set(key, created);
          runs.push(created);
        }
      }
    }
    if (runs.length > MAX_RUNS) throw new SubRecipeError(`That is ${runs.length.toLocaleString()} runs; the most is ${MAX_RUNS.toLocaleString()}. Use bigger groups.`);
    const results = runs.map((positions) => runSteps(rowsOf(df, positions), steps, "a step that runs for each group"));
    const note = `${runs.length.toLocaleString()} run${runs.length === 1 ? "" : "s"} of ${steps.filter((s) => s.enabled).length} step${steps.length === 1 ? "" : "s"}`;
    if (text(p.output, "stack") === "value") {
      const name = text(p.resultColumn, "result") || "result";
      const values: CellValue[] = new Array(df.rowCount).fill(null);
      let type: ColumnType = "string";
      runs.forEach((positions, k) => {
        const out = results[k];
        const last = out.columns[out.columns.length - 1];
        const value = last && out.rowCount > 0 ? last.values[0] : null;
        if (last && k === 0) type = last.type;
        for (const i of positions) values[i] = value;
      });
      const columns = [...df.columns.filter((c) => c.name !== name), { name, type, values }];
      return { df: { rowCount: df.rowCount, columns }, diagnostics: [note] };
    }
    // each run's table, with the columns of the group put in front when its steps left them out
    const stacked = results.map((out, k) => {
      if (keys.length === 0) return out;
      const have = new Set(out.columns.map((c) => c.name));
      const first = runs[k][0];
      const added: Column[] = keys.filter((c) => !have.has(c.name)).map((c) => ({ name: c.name, type: c.type, values: new Array<CellValue>(out.rowCount).fill(c.values[first]) }));
      return { ...out, columns: [...added, ...out.columns] };
    });
    return { df: stackTables(stacked), diagnostics: [note] };
  },
});

stateless({
  id: "use-recipe",
  name: "Run a Saved Recipe",
  description: "Run a saved recipe right here, on the table as it stands, as a function with arguments: the values given to the recipe's parameters. One recipe can be used in many others and on any table that has the columns it reads. Choose to follow the newest saved copy of it, or to keep the steps as they are now.",
  paramsSchema: {
    properties: {
      recipe: { type: "recipe", label: "Recipe", default: null },
    },
  },
  validateParams: (p) => (isRecipeRef(p.recipe) ? null : "Pick the recipe to run: save one as a template first."),
  transform(df, p) {
    if (!isRecipeRef(p.recipe)) throw new SubRecipeError("Pick the recipe to run.");
    const ref = p.recipe as RecipeRef;
    const out = runSteps(df, stepsOfRecipe(ref), `“${ref.name}”`);
    return { df: out, diagnostics: [`Ran “${ref.name}”: ${ref.steps.filter((s) => s.enabled).length} step${ref.steps.length === 1 ? "" : "s"}${ref.follow === "latest" ? ", the newest saved copy" : ""}`] };
  },
});
