// The web counts what its hosted AI gateway spends so a shared budget can be enforced. On the desktop the
// person's provider bills them directly and the Studio's own request/token caps (Research settings) still apply
// in the page, so there is no shared budget to reserve from.
import type { AIUsage } from '@/lib/ai/types';
import type { AiFeature, EffectiveAiPolicy } from '@/lib/ai/policy';

export async function reserveAiUsage(_userId: string, _surface: AiFeature, _tokens: number, _policy: EffectiveAiPolicy, _runId?: string): Promise<string> {
    return 'local';
}

export async function settleAiUsage(_reservationId: string, _usage: AIUsage): Promise<void> {}
