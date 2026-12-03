import { z } from "zod";

export const AI_FEATURES = ["all", "model", "globalAgent", "copilot", "research", "inline", "assist"] as const;
export type AiFeature = typeof AI_FEATURES[number];
export const aiFeatureSchema = z.enum(AI_FEATURES);
export const restrictionsSchema = z.object({ off: z.array(aiFeatureSchema).default([]), projects: z.record(z.string(), z.array(aiFeatureSchema)).default({}) }).strict();
export type AiRestrictions = z.infer<typeof restrictionsSchema>;
export const agentControlsSchema = z.object({
  maxRequests: z.number().int().min(1).max(500).default(50), maxTokens: z.number().int().min(1000).max(2000000).default(250000),
  repairAttempts: z.number().int().min(0).max(2).default(2), sampleRows: z.number().int().min(0).max(20).default(20),
  sampleBytes: z.number().int().min(0).max(32768).default(32768), shareSamples: z.boolean().default(false),
  excludedColumns: z.array(z.string().max(200)).max(200).default([]), historyDays: z.number().int().min(0).max(365).default(30), memory: z.boolean().default(false),
  dailyRequests: z.number().int().min(1).max(10000).default(200), dailyTokens: z.number().int().min(1000).max(20000000).default(2000000),
  disabledDomains: z.array(z.string().max(80)).max(30).default([]),
}).strict();
export type AgentControls = z.infer<typeof agentControlsSchema>;
export const DEFAULT_AGENT_CONTROLS = agentControlsSchema.parse({});
const internalOriginSchema = z.string().max(500).url().refine(value => { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash; }, "Use an HTTPS origin without credentials, paths, query parameters or fragments.").transform(value => new URL(value).origin);
export const policyLayerSchema = z.object({
  mode: z.enum(["normal", "industry-self-hosted", "industry-gateway"]).default("normal"), off: z.array(aiFeatureSchema).default([]),
  providerOrigins: z.array(internalOriginSchema).max(100).default([]), networkOrigins: z.array(internalOriginSchema).max(100).default([]),
  models: z.array(z.string().max(200)).max(1000).default([]), gatewayOrigin: internalOriginSchema.nullable().default(null),
  dailyRequests: z.number().int().positive().max(10000).default(200), dailyTokens: z.number().int().positive().max(20000000).default(2000000), revision: z.number().int().nonnegative().default(0),
}).strict();
export type AiPolicyLayer = z.infer<typeof policyLayerSchema>;
export interface EffectiveAiPolicy extends AiPolicyLayer {
  version: 1; organizationId: string | null; role: "owner" | "admin" | "member" | null;
  restrictions: AiRestrictions; controls: AgentControls; lockedOff: AiFeature[]; policyVersion: string;
}
/** The shape `effectivePolicy` produces, for checking a copy that was kept in the browser before it is trusted again. */
export const effectiveAiPolicySchema = policyLayerSchema.extend({
  version: z.literal(1), organizationId: z.string().max(200).nullable(), role: z.enum(["owner", "admin", "member"]).nullable(),
  restrictions: restrictionsSchema, controls: agentControlsSchema, lockedOff: z.array(aiFeatureSchema), policyVersion: z.string(),
});
export function effectivePolicy(installation: AiPolicyLayer, organization: AiPolicyLayer | null, restrictions: AiRestrictions, controls: AgentControls, identity: Pick<EffectiveAiPolicy, "organizationId" | "role"> = { organizationId: null, role: null }): EffectiveAiPolicy {
  const layers = [installation, ...(organization ? [organization] : [])], industry = layers.filter(layer => layer.mode !== "normal");
  const mode = installation.mode !== "normal" ? installation.mode : organization?.mode ?? "normal";
  const approved = (key: "providerOrigins" | "networkOrigins" | "models") => industry.length ? industry.slice(1).reduce((values, layer) => values.filter(value => layer[key].includes(value)), industry[0][key]) : [];
  const lockedOff = [...new Set(layers.flatMap(layer => layer.off))];
  return { ...installation, revision: organization?.revision ?? installation.revision, version: 1, ...identity, mode, restrictions, controls, lockedOff,
    off: [...new Set([...lockedOff, ...restrictions.off])], providerOrigins: approved("providerOrigins"), networkOrigins: approved("networkOrigins"), models: approved("models"),
    gatewayOrigin: installation.mode !== "normal" ? installation.gatewayOrigin : organization?.gatewayOrigin ?? null,
    dailyRequests: Math.min(controls.dailyRequests, ...layers.map(layer => layer.dailyRequests)), dailyTokens: Math.min(controls.dailyTokens, ...layers.map(layer => layer.dailyTokens)),
    policyVersion: JSON.stringify({ layers, restrictions, controls }),
  };
}
export function featureForAiPath(path: string): AiFeature | null {
  if (path.startsWith("/api/studio/research/")) return "research";
  if (path.startsWith("/api/studio/copilot")) return "copilot";
  if (path.startsWith("/api/studio/ai/agent/")) return "globalAgent";
  if (path === "/api/studio/ai/completion") return "inline";
  if (["/api/studio/ai/test", "/api/studio/ai/models"].includes(path)) return "model";
  return null;
}
export function featureDependencies(feature: AiFeature): AiFeature[] {
  if (feature === "all") return ["all"];
  if (feature === "assist") return ["all", "assist"];
  return [...new Set<AiFeature>(["all", "model", ...(feature === "inline" ? ["copilot" as const] : []), feature])];
}
export function policyOffReason(policy: EffectiveAiPolicy, feature: AiFeature, projectId?: string | null): string | null {
  const required = featureDependencies(feature);
  if (required.some(key => policy.lockedOff.includes(key))) return "Disabled by your installation or organization administrator.";
  if (required.some(key => policy.restrictions.off.includes(key))) return "Disabled in global AI settings.";
  if (projectId && required.some(key => (policy.restrictions.projects[projectId] ?? []).includes(key))) return "Disabled for this project in AI settings.";
  return null;
}
export function approvedOrigin(url: string, allowed: string[]): boolean {
  try { const parsed = new URL(url); return parsed.protocol === "https:" && !parsed.username && !parsed.password && allowed.some(value => new URL(value).origin === parsed.origin); } catch { return false; }
}
export function assertProviderAllowed(policy: EffectiveAiPolicy, endpoint: string, model?: string): void {
  if (policy.mode === "normal") return;
  if (!approvedOrigin(endpoint, policy.providerOrigins)) throw new Error("Industry policy permits only administrator-approved internal AI providers.");
  if (model && !policy.models.includes(model)) throw new Error("This model is not approved by your organization.");
}
