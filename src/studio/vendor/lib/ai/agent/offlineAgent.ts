// The Studio Agent while Offline AI is on (module plan M12): the model on this computer plans, called from the page itself, and the approval of a plan is kept in this
// browser, because DLWAY's AI routes are refused then. Only an installation without an industry policy: those record every approval on their server.

import { isOfflineAi, type OfflineStorage } from "@/lib/ai/offline";
import { chatStructured, LocalModelError } from "@/lib/ai/local/client";
import { offlineCopilotTarget, type LocalTarget } from "@/lib/copilot/offlineLocal";
import { z } from "zod";
import type { EffectiveAiPolicy } from "../policy";
import { AGENT_SYSTEM_PROMPT } from "./systemPrompt";
import { agentTurnSchema, type AgentTurn } from "./types";

/** What a local model is given at most: its context window is far smaller than a hosted model's. About 12 thousand tokens. */
export const OFFLINE_CONTEXT_BYTES = 48 * 1024;
export const OFFLINE_MAX_TOKENS = 4096;
const OFFLINE_TIMEOUT_MS = 280_000;

export const INDUSTRY_OFFLINE = "An industry installation records every approved workflow on its server, so the Studio Agent cannot run with Offline AI on. Turn Offline AI off to use it.";

/** The model the agent uses while Offline AI is on; null while the switch is off. Throws when it cannot run offline. */
export function offlineAgentTarget(policy: EffectiveAiPolicy | null, storage?: OfflineStorage | null): LocalTarget | null {
  if (!isOfflineAi(storage)) return null;
  if (policy && policy.mode !== "normal") throw new Error(INDUSTRY_OFFLINE);
  return offlineCopilotTarget(storage);
}

/** One planning turn from the model on this computer, checked against the plan's shape; a wrong shape is sent back once to be corrected. */
export async function offlineAgentTurn(target: LocalTarget, context: string, signal?: AbortSignal): Promise<AgentTurn> {
  const schema = z.toJSONSchema(agentTurnSchema) as Record<string, unknown>;
  const call = { origin: target.origin, signal, timeoutMs: OFFLINE_TIMEOUT_MS };
  // The grammar stops the model writing anything else but never shows it the schema, so it is said in words too.
  const request = { model: target.model, system: AGENT_SYSTEM_PROMPT, user: `${context}\n\nAnswer in JSON matching this schema: ${JSON.stringify(schema)}`, schema, schemaName: "agent_turn", maxTokens: OFFLINE_MAX_TOKENS };
  const first = await chatStructured(call, request);
  const parsed = agentTurnSchema.safeParse(first.json);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.join(".") || "answer"}: ${issue.message}`).join("; ");
  const second = await chatStructured(call, { ...request, repair: { previous: first.raw, problems } });
  const again = agentTurnSchema.safeParse(second.json);
  if (!again.success) throw new LocalModelError("bad-response", "The model on this computer did not answer in the Studio Agent's plan format. Try a stronger model, or ask for less at once.");
  return again.data;
}

// ---- approvals kept in this browser -------------------------------------------------------------------------------------------------------

export const LOCAL_GRANT_PREFIX = "local:";
const GRANT_MS = 86_400_000;

export function localGrant(now = Date.now()): { id: string; expiresAt: number } {
  return { id: `${LOCAL_GRANT_PREFIX}${crypto.randomUUID()}`, expiresAt: now + GRANT_MS };
}

/**
 * Whether an approval was made in this browser with Offline AI on. Such an approval holds only while that is still the case: switched off, the server records approvals
 * again and the plan is reviewed again.
 */
export function checkLocalGrant(approvalId: string, policy: EffectiveAiPolicy | null, storage?: OfflineStorage | null): boolean {
  if (!approvalId.startsWith(LOCAL_GRANT_PREFIX)) return false;
  if (!isOfflineAi(storage)) throw new Error("This workflow was approved with Offline AI on. Review and approve it again.");
  if (policy && policy.mode !== "normal") throw new Error(INDUSTRY_OFFLINE);
  return true;
}
