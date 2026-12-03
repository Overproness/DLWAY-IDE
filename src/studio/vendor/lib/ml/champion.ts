// Champion / challenger: which model of a project is the one in use for a purpose (a "slot": churn, price …), and what happens to it when a better model arrives. A challenger that a quality gate approves
// (it beat the current champion's evaluation by the margin the gate asks for) becomes the champion and the old champion is retired, with the dates and a pointer each way; a challenger the gate
// rejects is kept as a challenger and the champion stays. The stage lives in the model asset's metadata, so the Compare models page, the registry and the pipelines all read the same thing.
import { getAsset, getProjectAssets, upsertAsset, type ProjectAsset } from "@/lib/project-store";

export type ModelStage = "champion" | "challenger" | "retired";

export interface StageEvent {
  at: number;
  stage: ModelStage;
  slot: string;
  /** The quality-gate decision that moved it, or the champion it replaced / was replaced by. */
  decisionId?: string;
  otherModelId?: string;
  note: string;
}

export const stageOf = (asset: Pick<ProjectAsset, "metadata"> | null | undefined): ModelStage | null => {
  const s = asset?.metadata?.stage;
  return s === "champion" || s === "challenger" || s === "retired" ? s : null;
};

const isModelAsset = (asset: ProjectAsset): boolean => asset.type === "modelArtifact";

/** The model in use for a slot, or null. */
export function championOf(projectId: string, slot: string): ProjectAsset | null {
  return getProjectAssets(projectId).find((a) => isModelAsset(a) && a.metadata?.championSlot === slot && stageOf(a) === "champion") ?? null;
}

/** Every model that has been in a slot, the champion first, then challengers, then the retired, newest first. */
export function slotHistory(projectId: string, slot: string): ProjectAsset[] {
  const order: Record<string, number> = { champion: 0, challenger: 1, retired: 2 };
  return getProjectAssets(projectId)
    .filter((a) => isModelAsset(a) && a.metadata?.championSlot === slot)
    .sort((a, b) => (order[stageOf(a) ?? "retired"] ?? 3) - (order[stageOf(b) ?? "retired"] ?? 3) || b.updatedAt - a.updatedAt);
}

const eventsOf = (asset: ProjectAsset): StageEvent[] => (Array.isArray(asset.metadata?.stageHistory) ? (asset.metadata.stageHistory as StageEvent[]) : []);

export interface PromotionOutcome {
  /** "promoted": the model is now the champion; "kept": the champion stays and the model is a challenger; "first": there was no champion, so the model is it. */
  result: "promoted" | "kept" | "first";
  champion: ProjectAsset;
  retired?: ProjectAsset;
  message: string;
}

/** Applies a gate's decision for a model in a slot. An approval makes it the champion (the one that was is retired); a rejection leaves the champion as it is and marks the model a challenger. */
export function promote(projectId: string, modelAssetId: string, slot: string, decision: { approved: boolean; id?: string; summary?: string }): PromotionOutcome {
  const model = getAsset(modelAssetId, projectId);
  if (!model || !isModelAsset(model)) throw new Error("That model is not in the project.");
  const now = Date.now();
  const current = championOf(projectId, slot);
  const record = (asset: ProjectAsset, stage: ModelStage, event: Omit<StageEvent, "at" | "stage" | "slot">, extra: Record<string, unknown> = {}): ProjectAsset =>
    upsertAsset({ ...asset, metadata: { stage, championSlot: slot, stageHistory: [...eventsOf(asset), { at: now, stage, slot, ...event }], ...extra } }, projectId) as ProjectAsset;

  if (current && current.id === model.id) {
    return { result: "kept", champion: current, message: `"${model.name}" is already the champion of ${slot}.` };
  }
  if (!decision.approved) {
    const challenger = record(model, "challenger", { decisionId: decision.id, otherModelId: current?.id, note: `Not promoted: ${decision.summary ?? "the quality gate rejected it"}` }, { challengedAt: now });
    return { result: "kept", champion: current ?? challenger, message: current ? `The champion of ${slot}, "${current.name}", stays: "${model.name}" did not pass the gate.` : `"${model.name}" did not pass the gate, and ${slot} has no champion yet.` };
  }
  const champion = record(model, "champion", { decisionId: decision.id, otherModelId: current?.id, note: current ? `Promoted over "${current.name}"` : "Promoted: the first champion" }, { promotedAt: now, replaced: current?.id ?? null });
  let retired: ProjectAsset | undefined;
  if (current) retired = record(current, "retired", { decisionId: decision.id, otherModelId: model.id, note: `Replaced by "${model.name}"` }, { retiredAt: now, replacedBy: model.id });
  return { result: current ? "promoted" : "first", champion, retired, message: current ? `"${model.name}" is the new champion of ${slot}; "${current.name}" is retired.` : `"${model.name}" is the champion of ${slot}.` };
}
