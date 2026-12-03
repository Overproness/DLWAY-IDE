// A calculation typed straight onto a shelf. The formula is checked against the rows of the data, given a name from its own text, and kept as a calculated field of the dataset (so it shows in the field list afterwards and
// can be renamed or reused); typing the same formula again uses the field it already made instead of making a second.
import { compileMeasures, calculatedFieldColumnId, expressionFieldNames, inferResultType, isMeasureExpression, parseExpression } from "./calculatedFields";
import { createCalculatedFieldId, type CalculatedField, type Field } from "./types";

export type AdHocPlan =
  | { ok: true; field: Field; created: CalculatedField | null }
  | { ok: false; error: string };

const MAX_NAME = 36;

/** A name for a calculation from its formula: "Sales * 2", cut at a sensible length, and not the name of a field that already exists (a number is added when it is). */
export function adHocName(expression: string, taken: ReadonlySet<string>): string {
  const compact = expression.replace(/\s+/g, " ").trim();
  const base = compact.length > MAX_NAME ? `${compact.slice(0, MAX_NAME - 1).trimEnd()}…` : compact;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** What typing `text` on a shelf does: the field to put in the well, and the calculated field to add when it is a new one. */
export function planAdHocCalculation(
  text: string,
  options: { datasetId: string; sampleRows: Record<string, unknown>[]; existing: readonly CalculatedField[]; fieldNames: readonly string[]; acceptType?: "dimension" | "measure" | "any" },
): AdHocPlan {
  const expression = text.trim().replace(/^=\s*/, "");
  if (expression === "") return { ok: false, error: "Type a formula, such as [Sales] * 2." };
  const mine = options.existing.filter((c) => c.datasetId === options.datasetId);
  const known = new Set(options.fieldNames);
  const unknown = expressionFieldNames(expression).filter((n) => !known.has(n) && !mine.some((c) => c.name === n));
  if (unknown.length > 0) return { ok: false, error: `There is no field called “${unknown[0]}” in this data.` };
  const inferred = inferResultType(expression, options.sampleRows);
  if (!inferred.ok) return { ok: false, error: inferred.error ?? "The formula could not be read." };
  let resultType = inferred.resultType;
  try {
    const names = new Set(mine.filter((c) => compileMeasures([c]).byId.has(calculatedFieldColumnId(c.id))).map((c) => c.name));
    if (isMeasureExpression(parseExpression(expression), names)) resultType = "measure";
  } catch {
    // the type inferred from the rows stands
  }
  if (options.acceptType === "dimension" && resultType === "measure") return { ok: false, error: "This formula gives a number for each bar, not a category. Put it on a value shelf." };
  const same = mine.find((c) => c.expression.trim() === expression && c.resultType === resultType);
  const calc: CalculatedField = same ?? { id: createCalculatedFieldId(), name: adHocName(expression, new Set([...known, ...mine.map((c) => c.name)])), expression, resultType, datasetId: options.datasetId };
  const id = calculatedFieldColumnId(calc.id);
  const formulaMeasure = resultType === "measure" && compileMeasures([calc]).byId.has(id);
  return { ok: true, field: { name: calc.name, type: resultType, id, calc: true, ...(formulaMeasure ? { formulaMeasure: true } : {}) }, created: same ? null : calc };
}
