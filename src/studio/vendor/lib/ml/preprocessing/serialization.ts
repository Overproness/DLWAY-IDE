import type { DatasetSchema } from "./columnSchema";
import type { ColumnType, PreprocessingPipeline } from "./types";
import { getTransform } from "./registry";

export const PREP_FLOW_FORMAT_VERSION = 1 as const;

export interface PrepFlowArtifact {
  formatVersion: typeof PREP_FLOW_FORMAT_VERSION;
  pipeline: PreprocessingPipeline;
  /** Column schema at the pipeline entry point (before any steps). */
  inputSchema: DatasetSchema;
  /** Column schema after all steps have been applied. */
  outputSchema: DatasetSchema;
  sampleRowCount: number;
  fittedAt: string;   // ISO 8601
  inputDatasetId: string;
  inputDatasetName: string;
  datasetSnapshotHash?: string;
  /** Set when this artifact is bundled into a ModelArtifactFile. */
  boundModelArtifactId?: string;
}

type LegacyColumnMeta = {
  name: string;
  type: string;
  nullable?: boolean;
  sampleValues?: string[];
};

function normalizeSchema(
  schema: DatasetSchema | LegacyColumnMeta[],
  pipeline: PreprocessingPipeline,
  sampleRowCount: number,
  fallbackName: string,
): DatasetSchema {
  if (!Array.isArray(schema)) return schema;
  return {
    datasetId: pipeline.inputDatasetId ?? "unknown-dataset",
    datasetName: fallbackName,
    rowCount: sampleRowCount,
    inferredAt: Date.now(),
    sourceKind: "file",
    columns: schema.map((column) => ({
      name: column.name,
      type: column.type as ColumnType,
      nullable: Boolean(column.nullable),
      uniqueCount: column.sampleValues?.length ?? 0,
      sampleValues: column.sampleValues ?? [],
    })),
  };
}

export function serializePrepFlow(
  pipeline: PreprocessingPipeline,
  inputSchema: DatasetSchema | LegacyColumnMeta[],
  outputSchema: DatasetSchema | LegacyColumnMeta[],
  sampleRowCount: number,
  inputDatasetId?: string,
  inputDatasetName?: string,
): PrepFlowArtifact {
  const normalizedInput = normalizeSchema(inputSchema, pipeline, sampleRowCount, inputDatasetName ?? "Input Dataset");
  const normalizedOutput = normalizeSchema(outputSchema, pipeline, sampleRowCount, `${normalizedInput.datasetName} output`);
  return {
    formatVersion: PREP_FLOW_FORMAT_VERSION,
    pipeline,
    inputSchema: normalizedInput,
    outputSchema: normalizedOutput,
    sampleRowCount,
    fittedAt: new Date().toISOString(),
    inputDatasetId: inputDatasetId ?? normalizedInput.datasetId,
    inputDatasetName: inputDatasetName ?? normalizedInput.datasetName,
  };
}

export function deserializePrepFlow(raw: unknown): PrepFlowArtifact | null {
  if (!isValidPrepFlowArtifact(raw)) return null;
  return raw;
}

export function isValidPrepFlowArtifact(value: unknown): value is PrepFlowArtifact {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.formatVersion === PREP_FLOW_FORMAT_VERSION &&
    typeof v.fittedAt === "string" &&
    v.pipeline !== null &&
    typeof v.pipeline === "object" &&
    Array.isArray((v.pipeline as Record<string, unknown>).steps)
  );
}

/**
 * Checks that every step's transformId still exists in the registry.
 * Guards against version drift when transforms are renamed or removed.
 */
export function validatePrepFlowCompatibility(
  artifact: PrepFlowArtifact,
): { ok: boolean; missingTransforms: string[] } {
  const missing: string[] = [];
  for (const step of artifact.pipeline.steps) {
    if (!getTransform(step.transformId)) {
      missing.push(step.transformId);
    }
  }
  for (const fittedState of Object.values(artifact.pipeline.fittedStates || {})) {
    if (!getTransform(fittedState.transformId)) {
      missing.push(fittedState.transformId);
    }
  }
  return { ok: missing.length === 0, missingTransforms: Array.from(new Set(missing)) };
}
