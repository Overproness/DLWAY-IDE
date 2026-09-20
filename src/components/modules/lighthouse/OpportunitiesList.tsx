// Opportunities list — estimated savings, sorted by the backend already;
// image/JS-related audits soft-link to the sibling modules that can act on
// them (install-gated, same pattern as the Docs Hub composition).

import React, { useCallback } from 'react';
import { useStore } from '../../../store';
import type { LhOpportunity } from '../../../domain/modules/lighthouse';
import { installModule, launchInstalledModule } from '../../../application/modules/moduleLauncher';

export interface OpportunitiesListProps {
    opportunities: LhOpportunity[];
}

const IMAGE_AUDIT_IDS = ['modern-image-formats', 'uses-optimized-images', 'uses-responsive-images', 'efficient-animated-content', 'unsized-images'];
const BUNDLE_AUDIT_IDS = ['unused-javascript', 'unminified-javascript', 'unused-css-rules', 'legacy-javascript', 'duplicated-javascript'];

function relatedModuleId(opportunityId: string): string | null {
    if (IMAGE_AUDIT_IDS.includes(opportunityId)) return 'image-optimizer';
    if (BUNDLE_AUDIT_IDS.includes(opportunityId)) return 'bundle-analyzer';
    return null;
}

function formatSavings(ms?: number | null, bytes?: number | null): string {
    const parts: string[] = [];
    if (ms) parts.push(`−${(ms / 1000).toFixed(1)}s`);
    if (bytes) parts.push(`−${(bytes / 1024).toFixed(0)}KB`);
    return parts.join(' · ') || '—';
}

const OpportunitiesList: React.FC<OpportunitiesListProps> = ({ opportunities }) => {
    const catalog = useStore((s) => s.moduleCatalog);

    const isInstalled = useCallback(
        (moduleId: string) => catalog?.modules.find((m) => m.id === moduleId)?.installed ?? false,
        [catalog],
    );

    const openOrInstall = useCallback(async (moduleId: string) => {
        if (isInstalled(moduleId)) {
            await launchInstalledModule(moduleId);
        } else {
            await installModule(moduleId);
        }
    }, [isInstalled]);

    if (opportunities.length === 0) {
        return <div style={{ fontSize: 11, opacity: 0.6 }}>No opportunities found — nicely optimized.</div>;
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {opportunities.map((o) => {
                const moduleId = relatedModuleId(o.id);
                return (
                    <div key={o.id} className="settings-card" style={{ padding: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 600 }}>{o.title}</div>
                            <div style={{ fontSize: 10, opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.description}</div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                            <span style={{ fontSize: 11, color: 'var(--color-accent-yellow)' }}>{formatSavings(o.savings_ms, o.savings_bytes)}</span>
                            {moduleId && (
                                <button type="button" className="settings-button" onClick={() => openOrInstall(moduleId)}>
                                    {isInstalled(moduleId) ? `Open ${moduleId}` : `Install ${moduleId}`}
                                </button>
                            )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
};

export default OpportunitiesList;
