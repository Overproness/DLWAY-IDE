"use client";

// The saved model a run starts from, as the builder needs it: its name for the generated code, its
// weights to hand to the run, and — set against the graph — which layers would start from it and
// which would start fresh (startingWeights.ts). Reading the weights is lazy: nothing is read until a
// model has been chosen, and nothing asks the Code editor for anything until the person opens the
// Training dialog, so a view that never uses this stays as light as before.

import { useEffect, useMemo, useState } from "react";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import type { ModelRegistryEntry } from "@/lib/ml/modelRegistry";
import { readSavedModel } from "@/lib/ml/readSavedModel";
import { getSavedModels, subscribeSavedModels } from "@/lib/workspace-store";
import type { ModelEstimate } from "./resourceEstimator";
import { planWarmStart, type WarmStartPlan } from "./startingWeights";
import type { ModelGraph } from "./types";

/** The project's saved models, kept current while the view is mounted. Browser models need nothing but
 *  the project; folder models appear once the editor has been asked (`requestSavedModels`). */
export function useSavedModels(): ModelRegistryEntry[] {
  const [models, setModels] = useState<ModelRegistryEntry[]>(getSavedModels);
  useEffect(() => subscribeSavedModels(setModels), []);
  return models;
}

export type StartingModelStatus = "none" | "loading" | "ready" | "missing";

export interface StartingModel {
  path: string | null;
  /** The model's name, from the model list, or from its file name while the list does not have it. */
  name: string | null;
  status: StartingModelStatus;
  artifact: ModelArtifactFile | null;
  plan: WarmStartPlan | null;
}

const nameFromPath = (path: string) => path.replace(/^.*\//, "").replace(/\.json$/, "");

export function useStartingModel(path: string | null, graph: ModelGraph, estimate: ModelEstimate | null): StartingModel {
  const models = useSavedModels();
  const [read, setRead] = useState<{ path: string; file: ModelArtifactFile | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    void readSavedModel(path).then((file) => {
      if (!cancelled) setRead({ path, file });
    });
    return () => {
      cancelled = true;
    };
  }, [path]);

  const artifact = path && read?.path === path ? read.file : null;
  const status: StartingModelStatus = !path ? "none" : read?.path !== path ? "loading" : read.file ? "ready" : "missing";
  const plan = useMemo(() => (artifact ? planWarmStart(graph, estimate, artifact) : null), [artifact, estimate, graph]);
  const name = path ? (models.find((model) => model.path === path)?.name ?? nameFromPath(path)) : null;
  return { path, name, status, artifact, plan };
}
