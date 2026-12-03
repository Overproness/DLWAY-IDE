import type { DataFrame, ParamsFieldSchema, Transform } from "./types";
import { wholeReferenceName } from "@/lib/dataHub/transform/parameters";

export interface ConfigurationIssue {
  field: string;
  message: string;
}
export function visibleField(
  field: ParamsFieldSchema,
  params: Record<string, unknown>,
  transform: Transform,
  key?: string,
): boolean {
  if (
    transform.id === "join" &&
    key?.startsWith("fuzzy") &&
    key !== "fuzzyMatch" &&
    ((params.matchMode ?? "equal") !== "equal" || !params.fuzzyMatch)
  )
    return false;
  if (!field.visibleWhen) return true;
  const value =
    params[field.visibleWhen.field] ??
    transform.paramsSchema.properties[field.visibleWhen.field]?.default;
  return (
    !!wholeReferenceName(value) ||
    field.visibleWhen.in.includes(value as string | number | boolean)
  );
}
/** The editor validates explicit choices in addition to each transform's execution validation.
 * Legacy automatic scopes are retained until the person edits them. No UI-only keys are saved. */
export function configurationIssues(
  transform: Transform,
  params: Record<string, unknown>,
  input: DataFrame | undefined,
  isNew: boolean,
  legacyScopes?: ReadonlySet<string>,
): ConfigurationIssue[] {
  const issues: ConfigurationIssue[] = [];
  for (const [key, field] of Object.entries(
    transform.paramsSchema.properties,
  )) {
    if (
      !visibleField(field, params, transform, key) ||
      wholeReferenceName(params[key])
    )
      continue;
    if (
      transform.id === "impute-statistic" &&
      (key === "strategy" || key === "columns") &&
      params.columnStrategies !== undefined
    )
      continue;
    const value = params[key];
    const emptyTextFill =
      transform.id === "impute-constant" &&
      key === "fillValue" &&
      Object.hasOwn(params, key);
    const required =
      field.required || transform.paramsSchema.required?.includes(key);
    if (
      (required &&
        (value === undefined ||
          (value === "" && !emptyTextFill) ||
          value === null)) ||
      (isNew &&
        !field.advanced &&
        field.type === "select" &&
        value === undefined)
    ) {
      issues.push({
        field: key,
        message: `Choose ${field.label.toLowerCase()}.`,
      });
      continue;
    }
    if (
      (isNew || (legacyScopes && !legacyScopes.has(key))) &&
      field.type === "multiselect" &&
      !field.enum &&
      !field.typedNames &&
      (field.columnRole === "input" || field.acceptedColumnTypes) &&
      !key.toLowerCase().includes("ignore") &&
      (!Array.isArray(value) || !value.length)
    ) {
      issues.push({
        field: key,
        message: "Select columns, or explicitly choose All compatible columns.",
      });
    }
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) ||
        (field.minimum !== undefined && value < field.minimum) ||
        (field.maximum !== undefined && value > field.maximum))
    )
      issues.push({
        field: key,
        message: `Enter a number${field.minimum !== undefined ? ` of at least ${field.minimum}` : ""}${field.maximum !== undefined ? ` and at most ${field.maximum}` : ""}.`,
      });
    if (
      input &&
      field.type === "columns" &&
      typeof value === "string" &&
      value &&
      !field.allowNewColumn &&
      field.columnSource !== "right" &&
      !input.columns.some((c) => c.name === value)
    )
      issues.push({
        field: key,
        message: `“${value}” is not in the input. Choose an available column.`,
      });
  }
  const error = transform.validateParams?.(params as never);
  if (error) issues.push({ field: "_form", message: error });
  return issues;
}
export function acceptedConfiguration(
  transform: Transform,
  params: Record<string, unknown>,
): Record<string, unknown> {
  // Numeric/text/boolean declared defaults are visible in the editor and become explicit on Apply.
  // Methods, columns, targets and conditional values are never guessed here.
  const result = { ...params };
  for (const [key, schema] of Object.entries(
    transform.paramsSchema.properties,
  )) {
    if (transform.id === "impute-constant" && key === "fillValue") continue;
    if (
      !Object.hasOwn(result, key) &&
      schema.default !== undefined &&
      !["select", "columns", "multiselect", "columnPairs"].includes(
        schema.type,
      ) &&
      visibleField(schema, params, transform, key)
    )
      result[key] = structuredClone(schema.default);
  }
  return result;
}
