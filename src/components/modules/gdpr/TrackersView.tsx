// Cookies & Trackers: detected tracker SDKs with consent-gating status and
// any literal cookies they set (see plan §3 "COOKIES/TRACKERS: GA4 ✓
// consent? ✗ · Meta Pixel · sets `sid` cookie 1y").

import React from 'react';
import type { Finding } from '../../../domain/modules/findings';
import { findingExtra } from '../../../application/modules/gdpr/service';
import { useStore } from '../../../store';

export interface TrackersViewProps {
    trackers: Finding[];
}

const TrackersView: React.FC<TrackersViewProps> = ({ trackers }) => {
    const openFile = useStore((s) => s.openFile);

    if (trackers.length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No trackers detected.</div>;
    }

    return (
        <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 10, opacity: 0.6, padding: '0 4px 4px' }}>
                Consent-gating is a weak, file-scoped heuristic (does "consent" appear anywhere in the file?) — verify manually, never treat as a violation on its own.
            </div>
            {trackers.map((f) => {
                const extra = findingExtra(f);
                return (
                    <div
                        key={f.id}
                        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, cursor: f.file ? 'pointer' : 'default' }}
                        onClick={() => {
                            if (!f.file) return;
                            openFile(f.file).then(() => {
                                setTimeout(() => window.dispatchEvent(new CustomEvent('editor:jump-to-line', { detail: { path: f.file, line: f.line ?? 1, column: 1 } })), 100);
                            });
                        }}
                    >
                        <span style={{ fontSize: 16 }} aria-hidden="true">
                            {extra.consent_gated ? '✓' : '✗'}
                        </span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 12, fontWeight: 600 }}>
                                {extra.tracker_name} <span style={{ fontWeight: 400, opacity: 0.6 }}>({extra.domain})</span>
                            </div>
                            <div style={{ fontSize: 10, opacity: 0.6, fontFamily: 'var(--font-mono)' }}>
                                {f.file}:{f.line}
                                {extra.cookies && extra.cookies.length > 0 && (
                                    <> · sets {extra.cookies.map((c) => `\`${c.name}\`${c.expiry ? ` (${c.expiry})` : ''}`).join(', ')}</>
                                )}
                            </div>
                        </div>
                        <span className="settings-badge" style={{ fontSize: 9 }}>
                            consent {extra.consent_gated ? 'likely gated' : 'verify'}
                        </span>
                    </div>
                );
            })}
        </div>
    );
};

export default TrackersView;
