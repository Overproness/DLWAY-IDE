import type {
  ColumnType,
  ParamsFieldSchema,
  PipelineStep,
  PreprocessingPipeline,
  StepColumnBinding,
  StepValidationIssue,
  StepValidationResult,
  Transform,
} from "./types";
import type { DatasetSchema } from "./columnSchema";
import { getTransform } from "./registry";

const ALL_TYPES: ColumnType[] = ["float64", "int64", "string", "boolean", "datetime", "unknown"];

function valuesForParam(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return typeof value === "string" && value ? [value] : [];
}

function columnRoleFor(field: ParamsFieldSchema): "input" | "target" | "output" | "passthrough" {
  return field.columnRole ?? "input";
}

function isColumnParam(field: ParamsFieldSchema): boolean {
  return field.type === "columns" || (field.type === "multiselect" && !field.enum);
}

function acceptedTypesFor(field: ParamsFieldSchema): ColumnType[] {
  return field.acceptedColumnTypes?.length ? field.acceptedColumnTypes : ALL_TYPES;
}

export function computeStepBinding(step: PipelineStep, transform?: Transform): StepColumnBinding {
  const binding: StepColumnBinding = { inputColumns: [], targetColumns: [], outputColumns: [] };
  if (!transform) return binding;

  for (const [paramName, field] of Object.entries(transform.paramsSchema.properties)) {
    if (!isColumnParam(field)) continue;
    const names = valuesForParam(step.params[paramName]);
    const role = columnRoleFor(field);
    if (role === "target") binding.targetColumns.push(...names);
    else if (role === "output") binding.outputColumns.push(...names);
    else binding.inputColumns.push(...names);
  }

  return {
    inputColumns: Array.from(new Set(binding.inputColumns)),
    targetColumns: Array.from(new Set(binding.targetColumns)),
    outputColumns: Array.from(new Set(binding.outputColumns)),
  };
}

export function validateStepAgainstSchema(
  step: PipelineStep,
  schema: DatasetSchema | null,
): StepValidationResult {
  const transform = getTransform(step.transformId);
  const errors: StepValidationIssue[] = [];
  const binding = computeStepBinding(step, transform);

  if (!transform) {
    errors.push({ severity: "error", message: `Unknown transform "${step.transformId}".` });
    return { stepId: step.id, binding, errors };
  }

  if (!schema) {
    return { stepId: step.id, binding, errors };
  }

  const schemaMap = new Map(schema.columns.map((column) => [column.name, column]));

  for (const [paramName, field] of Object.entries(transform.paramsSchema.properties)) {
    if (!isColumnParam(field)) continue;
    const selected = valuesForParam(step.params[paramName]);
    const isRequired = field.required || transform.paramsSchema.required?.includes(paramName);
    const minColumns = field.minColumns ?? (isRequired ? 1 : 0);
    const maxColumns = field.maxColumns;
    const acceptedTypes = acceptedTypesFor(field);

    if (selected.length < minColumns) {
      errors.push({
        severity: "error",
        message: `${field.label || paramName} needs at least ${minColumns} column${minColumns === 1 ? "" : "s"}.`,
        param: paramName,
      });
    }

    if (maxColumns !== undefined && selected.length > maxColumns) {
      errors.push({
        severity: "error",
        message: `${field.label || paramName} accepts at most ${maxColumns} column${maxColumns === 1 ? "" : "s"}.`,
        param: paramName,
      });
    }

    for (const columnName of selected) {
      const column = schemaMap.get(columnName);
      if (!column) {
        if (!field.allowNewColumn) {
          errors.push({
            severity: "error",
            message: `Column "${columnName}" is not in the active dataset.`,
            column: columnName,
            param: paramName,
          });
        }
        continue;
      }

      if (!acceptedTypes.includes(column.type)) {
        errors.push({
          severity: "warning",
          message: `"${columnName}" is ${column.type}, expected ${acceptedTypes.join(", ")}.`,
          column: columnName,
          param: paramName,
        });
      }
    }
  }

  return { stepId: step.id, binding, errors };
}

export function validatePipeline(
  pipeline: PreprocessingPipeline | null,
  schema: DatasetSchema | null,
): Record<string, StepValidationResult> {
  if (!pipeline) return {};
  return Object.fromEntries(
    pipeline.steps.map((step) => [step.id, validateStepAgainstSchema(step, schema)]),
  );
}

/**
 * Dry-run schema check (PLAN 6.1): walks the pipeline in its CURRENT step order, tracking which
 * columns are actually available at each point (starting from the source schema, adding each
 * step's declared output columns as it goes), and flags any step whose input/target columns
 * aren't available yet — i.e. an ordering dependency a reorder or upstream edit would break.
 * This is a superset check on top of validateStepAgainstSchema, which only validates against the
 * static source schema and doesn't know that step order matters for columns created mid-pipeline
 * (rename output, derive_column, split_column, etc). Returns human-readable warnings; callers
 * decide whether to block or just surface them (PLAN says warn, not block).
 */
export function simulateSchemaThroughSteps(
  pipeline: PreprocessingPipeline | null,
  schema: DatasetSchema | null,
): string[] {
  if (!pipeline || !schema) return [];
  const available = new Set(schema.columns.map((column) => column.name));
  const warnings: string[] = [];

  for (const step of pipeline.steps) {
    if (!step.enabled) continue;
    const transform = getTransform(step.transformId);
    if (!transform) continue;

    const binding = computeStepBinding(step, transform);
    const missing = [...binding.inputColumns, ...binding.targetColumns].filter((column) => !available.has(column));
    if (missing.length) {
      warnings.push(
        `"${step.label ?? transform.name}" references column(s) not yet available at this point in the pipeline: ${missing.join(", ")}.`,
      );
    }

    binding.outputColumns.forEach((column) => available.add(column));
    for (const [paramName, field] of Object.entries(transform.paramsSchema.properties)) {
      if (!field.allowNewColumn) continue;
      const value = step.params[paramName];
      if (typeof value === "string" && value) available.add(value);
    }
  }

  return warnings;
}

export function staleStepsForDrift(
  pipeline: PreprocessingPipeline | null,
  removedColumns: string[],
  typeChangedColumns: string[],
): string[] {
  if (!pipeline) return [];
  const changed = new Set([...removedColumns, ...typeChangedColumns]);
  if (!changed.size) return [];

  return pipeline.steps
    .filter((step) => {
      const binding = step.columnBinding ?? computeStepBinding(step, getTransform(step.transformId));
      return [...binding.inputColumns, ...binding.targetColumns].some((column) => changed.has(column));
    })
    .map((step) => step.id);
}
