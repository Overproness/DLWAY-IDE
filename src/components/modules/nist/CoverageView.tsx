// Coverage tab: per-function (CSF) or per-family (800-53) progress bars,
// each expanding to its subcategories/controls (see plan §3 "COVERAGE —
// CSF 2.0" mockup with bars + accordion drill-down).

import React, { useState } from 'react';
import type { Control80053, CsfSubcategory, NistAssessment } from '../../../domain/modules/nist';
import { CONTROL_STATE_META, groupLabel, missingEvidenceSources } from '../../../application/modules/nist/service';

export interface CoverageViewProps {
    assessment: NistAssessment;
    onViewEvidence: (controlId: string) => void;
}

const CoverageView: React.FC<CoverageViewProps> = ({ assessment, onViewEvidence }) => {
    const framework = assessment.coverage.framework as 'csf' | '800-53';
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const toggle = (code: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(code)) next.delete(code);
            else next.add(code);
            return next;
        });

    const groups = Object.entries(assessment.coverage.by_group).sort((a, b) => a[0].localeCompare(b[0]));

    const itemsFor = (code: string): Array<CsfSubcategory | Control80053> =>
        framework === 'csf' ? assessment.csf.filter((s) => s.function === code) : assessment.nist.filter((c) => c.family === code);

    return (
        <div style={{ padding: 8 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 12, padding: '4px 4px' }}>
                {groups.map(([code, g]) => (
                    <div key={code} style={{ fontSize: 10 }}>
                        <div style={{ marginBottom: 2 }}>
                            {code} {Math.round(g.pct)}%
                        </div>
                        <div style={{ width: 60, height: 6, background: 'var(--color-border)', borderRadius: 3, overflow: 'hidden' }}>
                            <div style={{ width: `${g.pct}%`, height: '100%', background: g.pct >= 70 ? 'var(--color-accent-green, #4ade80)' : g.pct >= 40 ? 'var(--color-accent-yellow, #fbbf24)' : 'var(--color-accent-red, #f87171)' }} />
                        </div>
                    </div>
                ))}
            </div>

            {groups.map(([code, g]) => {
                const isOpen = expanded.has(code);
                const items = itemsFor(code);
                return (
                    <div key={code} style={{ marginBottom: 4, border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', cursor: 'pointer' }} onClick={() => toggle(code)}>
                            <i className={`codicon codicon-chevron-${isOpen ? 'down' : 'right'}`} style={{ fontSize: 12, opacity: 0.6 }} />
                            <span style={{ fontSize: 12, fontWeight: 600 }}>
                                {code} · {groupLabel(framework, code)}
                            </span>
                            <span style={{ marginLeft: 'auto', fontSize: 11, opacity: 0.7 }}>
                                {g.met}/{g.total}
                            </span>
                        </div>
                        {isOpen &&
                            items.map((item) => {
                                const meta = CONTROL_STATE_META[item.state];
                                const missing = 'source_modules' in item ? missingEvidenceSources(item as Control80053) : [];
                                return (
                                    <div key={item.id} style={{ padding: '6px 10px 6px 24px', borderTop: '1px solid var(--color-border)', fontSize: 11 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <span style={{ fontWeight: 600 }}>{item.id}</span>
                                            <span style={{ flex: 1 }}>{item.title}</span>
                                            {item.finding_ids.length > 0 && (
                                                <button type="button" className="settings-button" style={{ fontSize: 9 }} onClick={() => onViewEvidence(item.id)}>
                                                    {item.finding_ids.length} finding{item.finding_ids.length === 1 ? '' : 's'}
                                                </button>
                                            )}
                                            <span className="settings-badge" style={{ fontSize: 9, borderColor: meta.color, color: meta.color }}>
                                                {meta.label}
                                            </span>
                                        </div>
                                        {missing.length > 0 && (
                                            <div style={{ opacity: 0.5, fontSize: 10, marginTop: 2 }}>Run/install {missing.join(', ')} to produce evidence for this control.</div>
                                        )}
                                    </div>
                                );
                            })}
                    </div>
                );
            })}
        </div>
    );
};

export default CoverageView;
