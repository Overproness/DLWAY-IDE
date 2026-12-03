import { getActiveProjectId, getProjectLockState } from "@/lib/project-store";
import { get } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { useAccountStore } from "@/lib/account-store";
import { getAiPolicySnapshot } from "../policy-state";
import { getAgentRun } from "./store";
import { loadStudioCapabilities, getStudioCapability, capabilityOffReason, assertCapabilityDestination } from "./catalog";
import { checkLocalGrant } from "./offlineAgent";

/** Job admission repeats policy/ownership/grant checks; queued jobs cannot bypass a disabled panel. */
export async function assertAgentJobAllowed(runId: string, projectId: string, operationId: string, config: unknown) {
  const run = await getAgentRun(runId), policy = getAiPolicySnapshot();
  if (!run || run.projectId !== projectId || run.status !== "running" || !run.approval || run.approval.revoked || run.approval.expiresAt <= Date.now()) throw new Error("The agent execution grant is no longer active.");
  if (getActiveProjectId() !== projectId || getProjectLockState() !== "leader") throw new Error("Agent project ownership changed.");
  const fence = await get<{ value: number }>(await openStudioDb(), "kv", `pipelineFencing:${projectId}`);
  if (fence?.value !== run.fencingToken || !policy || run.approval.policyVersion !== policy.policyVersion) throw new Error("Agent ownership or policy changed. Review the workflow again.");
  await loadStudioCapabilities(); const capability = getStudioCapability(`operation.${operationId}`);
  if (!capability) throw new Error("No approved execution capability.");
  const reason = capabilityOffReason(capability, policy, projectId); if (reason) throw new Error(reason);
  const destinations = assertCapabilityDestination(capability, { config }, policy);
  if (destinations.some(destination => !run.approval!.destinations.includes(destination))) throw new Error("This job needs an additional destination grant.");
  // Approved with Offline AI on: the grant is the one kept in this browser, checked above.
  if (checkLocalGrant(run.approval.id, policy)) return;
  const token = await useAccountStore.getState().getValidToken();
  const response = await fetch(`/api/studio/ai/agent/approvals?id=${encodeURIComponent(run.approval.id)}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!response.ok || (await response.json()).planHash !== run.planHash) throw new Error("The server revoked this execution grant.");
}
