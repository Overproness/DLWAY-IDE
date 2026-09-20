// Dedicated secrets list — key glyph, masked snippet, entropy chip, and a
// one-click "suppress (add allowlist)" action (see plan §3 "SECRETS tab:
// dedicated high-signal list + entropy score + suppress action").

import React from 'react';
import type { Finding } from '../../../domain/modules/findings';
import { findingExtra } from '../../../application/modules/owasp/service';
import SeverityBadge from '../findings/SeverityBadge';

export interface SecretsViewProps {
    secrets: Finding[];
    onSuppress: (finding: Finding) => void;
    onOpen: (finding: Finding) => void;
}

const SecretsView: React.FC<SecretsViewProps> = ({ secrets, onSuppress, onOpen }) => {
    if (secrets.length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No secrets found.</div>;
    }

    return (
        <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {secrets.map((f) => {
                const extra = findingExtra(f);
                return (
                    <div
                        key={f.id}
                        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, cursor: 'pointer' }}
                        onClick={() => onOpen(f)}
                    >
                        <i className="codicon codicon-key" style={{ opacity: 0.8, flexShrink: 0 }} />
                        <SeverityBadge severity={f.severity} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.title}</div>
                            <div style={{ fontSize: 10, opacity: 0.6, fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {extra.snippet} · {f.file}
                                {f.line ? `:${f.line}` : ''}
                            </div>
                        </div>
                        {extra.entropy != null && (
                            <span className="settings-badge" style={{ fontSize: 9, flexShrink: 0 }}>
                                entropy {extra.entropy.toFixed(1)}
                            </span>
                        )}
                        <button
                            type="button"
                            className="settings-button"
                            style={{ fontSize: 10, flexShrink: 0 }}
                            onClick={(e) => {
                                e.stopPropagation();
                                onSuppress(f);
                            }}
                        >
                            Suppress
                        </button>
                    </div>
                );
            })}
        </div>
    );
};

export default SecretsView;
