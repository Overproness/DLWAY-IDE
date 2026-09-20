// Slide-in guidance drawer for a single finding: category, why it matters,
// concrete fix, and CWE + OWASP cheat-sheet links (see plan §3 "Fix drawer
// per finding").

import React from 'react';
import type { Finding } from '../../../domain/modules/findings';
import { categoryMeta, findingExtra } from '../../../application/modules/owasp/service';

export interface FixDrawerProps {
    finding: Finding;
    onClose: () => void;
    onSuppress?: (finding: Finding) => void;
}

const FixDrawer: React.FC<FixDrawerProps> = ({ finding, onClose, onSuppress }) => {
    const extra = findingExtra(finding);
    const meta = extra.owasp_category ? categoryMeta(extra.owasp_category) : undefined;

    return (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', justifyContent: 'flex-end', zIndex: 30 }} onClick={onClose}>
            <div className="settings-card" style={{ width: 380, height: '100%', overflowY: 'auto', padding: 16, background: 'var(--color-surface)', borderLeft: '1px solid var(--color-border)' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{finding.title}</div>
                    <button type="button" className="settings-button" onClick={onClose}>
                        <i className="codicon codicon-close" />
                    </button>
                </div>

                <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
                    {extra.owasp_category && (
                        <span className="settings-badge" style={{ fontSize: 10 }}>
                            {extra.owasp_category}
                            {meta ? ` · ${meta.title}` : ''}
                        </span>
                    )}
                    {extra.cwe && <span className="settings-badge" style={{ fontSize: 10 }}>{extra.cwe}</span>}
                    {extra.confidence && <span className="settings-badge" style={{ fontSize: 10 }}>{extra.confidence} confidence</span>}
                </div>

                {finding.file && (
                    <div style={{ fontSize: 10, opacity: 0.6, fontFamily: 'var(--font-mono)', marginBottom: 12, wordBreak: 'break-all' }}>
                        {finding.file}
                        {finding.line ? `:${finding.line}` : ''}
                    </div>
                )}

                {meta && (
                    <>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>Why it matters</div>
                        <div style={{ fontSize: 11, opacity: 0.85, lineHeight: 1.5, marginBottom: 14 }}>{meta.description}</div>
                    </>
                )}

                <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>Fix</div>
                <div style={{ fontSize: 11, opacity: 0.85, lineHeight: 1.5, marginBottom: 14 }}>{finding.detail || 'No additional detail.'}</div>

                {meta && (
                    <a href={meta.cheatsheetUrl} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>
                        OWASP cheat sheet: {extra.owasp_category} ↗
                    </a>
                )}

                {extra.engine === 'secret' && onSuppress && (
                    <div style={{ marginTop: 16 }}>
                        <button type="button" className="settings-button" onClick={() => onSuppress(finding)}>
                            Suppress (add to allowlist)
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};

export default FixDrawer;
