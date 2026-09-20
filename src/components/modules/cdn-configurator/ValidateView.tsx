// Validate tab: load an existing `_headers` or `vercel.json` from the
// workspace and show the parsed rules + lint findings.

import React, { useState } from 'react';
import { cdnConfiguratorRepository } from '../../../infrastructure/modules/cdnConfigurator';
import type { ParsedExisting } from '../../../domain/modules/cdnConfigurator';
import { buildCacheControl } from '../../../application/modules/cdnConfigurator/service';

export interface ValidateViewProps {
    root: string;
}

const ValidateView: React.FC<ValidateViewProps> = ({ root }) => {
    const [path, setPath] = useState('public/_headers');
    const [parsed, setParsed] = useState<ParsedExisting | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    const load = async () => {
        setLoading(true);
        setError(null);
        try {
            setParsed(await cdnConfiguratorRepository.parseExisting(root, path));
        } catch (e) {
            setError(String(e));
            setParsed(null);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div style={{ padding: 16, height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', gap: 8 }}>
                <input className="settings-input" style={{ flex: 1 }} value={path} onChange={(e) => setPath(e.target.value)} placeholder="public/_headers or vercel.json" />
                <button type="button" className="settings-button" disabled={loading} onClick={load}>
                    {loading ? 'Loading…' : 'Load'}
                </button>
            </div>
            {error && <div style={{ color: 'var(--color-accent-red)', fontSize: 11 }}>{error}</div>}
            {parsed && (
                <>
                    <div>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Parsed rules ({parsed.rules.length})</div>
                        {parsed.rules.map((r, i) => (
                            <div key={i} style={{ fontSize: 11, fontFamily: 'var(--font-mono)', padding: '3px 0' }}>
                                {r.pattern} → {buildCacheControl(r)}
                            </div>
                        ))}
                    </div>
                    <div>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Lint ({parsed.lint.length})</div>
                        {parsed.lint.length === 0 && <div style={{ fontSize: 11, opacity: 0.6 }}>No issues found.</div>}
                        {parsed.lint.map((l, i) => (
                            <div key={i} style={{ fontSize: 11, padding: '3px 0', color: l.severity === 'warning' ? 'var(--color-accent-yellow)' : undefined }}>
                                {l.severity === 'warning' ? '⚠' : 'ℹ'} <span style={{ fontFamily: 'var(--font-mono)' }}>{l.rule}</span> — {l.message}
                                {l.line != null && <span style={{ opacity: 0.5 }}> (rule #{l.line + 1})</span>}
                            </div>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
};

export default ValidateView;
