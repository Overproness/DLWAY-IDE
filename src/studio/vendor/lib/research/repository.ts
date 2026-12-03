import { get, getAllByIndex, put, txDone, getAll, runTransaction } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { getActiveProjectId, getProjectLockState } from "@/lib/project-store";
import { sessionSchema, documentSchema, specSchema, extractionRecordSchema, generationSchema, runSchema } from "./schemas";
import { fingerprint, newId } from "./hash";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { aiOffReason } from "@/lib/ai/switches";
import type { ResearchSession, PaperDocument, ResearchSpec, ExtractionRecord, GenerationManifest, ResearchRun } from "./types";
import type { VerificationRecord } from "@/lib/repro/verify/verdict";

export const RESEARCH_CHANGED = "studio:researchChanged";
export function notifyResearch(projectId: string): void { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(RESEARCH_CHANGED, { detail: { projectId } })); }
export function assertResearchOwner(projectId: string): void {
  const disabled = aiOffReason("research", projectId); if (disabled) throw new Error(disabled);
  if (typeof window !== "undefined" && (getActiveProjectId() !== projectId || getProjectLockState() !== "leader")) throw new Error("LOCK_LOST: reopen this project and acquire its write lock.");
}
export async function createSession(projectId: string, title = "Untitled research"): Promise<ResearchSession> {
  assertResearchOwner(projectId);
  const now = Date.now();
  const session = sessionSchema.parse({ schemaVersion: 1, id: newId("research"), projectId, title, mode: "reproduce", assignments: [], selectedExperimentId: null, latestSpecId: null, state: "draft", revision: 1, diagnostic: null, createdAt: now, updatedAt: now });
  await put(await openStudioDb(), "researchSessions", session); notifyResearch(projectId); return session;
}
export async function listSessions(projectId: string): Promise<ResearchSession[]> { return (await getAllByIndex<ResearchSession>(await openStudioDb(), "researchSessions", "by_project", projectId)).map(s => sessionSchema.parse(s)).sort((a, b) => b.updatedAt - a.updatedAt); }
export async function getSession(id: string): Promise<ResearchSession> { const row = await get<ResearchSession>(await openStudioDb(), "researchSessions", id); if (!row) throw new Error("Research session was removed."); return sessionSchema.parse(row); }
export async function updateSession(session: ResearchSession, changes: Partial<ResearchSession>): Promise<ResearchSession> {
  assertResearchOwner(session.projectId);
  const next = sessionSchema.parse({ ...session, ...changes, id: session.id, projectId: session.projectId, revision: session.revision + 1, updatedAt: Date.now() });
  const db = await openStudioDb(); const tx = db.transaction("researchSessions", "readwrite"); const done = txDone(tx);
  const req = tx.objectStore("researchSessions").get(session.id);
  req.onsuccess = () => { const current = req.result as ResearchSession | undefined; if (!current || current.revision !== session.revision) tx.abort(); else tx.objectStore("researchSessions").put(next); };
  try { await done; } catch { throw new Error("FILE_CONFLICT: the research session changed; reload and retry."); }
  notifyResearch(session.projectId); return next;
}
export async function listDocuments(projectId: string): Promise<PaperDocument[]> { return (await getAllByIndex<PaperDocument>(await openStudioDb(), "researchDocuments", "by_project", projectId)).map(d => documentSchema.parse(d)); }
export async function saveDocument(document: PaperDocument): Promise<void> { assertResearchOwner(document.projectId); await put(await openStudioDb(), "researchDocuments", documentSchema.parse(document)); notifyResearch(document.projectId); }
export async function saveExtraction(record: ExtractionRecord): Promise<void> { assertResearchOwner(record.projectId); await put(await openStudioDb(), "researchExtractions", extractionRecordSchema.parse(record)); }
export async function listExtractions(sessionId: string): Promise<ExtractionRecord[]> { return getAllByIndex(await openStudioDb(), "researchExtractions", "by_session", sessionId); }
export async function saveSpec(spec: ResearchSpec): Promise<ResearchSpec> {
  assertResearchOwner(spec.projectId); const accepted = specSchema.parse({ ...spec, hash: await fingerprint({ ...spec, hash: "" }) });
  const db = await openStudioDb(); if (await get(db, "researchSpecRevisions", accepted.id)) throw new Error("Spec revisions are immutable; assign a fresh revision ID.");
  await put(db, "researchSpecRevisions", accepted); notifyResearch(spec.projectId); return accepted;
}
export async function getSpec(id: string): Promise<ResearchSpec> { const row = await get(await openStudioDb(), "researchSpecRevisions", id); return specSchema.parse(row); }
export async function saveGeneration(generation: GenerationManifest): Promise<void> { assertResearchOwner(generation.projectId); await put(await openStudioDb(), "researchGenerations", generationSchema.parse(generation)); notifyResearch(generation.projectId); }
export async function listGenerations(projectId: string): Promise<GenerationManifest[]> { return getAllByIndex(await openStudioDb(), "researchGenerations", "by_project", projectId); }
export async function listSpecs(projectId: string): Promise<ResearchSpec[]> { return getAllByIndex(await openStudioDb(), 'researchSpecRevisions', 'by_project', projectId); }
/** Called once when restoring a Research view. Remote work is inspected before any resume. */
export async function recoverInterruptedRuns(projectId: string): Promise<void> {
  assertResearchOwner(projectId);
  for (const run of await listRuns(projectId)) if (run.status === 'running' && run.environment.segmentState !== 'paused') await saveRun({ ...run, status: run.runtime.startsWith('native-') ? 'execution_unknown' : 'cancelled', diagnostic: run.runtime.startsWith('native-') ? 'The browser closed during execution. Reconcile the existing remote run before resuming.' : 'The browser worker stopped when the previous session closed. Start a new run to retry.', finishedAt: run.runtime.startsWith('native-') ? null : Date.now() });
}
export async function saveRun(run: ResearchRun): Promise<void> { assertResearchOwner(run.projectId); const db = await openStudioDb(); const key = `research:run:${run.projectId}:${run.id}`; const previous = await get<{ value: ResearchRun }>(db, "kv", key); if (previous?.value.status === "completed") throw new Error("Completed runs are immutable."); await put(db, "kv", { key, projectId: run.projectId, value: runSchema.parse(run) }); notifyResearch(run.projectId); }
export async function listRuns(projectId: string): Promise<ResearchRun[]> { return (await getAll<{ key: string; value: ResearchRun }>(await openStudioDb(), "kv")).filter(row => row.key.startsWith(`research:run:${projectId}:`)).map(row => runSchema.parse(row.value)); }
/** The verdicts on a run that was done again, oldest first. They are kept beside the run, which is itself never changed once completed. */
export async function listVerifications(projectId: string, runId: string): Promise<VerificationRecord[]> { return (await get<{ value: VerificationRecord[] }>(await openStudioDb(), "kv", `research:verifications:${projectId}:${runId}`))?.value ?? []; }
export async function saveVerification(projectId: string, runId: string, record: VerificationRecord): Promise<void> {
  assertResearchOwner(projectId);
  const kept = (await listVerifications(projectId, runId)).filter(item => item.repeatedRunId !== record.repeatedRunId || record.repeatedRunId === null);
  await put(await openStudioDb(), "kv", { key: `research:verifications:${projectId}:${runId}`, projectId, value: [...kept, record].slice(-20) });
  notifyResearch(projectId);
}
/**
 * Deletes one research session and what only it owns: its extractions, tasks, specification
 * revisions, generations and runs (with their figure publications and usage ledger), and the papers
 * no other session in the project still reads — along with their stored PDF bytes and page text.
 * Files a generation already wrote into the project, and the models and code built from them, are
 * the project's now and stay.
 */
export async function deleteResearchSession(sessionId: string): Promise<void> {
  const db = await openStudioDb();
  const session = await getSession(sessionId);
  const { projectId } = session;
  assertResearchOwner(projectId);

  const [sessions, documents, specs, tasks, generations, extractions, runs] = await Promise.all([
    listSessions(projectId),
    listDocuments(projectId),
    getAllByIndex<ResearchSpec>(db, "researchSpecRevisions", "by_project", projectId),
    getAllByIndex<{ id: string; sessionId: string }>(db, "researchTasks", "by_project", projectId),
    getAllByIndex<GenerationManifest>(db, "researchGenerations", "by_project", projectId),
    getAllByIndex<ExtractionRecord>(db, "researchExtractions", "by_session", sessionId),
    listRuns(projectId),
  ]);

  const ownSpecs = specs.filter(spec => spec.sessionId === sessionId);
  const ownTasks = tasks.filter(task => task.sessionId === sessionId);
  const ownGenerations = generations.filter(generation => generation.sessionId === sessionId);
  const ownRuns = runs.filter(run => run.sessionId === sessionId);

  // A paper another session still has assigned (or cites in one of its specifications) is kept.
  const others = sessions.filter(other => other.id !== sessionId);
  const stillUsed = new Set<string>([
    ...others.flatMap(other => other.assignments.map(a => a.documentId)),
    ...specs.filter(spec => spec.sessionId !== sessionId).flatMap(spec => spec.sources.map(source => source.documentId)),
  ]);
  const orphaned = documents.filter(doc => session.assignments.some(a => a.documentId === doc.id) && !stillUsed.has(doc.id));

  const kvKeys = [
    `research:usage:${sessionId}`,
    `research:paper:${projectId}:${sessionId}`,
    ...ownRuns.flatMap(run => [`research:run:${projectId}:${run.id}`, `research:figures:${projectId}:${run.id}`, `research:verifications:${projectId}:${run.id}`, `research:annotations:${projectId}:${run.id}`]),
    ...orphaned.map(doc => `research:pages:${doc.id}`),
  ];
  const rows: [string, string[]][] = [
    ["researchSessions", [sessionId]],
    ["researchExtractions", extractions.map(row => row.id)],
    ["researchSpecRevisions", ownSpecs.map(row => row.id)],
    ["researchTasks", ownTasks.map(row => row.id)],
    ["researchGenerations", ownGenerations.map(row => row.id)],
    ["researchDocuments", orphaned.map(row => row.id)],
  ];
  await runTransaction(db, [...rows.map(([store]) => store), "kv"], tx => {
    for (const [store, ids] of rows) ids.forEach(id => tx.objectStore(store).delete(id));
    kvKeys.forEach(key => tx.objectStore("kv").delete(key));
  });

  // The papers' bytes and page text are content-addressed in browser storage; let go of this
  // session's hold on them and sweep what nothing references any more.
  if (orphaned.length) {
    const { releaseBlob, gcProject } = await import("@/lib/dataHub/storage/opfs");
    for (const doc of orphaned) {
      if (doc.blobHash) await releaseBlob(projectId, doc.blobHash).catch(() => {});
      if (doc.parsedHash) await releaseBlob(projectId, doc.parsedHash as ContentHash).catch(() => {});
    }
    await gcProject(projectId).catch(() => {});
  }

  // Lineage records for what was removed, so the project doesn't list research that isn't there.
  const { removeAsset } = await import("@/lib/project-store");
  for (const id of [sessionId, ...ownSpecs.map(row => row.id), ...ownGenerations.map(row => row.id), ...orphaned.map(row => row.id)]) removeAsset(id, projectId);
  notifyResearch(projectId);
}

export async function deleteResearchProject(projectId: string): Promise<void> {
  const db = await openStudioDb(); const stores = ["researchSessions", "researchDocuments", "researchExtractions", "researchSpecRevisions", "researchTasks", "researchGenerations"];
  const keys = await Promise.all(stores.map(store => getAllByIndex<{ id: string }>(db, store, "by_project", projectId)));
  const kv = (await getAll<{ key: string; projectId?: string }>(db, "kv")).filter(row => row.projectId === projectId);
  await runTransaction(db, [...stores, "kv"], tx => { stores.forEach((store, index) => keys[index].forEach(row => tx.objectStore(store).delete(row.id))); kv.forEach(row => tx.objectStore("kv").delete(row.key)); });
  const { deleteProjectBlobs } = await import("@/lib/dataHub/storage/opfs"); await deleteProjectBlobs(projectId);
}
