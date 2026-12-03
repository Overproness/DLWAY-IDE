import { openStudioDb } from "@/lib/idb/schema";
import { get, getAllByIndex, put, runTransaction, txDone } from "@/lib/idb/db";
import type { AgentEvent, AgentRun, AgentSession } from "./types";

const listeners = new Set<() => void>();
export function subscribeAgentRuns(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
function notify() { for (const listener of listeners) listener(); }
export async function saveAgentRun(run: AgentRun) {
  run.updatedAt = Date.now();
  const db = await openStudioDb();
  if (run.fencingToken === undefined) await put(db, "agentRuns", structuredClone(run));
  else {
    const tx = db.transaction(["agentRuns", "kv"], "readwrite"), done = txDone(tx);
    const request = tx.objectStore("kv").get(`pipelineFencing:${run.projectId}`);
    request.onsuccess = () => { if (request.result?.value !== run.fencingToken) tx.abort(); else tx.objectStore("agentRuns").put(structuredClone(run)); };
    try { await done; } catch { throw new Error("Execution ownership changed; the previous tab cannot overwrite this run."); }
  }
  notify();
}
export async function getAgentRun(id: string) { return get<AgentRun>(await openStudioDb(), "agentRuns", id); }
export async function listAgentRuns(projectId: string): Promise<AgentRun[]> { return (await getAllByIndex<AgentRun>(await openStudioDb(), "agentRuns", "by_project", projectId)).sort((a, b) => b.updatedAt - a.updatedAt); }
export async function createAgentRun(projectId: string, text: string, attachments: string[]): Promise<AgentRun> {
  const now = Date.now(), id = crypto.randomUUID();
  const session: AgentSession = { id, projectId, title: text.slice(0, 120), createdAt: now, updatedAt: now };
  const run: AgentRun = { id, projectId, sessionId: id, version: 1, status: "planning", messages: [{ role: "user", text, at: now }], attachments, plan: null, inputRevisions: {}, steps: {}, artifacts: [], usage: { requests: 0, tokens: 0, costUsd: null }, createdAt: now, updatedAt: now };
  await runTransaction(await openStudioDb(), ["agentSessions", "agentRuns"], tx => { tx.objectStore("agentSessions").put(session); tx.objectStore("agentRuns").put(run); }); notify(); return run;
}
export async function appendAgentEvent(runId: string, projectId: string, type: string, message: string, stepId?: string): Promise<void> {
  const db = await openStudioDb();
  const tx = db.transaction(["agentEvents", "kv"], "readwrite");
  const done = txDone(tx), store = tx.objectStore("kv"), key = `agentSequence:${runId}`;
  const request = store.get(key);
  request.onsuccess = () => {
    const sequence = Number(request.result?.value ?? 0) + 1;
    store.put({ key, projectId, value: sequence });
    tx.objectStore("agentEvents").put({ runId, projectId, sequence, at: Date.now(), type, message: message.slice(0, 3000), stepId } satisfies AgentEvent);
  };
  await done; notify();
}
export async function listAgentEvents(runId: string) { return getAllByIndex<AgentEvent>(await openStudioDb(), "agentEvents", "by_run", runId); }
export async function forgetAgentHistory(projectId: string, before = Infinity) {
  const db = await openStudioDb(), runs = (await listAgentRuns(projectId)).filter(run => run.updatedAt < before && !["running", "planning"].includes(run.status) && !Object.values(run.steps).some(step => ["running", "needs_reconciliation"].includes(step.status)));
  for (const run of runs) {
    const events = await listAgentEvents(run.id);
    await runTransaction(db, ["agentRuns", "agentPlans", "agentSteps", "agentApprovals", "agentEvents", "agentSessions", "kv", "jobs"], tx => {
      tx.objectStore("agentRuns").delete(run.id); tx.objectStore("agentPlans").delete(run.id); tx.objectStore("agentApprovals").delete(run.id); tx.objectStore("agentSessions").delete(run.sessionId);
      tx.objectStore("kv").delete(`agentSequence:${run.id}`);
      for (const step of Object.values(run.steps)) { tx.objectStore("agentSteps").delete([run.id, step.id]); if (step.jobId?.startsWith("studio-agent:")) tx.objectStore("jobs").delete(step.jobId); }
      for (const event of events) tx.objectStore("agentEvents").delete([run.id, event.sequence]);
    });
  } notify();
}
