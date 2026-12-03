// Research runs in the run table (M5). A Research run is frozen when it ends, so its tags, note and star are kept beside it by id, in the key-value store.

import { get, put } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { listRuns, listSpecs, listVerifications, notifyResearch } from "@/lib/research/repository";
import type { ResearchSpec } from "@/lib/research/types";
import type { Annotations } from "./annotations";
import { rowFromResearchRun, type RunRow } from "./index";

export const researchAnnotationKey = (projectId: string, runId: string) => `research:annotations:${projectId}:${runId}`;

export async function researchAnnotations(projectId: string, runId: string): Promise<Annotations> {
  return (await get<{ value: Annotations }>(await openStudioDb(), "kv", researchAnnotationKey(projectId, runId)))?.value ?? {};
}

export async function annotateResearchRun(projectId: string, runId: string, patch: Annotations): Promise<void> {
  const next = { ...(await researchAnnotations(projectId, runId)), ...patch };
  if (next.tags) next.tags = [...new Set(next.tags.map((tag) => tag.trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean))].slice(0, 20);
  await put(await openStudioDb(), "kv", { key: researchAnnotationKey(projectId, runId), projectId, value: next });
  notifyResearch(projectId);
}

/** Every Research run of the project as a row: named by its experiment, with its tags, its seed group and its last verification. */
export async function researchRows(projectId: string): Promise<RunRow[]> {
  const runs = await listRuns(projectId);
  if (runs.length === 0) return [];
  const specs = (await listSpecs(projectId)) as ResearchSpec[];
  return Promise.all(
    runs.map(async (run) => {
      const annotations = await researchAnnotations(projectId, run.id);
      const title = specs.find((spec) => spec.hash === run.specHash)?.experiments.find((e) => e.id === run.experimentId)?.title;
      const verdict = (await listVerifications(projectId, run.id)).at(-1)?.verdict;
      const row = rowFromResearchRun(run, { tags: annotations.tags, note: annotations.note, starred: annotations.starred, group: run.environment.group ?? annotations.group ?? undefined });
      return {
        ...row,
        name: title || run.experimentId,
        verified: verdict === "identical" || verdict === "reproduced" || verdict === "not-reproduced" ? verdict : null,
        verifies: run.environment.verifyOf ?? null,
      };
    }),
  );
}
