// Index recommendations: severity-sorted list with copy-only DDL — this
// module never executes DDL itself.

import React, { useState } from 'react';
import type { IndexRec } from '../../../domain/modules/dbOptimizer';
import { sortRecommendations } from '../../../application/modules/dbOptimizer/service';

export interface RecommendationsViewProps {
    recommendations: IndexRec[];
}

const SEVERITY_COLOR: Record<IndexRec['severity'], string> = {
    high: 'var(--color-accent-red)',
    medium: 'var(--color-accent-yellow)',
    low: 'var(--color-text-muted)',
};

const RecommendationsView: React.FC<RecommendationsViewProps> = ({ recommendations }) => {
    const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
    const sorted = sortRecommendations(recommendations);

    const copy = (i: number, ddl: string) => {
        navigator.clipboard?.writeText(ddl).then(() => {
            setCopiedIdx(i);
            setTimeout(() => setCopiedIdx((c) => (c === i ? null : c)), 1500);
        }).catch(() => {});
    };

    if (sorted.length === 0) {
        return <div style={{ padding: 16, fontSize: 11, opacity: 0.6 }}>No index recommendations for this query.</div>;
    }

    return (
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {sorted.map((rec, i) => (
                <div key={i} className="settings-card" style={{ padding: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: SEVERITY_COLOR[rec.severity], textTransform: 'uppercase' }}>{rec.severity}</span>
                        <span style={{ fontSize: 10, opacity: 0.6 }}>{rec.table}</span>
                    </div>
                    <div style={{ fontSize: 11, opacity: 0.85, marginBottom: 6 }}>{rec.rationale}</div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <code style={{ fontSize: 11, fontFamily: 'var(--font-mono)', background: 'var(--color-surface-raised)', padding: '4px 8px', borderRadius: 'var(--radius-sm)', flex: 1, overflow: 'auto' }}>
                            {rec.ddl}
                        </code>
                        <button type="button" className="settings-button" onClick={() => copy(i, rec.ddl)}>
                            {copiedIdx === i ? 'Copied!' : 'Copy'}
                        </button>
                    </div>
                </div>
            ))}
        </div>
    );
};

export default RecommendationsView;
