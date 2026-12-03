// Whether a step gives the same table when its inputs and settings are the same. A step that does can have its earlier result reused (runtime/resultCache.ts); one that reads the clock or draws random numbers cannot.
// A SQL query is read for the functions that do (random(), now(), the current date, a sample of the rows with no seed); a Transform recipe for the formulas that read the clock and the steps that default to today.

const SQL_VOLATILE = /\b(?:random|rand|now|today|uuid|gen_random_uuid|getdate|sysdate|setseed|get_current_timestamp)\s*\(|\bcurrent_(?:date|time|timestamp)\b|\blocaltimestamp\b|\btablesample\b|\busing\s+sample\b/i;

/** True when the query gives the same table for the same inputs. */
export function sqlIsDeterministic(sql: string): boolean {
  return !SQL_VOLATILE.test(sql.replace(/'(?:[^']|'')*'/g, "''"));
}

const FORMULA_VOLATILE = /\b(?:NOW|TODAY|UTCNOW)\s*\(/i;

/** True when a recipe's steps give the same table for the same input: none reads the clock in a formula, and a step that defaults to today (a history merge with no date) is given one. */
export function recipeIsDeterministic(steps: readonly { transformId: string; params: unknown }[]): boolean {
  for (const step of steps) {
    const params = (step.params ?? {}) as Record<string, unknown>;
    if (step.transformId === "scd-merge" && !String(params.asOf ?? "").trim()) return false;
    if (FORMULA_VOLATILE.test(JSON.stringify(params))) return false;
  }
  return true;
}
