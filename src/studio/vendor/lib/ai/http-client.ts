import { useAccountStore } from "@/lib/account-store";
import { AIError } from "./errors";
import { featureForAiPath } from "./policy";
import { aiOffReason } from "./switches";
import { getActiveProjectId } from "@/lib/project-store";
import { getActiveAgentRunId } from "./agent/tasks";

/** Shared authenticated transport; industry routing is enforced by the installed network guard. */
export async function authenticatedPost(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const feature = featureForAiPath(path), projectId = getActiveProjectId();
  const reason = feature ? aiOffReason(feature, projectId) : null;
  if (reason) throw new AIError("AI_DISABLED", reason, false, 403);
  const token = await useAccountStore.getState().getValidToken();
  if (!token) throw new AIError("AUTH_REQUIRED", "Sign in to use AI. Your local work is saved.", false, 401);
  const runId = projectId ? getActiveAgentRunId(projectId) : null;
  return fetch(path, { method: "POST", headers: { "Content-Type": "application/json", ...(path === "/api/studio/ai/agent/turn" ? { Accept: "text/event-stream" } : {}), Authorization: `Bearer ${token}`, ...(projectId ? { "X-Studio-Project": projectId } : {}), ...(runId ? { "X-Studio-Agent-Run": runId } : {}) }, body: JSON.stringify(body), signal });
}
