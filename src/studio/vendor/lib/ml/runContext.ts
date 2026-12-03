// What a training run belongs to, fixed at the moment it starts.
//
// A run can outlive the view that began it: the person switches project, or opens another model,
// while it trains. Anything that reads "the active project" or "the active graph" when the run
// FINISHES then files the model, the run record and their links under the wrong project. So the
// things a run belongs to are read once, when it starts, and carried to the end in this object
// (lib/ml/modelSaving.ts writes to `projectId` and links to the ids named here).
//
// Pure data plus two small constructors; no React and no storage of its own.

import { getActiveProject } from "@/lib/project-store";
import type { CapsuleStart } from "@/lib/repro/capsule/schema";

/** The graph and training settings a run was started from, copied so later edits don't change what the run says it used. */
export interface DesignSnapshot {
  nodes: unknown[];
  connections: unknown[];
  training: Record<string, unknown>;
}

export interface RunContext {
  /** "builder": the Model Builder named the graph and dataset itself, so they are taken as given.
   *  "editor": any other run (a script in the Code editor); only the project is fixed, and graph and
   *  dataset are found the way they always were. */
  source: "builder" | "editor";
  projectId: string;
  modelGraphId: string | null;
  design: DesignSnapshot | null;
  datasetId: string | null;
  datasetName: string | null;
  /** The version of the dataset the run reads, whether the person chose it or it was the newest. */
  datasetVersionId: string | null;
  datasetVersionNumber: number | null;
  /** What the run is made of (the script, the design, the data's hash, the seed), fixed when it was asked for. The capsule of the run is finished from it when the run ends. */
  capsule?: CapsuleStart | null;
}

/** A run from the Code editor: bound to the open project and nothing else. Null when none is open. */
export function editorRunContext(): RunContext | null {
  const project = getActiveProject();
  if (!project) return null;
  return { source: "editor", projectId: project.id, modelGraphId: null, design: null, datasetId: null, datasetName: null, datasetVersionId: null, datasetVersionNumber: null, capsule: null };
}

export interface BuilderRunInput {
  modelGraphId: string | null;
  design: DesignSnapshot | null;
  datasetId: string | null;
  datasetName: string | null;
  datasetVersionId: string | null;
  datasetVersionNumber: number | null;
  capsule?: CapsuleStart | null;
}

/** A run of the Model Builder, bound to the open project and to exactly the graph, settings and
 *  dataset version it was started with. Null when no project is open. */
export function builderRunContext(input: BuilderRunInput): RunContext | null {
  const project = getActiveProject();
  if (!project) return null;
  return {
    source: "builder",
    projectId: project.id,
    modelGraphId: input.modelGraphId,
    design: input.design ? (structuredClone(input.design) as DesignSnapshot) : null,
    datasetId: input.datasetId,
    datasetName: input.datasetName,
    datasetVersionId: input.datasetVersionId,
    datasetVersionNumber: input.datasetVersionNumber,
    capsule: input.capsule ?? null,
  };
}

/** The name a run's model is saved under. Trained on the dataset's current version it keeps the name
 *  it was given; trained on any other it is named for that version, so it neither replaces the model
 *  trained on the current one (the same file in a project folder) nor passes for it in a model list. */
export function modelNameForVersion(modelName: string, versionNumber: number | null | undefined, currentVersionNumber: number | null | undefined): string {
  if (!modelName.trim() || !versionNumber || !currentVersionNumber || versionNumber === currentVersionNumber) return modelName;
  return `${modelName.trim()}-v${versionNumber}`;
}
