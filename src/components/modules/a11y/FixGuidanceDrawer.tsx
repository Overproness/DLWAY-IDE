// Slide-in guidance drawer for a single finding: what/why/how + the WCAG
// success criterion link. Opened from a "fix?" affordance in the findings
// list (see plan §3).

import React from 'react';
import type { Finding } from '../../../domain/modules/findings';
import { ruleMeta, findingExtra } from '../../../application/modules/a11y/service';

export interface FixGuidanceDrawerProps {
    finding: Finding;
    onClose: () => void;
}

const FixGuidanceDrawer: React.FC<FixGuidanceDrawerProps> = ({ finding, onClose }) => {
    const meta = ruleMeta(finding.rule_id);
    const extra = findingExtra(finding);

    return (
        <div
            style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', justifyContent: 'flex-end', zIndex: 30 }}
            onClick={onClose}
        >
            <div
                className="settings-card"
                style={{ width: 380, height: '100%', overflowY: 'auto', padding: 16, background: 'var(--color-surface)', borderLeft: '1px solid var(--color-border)' }}
                onClick={(e) => e.stopPropagation()}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{finding.title}</div>
                    <button type="button" className="settings-button" onClick={onClose}>
                        <i className="codicon codicon-close" />
                    </button>
                </div>

                <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
                    {meta && (
                        <span className="settings-badge" style={{ fontSize: 10 }}>
                            WCAG {meta.sc} · {meta.level}
                        </span>
                    )}
                    {extra.kind === 'runtime' && (
                        <span className="settings-badge" style={{ fontSize: 10, borderColor: 'var(--color-accent-blue)', color: 'var(--color-accent-blue)' }}>
                            runtime (axe-core)
                        </span>
                    )}
                </div>

                {finding.file && (
                    <div style={{ fontSize: 10, opacity: 0.6, fontFamily: 'var(--font-mono)', marginBottom: 12, wordBreak: 'break-all' }}>
                        {finding.file}
                        {finding.line ? `:${finding.line}` : ''}
                    </div>
                )}

                <div style={{ fontSize: 11, opacity: 0.85, marginBottom: 14, lineHeight: 1.5 }}>{finding.detail || 'No additional detail.'}</div>

                {meta && (
                    <>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>How to fix</div>
                        <div style={{ fontSize: 11, opacity: 0.85, lineHeight: 1.5, marginBottom: 14 }}>{meta.help}</div>
                        <a href={meta.helpUrl} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>
                            Understanding SC {meta.sc} ↗
                        </a>
                    </>
                )}

                {extra.contrast && (
                    <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ width: 28, height: 28, borderRadius: 4, background: extra.contrast.bg, border: `2px solid ${extra.contrast.fg}` }} />
                        <div style={{ fontSize: 11 }}>
                            {extra.contrast.fg} on {extra.contrast.bg} = {extra.contrast.ratio.toFixed(2)}:1 (need {extra.contrast.required.toFixed(1)}:1)
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default FixGuidanceDrawer;
