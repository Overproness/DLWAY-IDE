// The paper's own numbers and what a person said about how they were measured (M9). Kept beside the specification, in the key-value store: confirming a number must not make a new
// specification revision, which would mark the generated project and its runs out of date.

import { get, put } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { assertResearchOwner, notifyResearch } from "../repository";
import { paperFactsSchema } from "../schemas";
import type { PaperFacts } from "../types";

export const paperKey = (projectId: string, sessionId: string) => `research:paper:${projectId}:${sessionId}`;
export const emptyPaperFacts = (): PaperFacts => ({ schemaVersion: 1, reported: [], protocols: [] });

export async function loadPaperFacts(projectId: string, sessionId: string): Promise<PaperFacts> {
  const row = await get<{ value: unknown }>(await openStudioDb(), "kv", paperKey(projectId, sessionId));
  const parsed = paperFactsSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : emptyPaperFacts();
}

export async function savePaperFacts(projectId: string, sessionId: string, facts: PaperFacts): Promise<void> {
  assertResearchOwner(projectId);
  await put(await openStudioDb(), "kv", { key: paperKey(projectId, sessionId), projectId, value: paperFactsSchema.parse(facts) });
  notifyResearch(projectId);
}
