// Gaps tab: non-compliant controls ranked (Req 3/4 first) with remediation
// guidance (see plan §3 "GAPS: prioritized non-compliant controls +
// remediation").

import React from 'react';
import type { PciControl } from '../../../domain/modules/pci';
import { rankGaps } from '../../../application/modules/pci/service';

export interface GapsViewProps {
    controls: PciControl[];
    onViewEvidence: (control: PciControl) => void;
}

const GapsView: React.FC<GapsViewProps> = ({ controls, onViewEvidence }) => {
    const gaps = rankGaps(controls);

    if (gaps.length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No non-compliant controls right now.</div>;
    }

    return (
        <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {gaps.map((c) => (
                <div key={c.id} style={{ padding: '8px 10px', border: '1px solid var(--color-accent-red, #f87171)', borderRadius: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="settings-badge" style={{ fontSize: 9, borderColor: 'var(--color-accent-red, #f87171)', color: 'var(--color-accent-red, #f87171)' }}>
                            Req {c.requirement}
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 600 }}>
                            {c.id} — {c.title}
                        </span>
                        {c.evidence_ids.length > 0 && (
                            <button type="button" className="settings-button" style={{ fontSize: 9, marginLeft: 'auto' }} onClick={() => onViewEvidence(c)}>
                                {c.evidence_ids.length} evidence
                            </button>
                        )}
                    </div>
                    <div style={{ fontSize: 11, opacity: 0.75, marginTop: 4 }}>{c.text}</div>
                    {c.owner && <div style={{ fontSize: 10, opacity: 0.6, marginTop: 4 }}>Owner: {c.owner}</div>}
                    {c.notes && <div style={{ fontSize: 10, opacity: 0.6, marginTop: 2 }}>{c.notes}</div>}
                </div>
            ))}
        </div>
    );
};

export default GapsView;
