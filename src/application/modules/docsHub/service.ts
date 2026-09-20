// Pure Docs Hub helpers: area→module-id mapping (for "Open X" / install CTAs
// and deduction links) and score-band color.

export const AREA_LABELS: Record<string, string> = {
    api: 'API Docs',
    code: 'Code Docs',
    runbooks: 'Runbooks',
    onboarding: 'Onboarding',
    wiki: 'Knowledge Base',
    basics: 'Basics',
};

/** Maps a docs-hub area to the catalog module id that owns it (undefined = no owning module, e.g. "basics"). */
export const AREA_MODULE_ID: Record<string, string | undefined> = {
    api: 'api-docs-swagger',
    code: 'code-docs-generator',
    runbooks: 'runbook-generator',
    onboarding: 'onboarding-docs',
    wiki: 'knowledge-base',
    basics: undefined,
};

export function scoreColor(score: number): string {
    if (score >= 80) return 'var(--color-accent-green)';
    if (score >= 50) return 'var(--color-accent-yellow)';
    return 'var(--color-accent-red)';
}
