const active = new Map<string, { runId: string; controller: AbortController; intent?: "paused" | "cancelled" }>();
export function claimAgentTask(projectId: string, runId: string): AbortController {
  if (active.has(projectId)) throw new Error("This project already has an active Studio Agent task.");
  const controller = new AbortController(); active.set(projectId, { runId, controller }); return controller;
}
export function releaseAgentTask(projectId: string, runId: string) { if (active.get(projectId)?.runId === runId) active.delete(projectId); }
export function hasAgentTask(projectId: string) { return active.has(projectId); }
export function getActiveAgentRunId(projectId: string) { return active.get(projectId)?.runId; }
export function agentTaskIntent(projectId: string) { return active.get(projectId)?.intent; }
export function stopAgentTask(projectId: string, intent: "paused" | "cancelled" = "paused") { const task = active.get(projectId); if (task) { task.intent = intent; task.controller.abort(new DOMException(intent === "paused" ? "Workflow paused." : "Workflow stopped.", "AbortError")); } }
