// The web decides what AI may do from an installation policy, an organisation's policy and the person's own
// settings, all kept on its server. DLWAY Desktop has no organisation and no hosted gateway: the policy is
// the same function over the person's own restrictions and agent controls, kept on this computer.
import { AIError } from '@/lib/ai/errors';
import {
    agentControlsSchema,
    assertProviderAllowed,
    effectivePolicy,
    featureForAiPath,
    policyLayerSchema,
    policyOffReason,
    restrictionsSchema,
    type AiFeature,
    type EffectiveAiPolicy,
} from '@/lib/ai/policy';
import { PROVIDERS, providerEndpoint, type ProviderId } from '@/lib/ai/providers/registry';
import type { AIConnection } from '@/lib/ai/types';

const STORAGE_KEY = 'dlway.desktop.ai-policy';

export function installationPolicy() {
    return policyLayerSchema.parse({});
}

export function readLocalAiSettings(): { restrictions: unknown; controls: unknown } {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as { restrictions: unknown; controls: unknown };
    } catch {
        return { restrictions: {}, controls: {} };
    }
}

export function writeLocalAiSettings(settings: { restrictions: unknown; controls: unknown }): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

export async function getServerAiPolicy(_userId?: string): Promise<EffectiveAiPolicy> {
    const stored = readLocalAiSettings();
    return effectivePolicy(installationPolicy(), null, restrictionsSchema.parse(stored.restrictions ?? {}), agentControlsSchema.parse(stored.controls ?? {}), { organizationId: null, role: null });
}

export function requestFeature(path: string): AiFeature | null {
    return featureForAiPath(path);
}

export function assertServerFeature(policy: EffectiveAiPolicy, feature: AiFeature, projectId?: string | null) {
    const reason = policyOffReason(policy, feature, projectId);
    if (reason) throw new AIError('AI_DISABLED', reason, false, 403);
}

export function assertServerProvider(policy: EffectiveAiPolicy, connection: { provider: string; baseUrl?: string; model?: string }) {
    const provider = connection.provider as ProviderId;
    if (!PROVIDERS[provider]) throw new AIError('SCHEMA_INVALID', 'Unknown AI provider.');
    try {
        assertProviderAllowed(policy, providerEndpoint(provider, connection.baseUrl), connection.model);
    } catch (error) {
        throw new AIError('DESTINATION_BLOCKED', error instanceof Error ? error.message : 'AI destination blocked.', false, 403);
    }
}

/** With no company gateway the connection the person set up is the one used. */
export function resolveInternalConnection(policy: EffectiveAiPolicy, requested: AIConnection): AIConnection {
    assertServerProvider(policy, requested);
    return requested;
}

export async function guardAiApiRequest(_request: Request, _userId: string): Promise<Response | null> {
    return null;
}
