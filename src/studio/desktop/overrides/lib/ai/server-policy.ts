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

/** The IDE's Settings → AI access (src/domain/ai/aiAccess.ts), read from the storage the frame shares with it, so a
 *  turned-off kind of AI is refused here too. A business installation's policy keeps cloud AI off. */
function ideAiAccess(): { local: boolean; cloud: boolean } {
    try {
        const raw = localStorage.getItem('dlway.ai.access');
        let local = true;
        let cloud = true;
        if (raw) {
            const v = JSON.parse(raw) as { local?: unknown; cloud?: unknown };
            if (typeof v.local === 'boolean' && typeof v.cloud === 'boolean') ({ local, cloud } = v as { local: boolean; cloud: boolean });
        } else if (localStorage.getItem('dlway.ai.skipped') === '1') {
            local = false;
            cloud = false;
        }
        return { local, cloud: cloud && localStorage.getItem('dlway.ai.cloudBlockedByPolicy') !== '1' };
    } catch {
        return { local: true, cloud: true };
    }
}

/** A loopback or private-network address: the person's own computer or network. */
function isPrivateEndpoint(endpoint: string): boolean {
    try {
        const host = new URL(endpoint).hostname.toLowerCase().replace(/^\[|\]$/g, '');
        if (host === 'localhost' || host.endsWith('.local') || host === '::1') return true;
        const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
        if (!m) return false;
        const [a, b] = [Number(m[1]), Number(m[2])];
        return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    } catch {
        return false;
    }
}

export function assertServerProvider(policy: EffectiveAiPolicy, connection: { provider: string; baseUrl?: string; model?: string }) {
    const provider = connection.provider as ProviderId;
    if (!PROVIDERS[provider]) throw new AIError('SCHEMA_INVALID', 'Unknown AI provider.');
    const endpoint = providerEndpoint(provider, connection.baseUrl);
    const access = ideAiAccess();
    if (isPrivateEndpoint(endpoint) ? !access.local : !access.cloud) {
        throw new AIError('AI_DISABLED', isPrivateEndpoint(endpoint) ? 'AI on this computer is turned off in Settings → AI access.' : 'Cloud AI is turned off in Settings → AI access.', false, 403);
    }
    try {
        assertProviderAllowed(policy, endpoint, connection.model);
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
