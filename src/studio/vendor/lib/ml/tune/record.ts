// A search kept in the project, as a `tuningStudy` asset: its settings, every trial, and the best. Saved as trials finish, so a search that is closed
// or cancelled is still there and can be continued. The whole study lives in the asset's metadata: a few hundred trials of a handful of settings is a
// few tens of kilobytes.

import { getAsset, getAssetsByType, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import type { StopReason } from "./study";
import type { CrossValidation } from "./classicalTrial";
import type { Direction, Params, SearchSpace, Trial, TuneMethod } from "./types";

export interface StudyRecord {
  /** The asset's id. */
  id: string;
  name: string;
  /** What is tuned: the algorithm's node type ("random_forest") or "neural_network". */
  algorithm: string;
  engine: "classical" | "neural";
  method: TuneMethod;
  metric: string;
  direction: Direction;
  /** How trials are scored, in words ("5-fold cross-validation on the train and validation rows"). */
  validation: string;
  seed: number;
  maxTrials: number;
  timeBudgetMs?: number;
  patience?: number;
  space: SearchSpace;
  trials: Trial[];
  status: "running" | "done" | "stopped" | "failed";
  stopped?: StopReason;
  /** What the model scores with the settings it has now, before any search: the number to beat. */
  baseline?: { value: number; params: Params };
  /** The best settings scored ONCE on the test rows, which no trial was scored on, when the search ended. Shown beside the validation score, never used to choose. */
  testScore?: { value: number; rows: number; params: Params };
  /** In words, why no test score was made (no test rows, or the script could not run). */
  testNote?: string;
  /** With k-fold or leave-one-out validation: the best settings' score in every fold, and over all the folds' predictions together. */
  crossValidation?: CrossValidation;
  /** Said when the search had far more trials than validation rows of its rarest class: the best score may be the luckiest one. */
  warning?: string;
  best: { number: number; value: number; params: Params } | null;
  datasetName: string;
  targetColumn: string;
  /** The node (or "training") each setting belongs to, for neural networks; classical settings all belong to one node. */
  nodeId?: string;
  modelGraphId?: string;
  startedAt: number;
  finishedAt?: number;
  message?: string;
}

export const newStudyId = (): string => `tuning-study-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export function isStudyAsset(asset: ProjectAsset | null | undefined): boolean {
  const meta = asset?.metadata as Partial<StudyRecord> | undefined;
  return !!asset && asset.type === "tuningStudy" && !!meta && Array.isArray(meta.trials) && typeof meta.algorithm === "string";
}

export function studyOf(asset: ProjectAsset | null | undefined): StudyRecord | null {
  return isStudyAsset(asset) ? ({ ...(asset!.metadata as unknown as StudyRecord), id: asset!.id, name: asset!.name } as StudyRecord) : null;
}

export function saveStudy(projectId: string, study: StudyRecord, inputs: string[] = []): ProjectAsset | null {
  const { id, name, ...rest } = study;
  return upsertAsset(
    {
      id,
      type: "tuningStudy",
      name,
      status: study.status === "running" ? "running" : study.status === "failed" ? "failed" : "ready",
      module: "modelBuilder",
      inputs: inputs.filter((i) => !!getAsset(i, projectId)),
      metadata: rest as unknown as Record<string, unknown>,
    },
    projectId,
  );
}

/** The studies of a project, newest first. */
export function listStudies(projectId: string): StudyRecord[] {
  return getAssetsByType("tuningStudy", projectId)
    .map(studyOf)
    .filter((s): s is StudyRecord => !!s)
    .sort((a, b) => b.startedAt - a.startedAt);
}

/** A study that was running when the page closed is not running any more. */
export function settle(study: StudyRecord): StudyRecord {
  return study.status === "running" ? { ...study, status: "stopped", stopped: "cancelled", message: "Interrupted: the page was closed or reloaded while it was running. Continue it to run more trials." } : study;
}
