import { scheduleDeferredInit } from '../../memory_budget';
import { HEAVY_STACK_DEFER_MS } from '../../memory_budget';

let scheduled = false;

/** ANE, AIM index, enterprise policy, Ollama probes — never on critical path. */
export function scheduleDeferredHeavyStacks(): void {
    if (scheduled) return;
    scheduled = true;

    scheduleDeferredInit(async () => {
        const [{ bootstrapOfflineAgentStack }, { bootstrapEnterpriseGovernance }] = await Promise.all([
            import('./bootstrapOfflineAgentStack'),
            import('../enterprise/bootstrapEnterpriseGovernance'),
        ]);
        await bootstrapOfflineAgentStack({ heavy: true });
        await bootstrapEnterpriseGovernance();
    }, HEAVY_STACK_DEFER_MS);
}
