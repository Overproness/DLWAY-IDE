// What a project model says about itself, as far as fine-tuning is concerned: which columns feed it,
// what it predicts, and whether that is known. Read from the saved artifact and from what the project
// recorded about the model's asset; both are consulted because older models carry one or the other.

import type { ModalityInput, ModalityOutput, ModelArtifactFile } from "@/lib/ml/modelArtifact";

/** One output of a model, as it is fitted: against its own target column. */
export interface TuneHead {
  /** The output layer's name — set for a model with several outputs, where each loss is named by it. */
  name: string | null;
  targetColumn: string;
  regression: boolean;
  /** The class labels in output order; empty for regression. */
  classNames: string[];
}

export interface ProjectModelFacts {
  modelName: string;
  input: ModalityInput;
  output: ModalityOutput;
  /** The input columns, in order. Empty when the model never recorded them. */
  featureNames: string[];
  /** Whether the model has two or more outputs (each with its own target column). */
  multi: boolean;
  /** Every output; for a single-output model, one head — with an empty `targetColumn` when the model
   *  does not record what it predicts, which only the person can say. */
  heads: TuneHead[];
  /** The single output's recorded class labels (a classifier), or none. */
  classNames: string[];
}

export interface RecordedModel {
  targetColumn?: string;
  classNames?: string[];
  featureNames?: string[];
}

export function describeProjectModel(artifact: ModelArtifactFile, recorded: RecordedModel = {}): ProjectModelFacts {
  const featureNames = artifact.featureNames?.length ? artifact.featureNames : (recorded.featureNames ?? []);
  const multi = (artifact.heads?.length ?? 0) > 1;
  const regression = artifact.modality.output === "regression";
  const classNames = artifact.classNames ?? recorded.classNames ?? [];
  const heads: TuneHead[] = multi
    ? artifact.heads!.map((head) => ({ name: head.name, targetColumn: head.targetColumn, regression: head.taskType === "regression", classNames: head.classNames ?? [] }))
    : [{ name: null, targetColumn: recorded.targetColumn?.trim() ?? "", regression, classNames: regression ? [] : classNames }];
  return { modelName: artifact.modelName, input: artifact.modality.input, output: artifact.modality.output, featureNames, multi, heads, classNames };
}

/** The same model with a target column chosen for its one output — what a model that records none needs. */
export function withTarget(facts: ProjectModelFacts, targetColumn: string): ProjectModelFacts {
  if (facts.multi) return facts;
  return { ...facts, heads: facts.heads.map((head) => ({ ...head, targetColumn: targetColumn.trim() })) };
}
