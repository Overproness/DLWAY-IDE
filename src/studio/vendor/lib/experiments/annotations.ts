// Tags, notes, stars and a group on a run (M5, §4.2): kept on the run's own record, so they travel with it (an export, a capsule, a project folder). A Research run is frozen, so its
// annotations are kept beside it by id.

import { getAsset, upsertAsset } from "@/lib/project-store";

export interface Annotations {
  tags?: string[];
  note?: string;
  starred?: boolean;
  group?: string | null;
}

const clean = (tags: string[]) => [...new Set(tags.map((tag) => tag.trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean))].slice(0, 20);

/** A search trial's row id (lib/experiments/index.ts): the study's record, and which of its trials. */
const TRIAL = /^(.+):trial:(\d+)$/;

function annotationFields(patch: Annotations): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (patch.tags !== undefined) fields.tags = clean(patch.tags);
  if (patch.note !== undefined) fields.note = patch.note.slice(0, 2000);
  if (patch.starred !== undefined) fields.starred = patch.starred;
  if (patch.group !== undefined) fields.group = patch.group;
  return fields;
}

/** Writes the given annotations onto a run's record; what is not given is left as it was. A search trial's are kept on its study's record. False when there is no such run. */
export function annotateRun(projectId: string, runId: string, patch: Annotations): boolean {
  const trial = TRIAL.exec(runId);
  if (trial) {
    const study = getAsset(trial[1], projectId);
    if (!study || study.type !== "tuningStudy") return false;
    const kept = (study.metadata?.annotations ?? {}) as Record<string, Record<string, unknown>>;
    upsertAsset({ ...study, metadata: { annotations: { ...kept, [trial[2]]: { ...kept[trial[2]], ...annotationFields(patch) } } } }, projectId);
    return true;
  }
  const asset = getAsset(runId, projectId);
  if (!asset || asset.type !== "trainingRun") return false;
  upsertAsset({ ...asset, metadata: annotationFields(patch) }, projectId);
  return true;
}

/** Adds a tag to several runs at once. */
export function tagRuns(projectId: string, runIds: readonly string[], tag: string): number {
  let changed = 0;
  for (const id of runIds) {
    const trial = TRIAL.exec(id);
    const current = trial ? (getAsset(trial[1], projectId)?.metadata?.annotations as Record<string, { tags?: unknown }> | undefined)?.[trial[2]]?.tags : getAsset(id, projectId)?.metadata?.tags;
    const tags = Array.isArray(current) ? (current as string[]) : [];
    if (annotateRun(projectId, id, { tags: [...tags, tag] })) changed++;
  }
  return changed;
}
