// Slide-in drawer for a single vulnerability finding: advisory link, CVSS
// vector, and a copyable upgrade command (see plan §3 "row → drawer:
// advisory, CVSS vector, transitive path, `npm i lodash@4.17.21`").

import React, { useState } from 'react';
import type { Finding } from '../../../domain/modules/findings';
import { findingExtra, upgradeCommand } from '../../../application/modules/sca/service';

export interface VulnDrawerProps {
    finding: Finding;
    onClose: () => void;
}

const VulnDrawer: React.FC<VulnDrawerProps> = ({ finding, onClose }) => {
    const extra = findingExtra(finding);
    const [copied, setCopied] = useState(false);
    const command = extra.ecosystem && extra.package && extra.fixed_version ? upgradeCommand(extra.ecosystem, extra.package, extra.fixed_version) : null;

    const copy = () => {
        if (!command) return;
        navigator.clipboard?.writeText(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        });
    };

    return (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', justifyContent: 'flex-end', zIndex: 30 }} onClick={onClose}>
            <div className="settings-card" style={{ width: 380, height: '100%', overflowY: 'auto', padding: 16, background: 'var(--color-surface)', borderLeft: '1px solid var(--color-border)' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{finding.rule_id}</div>
                    <button type="button" className="settings-button" onClick={onClose}>
                        <i className="codicon codicon-close" />
                    </button>
                </div>

                <div style={{ fontSize: 12, marginBottom: 10 }}>{finding.title}</div>

                <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
                    {extra.package && (
                        <span className="settings-badge" style={{ fontSize: 10, fontFamily: 'var(--font-mono)' }}>
                            {extra.package}@{extra.version}
                        </span>
                    )}
                    {extra.source && <span className="settings-badge" style={{ fontSize: 10 }}>{extra.source}</span>}
                </div>

                {extra.cvss_vector && (
                    <>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>CVSS vector</div>
                        <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', opacity: 0.8, marginBottom: 14, wordBreak: 'break-all' }}>{extra.cvss_vector}</div>
                    </>
                )}

                {command ? (
                    <>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>Upgrade</div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 14 }}>
                            <code style={{ flex: 1, fontSize: 11, background: 'var(--color-active)', padding: '4px 6px', borderRadius: 4, overflowX: 'auto' }}>{command}</code>
                            <button type="button" className="settings-button" onClick={copy}>
                                {copied ? 'Copied!' : 'Copy'}
                            </button>
                        </div>
                    </>
                ) : (
                    <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 14 }}>No fixed version published yet.</div>
                )}

                {extra.advisory_url && (
                    <a href={extra.advisory_url} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>
                        Advisory ↗
                    </a>
                )}
            </div>
        </div>
    );
};

export default VulnDrawer;
