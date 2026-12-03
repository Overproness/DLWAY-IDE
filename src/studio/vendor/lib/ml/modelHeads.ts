// Which output of a model a step scores or applies. A single-output model has one, described by what its asset and file record; a
// model with several (a shared trunk and one head per target — see the multi-output path of Model Builder's code generator) lists
// them in `ModelArtifactFile.heads`, in the order the model returns them, and a step picks one by name (the first by default).
// Pure, and shared by the Evaluate and Batch-predict steps so the two read a model the same way.

import type { ModelArtifactFile, ModelEncoderRef } from "./modelArtifact";

export interface ResolvedModelHead {
  /** Position among the model's outputs (0 for a single-output model). */
  index: number;
  /** The head's name; null for a single-output model. */
  name: string | null;
  targetColumn: string | undefined;
  taskType: "classification" | "binary" | "regression";
  classNames: string[];
  /** True for a model with two or more outputs. */
  multi: boolean;
}

/** Whether a model reads images rather than numeric feature columns. The modality says so when the model was trained with layers that
 *  imply it; a model built only from Flatten and Dense layers may say "unknown", so a model with no feature names and a
 *  height × width × channels input counts too. */
export function modelReadsImages(artifact: Pick<ModelArtifactFile, "modality" | "featureNames" | "inputShape">): boolean {
  if (artifact.modality.input === "image") return true;
  return !artifact.featureNames?.length && artifact.modality.input === "unknown" && artifact.inputShape.length === 3;
}

export type ResolveHeadResult = { ok: true; head: ResolvedModelHead } | { ok: false; message: string };

export function resolveModelHead(input: {
  artifact: ModelArtifactFile;
  /** What the model's project asset records (`taskType`, `targetColumn`, `classNames`). */
  metadata: Record<string, unknown>;
  modelName: string;
  /** Which output, by name; omitted means the first. */
  headName?: string;
  /** For a single-output model that doesn't record its target (one imported from disk). */
  targetOverride?: string;
  /** A step that reads a head on an encoder by running the encoder over a text or picture column (`encoderInputColumn`) says so; any other
   *  step refuses such a model, since the columns of its table are not what it reads. */
  allowEncoder?: boolean;
}): ResolveHeadResult {
  const { artifact, metadata, modelName } = input;
  if (artifact.encoder && !input.allowEncoder) {
    return { ok: false, message: `Model "${modelName}" is a head on the encoder ${artifact.encoder.modelId}: it reads that encoder's vectors for a ${artifact.encoder.kind === "text" ? "text" : "picture"}, not the columns of a table, so this step cannot feed it. Use it in Deployment.` };
  }
  const heads = artifact.heads ?? [];

  if (heads.length > 1) {
    const wanted = input.headName?.trim();
    const index = wanted ? heads.findIndex((h) => h.name === wanted) : 0;
    if (index < 0) return { ok: false, message: `Model "${modelName}" has no output called "${wanted}", its outputs are ${heads.map((h) => `"${h.name}"`).join(", ")}.` };
    const h = heads[index];
    if (h.taskType !== "regression" && (h.classNames?.length ?? 0) < 2) return { ok: false, message: `The "${h.name}" output of model "${modelName}" doesn't record its class labels.` };
    return { ok: true, head: { index, name: h.name, targetColumn: h.targetColumn, taskType: h.taskType, classNames: h.classNames ?? [], multi: true } };
  }

  if (input.headName?.trim()) return { ok: false, message: `Model "${modelName}" has a single output, so there is no output "${input.headName.trim()}" to choose.` };
  const stored = metadata.taskType as string | undefined;
  const taskType = (stored === "regression" || stored === "binary" ? stored : stored === "classification" ? "classification" : artifact.modality.output === "regression" ? "regression" : "classification") as ResolvedModelHead["taskType"];
  const classNames = artifact.classNames ?? (metadata.classNames as string[] | undefined) ?? [];
  if (taskType !== "regression" && classNames.length < 2) return { ok: false, message: `Model "${modelName}" doesn't record its class labels.` };
  const targetColumn = input.targetOverride?.trim() || (metadata.targetColumn as string | undefined);
  return { ok: true, head: { index: 0, name: null, targetColumn, taskType, classNames, multi: false } };
}

/** The column a head on an encoder reads from a table: the step's own choice, else the one the model recorded when it was tuned. A picture
 *  model's pictures are named by the manifest's `media_ref`. Null when a text model recorded no column and the step names none. */
export function encoderInputColumn(encoder: Pick<ModelEncoderRef, "kind">, metadata: Record<string, unknown>, override?: string): string | null {
  const chosen = override?.trim();
  if (chosen) return chosen;
  const recorded = typeof metadata.inputColumn === "string" ? metadata.inputColumn.trim() : "";
  if (recorded) return recorded;
  return encoder.kind === "image" ? "media_ref" : null;
}
