import { z } from "zod";
import { policyOffReason, approvedOrigin, type EffectiveAiPolicy } from "../policy";
import type { StudioCapability } from "./types";
import { aiTimer, trackAiTool } from "@/lib/analytics/aiUsage";

const capabilities = new Map<string, StudioCapability>();
export const capabilityResultSchema = z.object({ outputs: z.record(z.string(), z.unknown()), summary: z.string().max(30000), artifacts: z.array(z.object({ label: z.string(), module: z.string(), assetId: z.string().optional(), path: z.string().optional(), versionId: z.string().optional(), kind: z.string().optional() }).strict()).max(1000).optional(), writtenRevisions: z.record(z.string(), z.string()).optional() }).strict();
let loading: Promise<void> | null = null;
export function registerStudioCapability(capability: StudioCapability) {
  if (capabilities.has(capability.id)) throw new Error(`Duplicate Studio capability: ${capability.id}`);
  const outputSchema = capability.outputSchema ?? capabilityResultSchema;
  // Every run of a capability by the Studio Agent is counted for the admin panel (lib/analytics/aiUsage.ts): its id, time and outcome only.
  capabilities.set(capability.id, { ...capability, outputSchema, execute: async (input, context) => {
    const startedAt = aiTimer();
    try {
      const result = outputSchema.parse(await capability.execute(input, context));
      trackAiTool({ surface: "agent", tool: capability.id, startedAt, ok: true });
      return result;
    } catch (error) {
      if (!context.signal?.aborted) trackAiTool({ surface: "agent", tool: capability.id, startedAt, ok: false });
      throw error;
    }
  } });
}
export async function loadStudioCapabilities() {
  if (!loading) loading = Promise.all([import("./core-capabilities"), import("./operation-capabilities")]).then(([core, operations]) => { core.registerCoreCapabilities(); operations.registerOperationCapabilities(); }).catch(error => { loading = null; throw error; });
  await loading;
}
export function getStudioCapability(id: string) { return capabilities.get(id); }
export function listStudioCapabilities() { return [...capabilities.values()]; }
export function capabilityOffReason(capability: StudioCapability, policy: EffectiveAiPolicy, projectId?: string): string | null {
  const reason = policyOffReason(policy, "globalAgent", projectId) ?? (capability.feature ? policyOffReason(policy, capability.feature, projectId) : null);
  if (reason) return reason;
  if (policy.controls.disabledDomains.includes(capability.domain)) return "This module is disabled for Studio Agent in global AI settings.";
  if (policy.mode !== "normal" && capability.network === "external") return "External services are disabled by industry policy.";
  if (policy.mode !== "normal" && capability.effects === "code") return "Arbitrary code requires an internally isolated runtime; browser code execution is disabled in industry mode.";
  return capability.available?.(policy) ?? null;
}
export function assertCapabilityDestination(capability: StudioCapability, input: Record<string, unknown>, policy: EffectiveAiPolicy) {
  const destinations = capability.destinations?.(input) ?? [];
  if (policy.mode !== "normal") for (const destination of destinations) if (!approvedOrigin(destination, policy.networkOrigins)) throw new Error("An execution destination is not approved by your organization.");
  return destinations;
}
export function describeCapabilities(policy: EffectiveAiPolicy, domain?: string) {
  return listStudioCapabilities().filter(capability => !domain || capability.domain === domain).map(capability => ({
    id: capability.id, domain: capability.domain, title: capability.title, description: capability.description,
    effects: capability.effects, network: capability.network, unavailableReason: capabilityOffReason(capability, policy),
    ...(domain ? { inputSchema: z.toJSONSchema(capability.inputSchema, { unrepresentable: "any" }) } : {}),
  }));
}
