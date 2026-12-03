import type { DatasetSchema } from "./columnSchema";
import type { PreprocessingPipeline, PipelineStep, SerializedDataFrame, FittedStepState } from "./types";

export interface InferSchemaRequest {
  type: "infer-schema";
  id: string;
  datasetId: string;
  datasetName: string;
  headers: string[];
  rows: (string | number | boolean | null)[][];
  sourceKind: "file" | "databaseQuery";
}

export interface InferSchemaResponse {
  type: "schema-inferred";
  id: string;
  schema: DatasetSchema;
  frame: SerializedDataFrame;
}

// ── Main thread → Worker ──────────────────────────────────────────────────────

export type WorkerRequest =
  | {
      type: "fit-transform";
      id: string;
      pipeline: PreprocessingPipeline;
      dataFrame: SerializedDataFrame;
    }
  | {
      type: "transform-only";
      id: string;
      pipeline: PreprocessingPipeline;
      dataFrame: SerializedDataFrame;
    }
  | {
      type: "fit-step";
      id: string;
      step: PipelineStep;
      pipeline: PreprocessingPipeline;   // for context (targetColumn, etc.)
      dataFrame: SerializedDataFrame;
    }
  | {
      type: "cancel";
      id: string;
    }
  | {
      // Runs ONE transform's own fitTransform/fitAsync directly (not PipelineRunner) — mirrors
      // graphRunner.ts's own per-node main-thread branch exactly, including that an assertion
      // failure is reported back for the CALLER to turn into a hard error, rather than
      // PipelineRunner.fitTransform's own pipeline-level behavior of logging a warning and
      // silently continuing. See graphRunner.ts's own header comment for why a workerRequired
      // node needs this exact semantic, not the pipeline-level one. Deliberately single-input
      // only (multiInput transforms — join/union — aren't in scope; none of the workerRequired
      // transforms are multiInput today).
      type: "run-transform-step";
      id: string;
      transformId: string;
      params: Record<string, unknown>;
      dataFrame: SerializedDataFrame;
      /** When given, the transform learns from these rows (the train rows of a split table) and is then applied to `dataFrame`. */
      fitDataFrame?: SerializedDataFrame;
    }
  | InferSchemaRequest;

// ── Worker → Main thread ──────────────────────────────────────────────────────

export interface WorkerResultData {
  pipeline: PreprocessingPipeline;
  dataFrame: SerializedDataFrame;
  diagnostics: string[];
  fittedState?: FittedStepState;
}

export interface TransformStepResultData {
  dataFrame: SerializedDataFrame;
  diagnostics: string[];
  /** false means the transform's own assertion failed — the caller decides what to do (currently:
   *  throw, mirroring graphRunner.ts's main-thread branch). Absent/true means no assertion issue. */
  assertionPassed?: boolean;
}

export type WorkerResponse =
  | { type: "ready" }
  | { type: "result"; id: string; data: WorkerResultData }
  | { type: "fitted-step"; id: string; fittedState: FittedStepState }
  | { type: "transform-step-result"; id: string; data: TransformStepResultData }
  | { type: "progress"; id: string; stepIndex: number; totalSteps: number; stepName: string }
  | { type: "error"; id: string; text: string }
  | InferSchemaResponse;
