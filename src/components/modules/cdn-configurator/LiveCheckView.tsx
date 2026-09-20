// Live Check tab: fetch a real URL's cache-relevant response headers and
// compare against whichever policy rule matches that URL's path.

import React, { useState } from 'react';
import { cdnConfiguratorRepository } from '../../../infrastructure/modules/cdnConfigurator';
import type { CachePolicy, LiveCheckResult } from '../../../domain/modules/cdnConfigurator';
import { matchUrlPath, computeMismatches } from '../../../application/modules/cdnConfigurator/service';

export interface LiveCheckViewProps {
    policy: CachePolicy;
}

const LiveCheckView: React.FC<LiveCheckViewProps> = ({ policy }) => {
    const [url, setUrl] = useState('https://example.com/assets/app.js');
    const [result, setResult] = useState<LiveCheckResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    const check = async () => {
        setLoading(true);
        setError(null);
        try {
            setResult(await cdnConfiguratorRepository.liveCheck(url));
        } catch (e) {
            setError(String(e));
            setResult(null);
        } finally {
            setLoading(false);
        }
    };

    const path = (() => {
        try {
            return new URL(url).pathname;
        } catch {
            return '';
        }
    })();
    const matchedRule = path ? matchUrlPath(policy, path) : undefined;
    const mismatches = result ? computeMismatches(matchedRule, result.headers) : [];

    return (
        <div style={{ padding: 16, height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', gap: 8 }}>
                <input className="settings-input" style={{ flex: 1 }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/assets/app.js" />
                <button type="button" className="settings-button" disabled={loading} onClick={check}>
                    {loading ? 'Checking…' : 'Check'}
                </button>
            </div>
            {error && <div style={{ color: 'var(--color-accent-red)', fontSize: 11 }}>{error}</div>}
            {matchedRule && <div style={{ fontSize: 11, opacity: 0.7 }}>matches policy rule: {matchedRule.pattern}</div>}
            {!matchedRule && path && <div style={{ fontSize: 11, opacity: 0.5 }}>no policy rule matches this path</div>}
            {result && (
                <>
                    <div style={{ fontSize: 12 }}>
                        {result.status} · {result.cache_state ? `cache ${result.cache_state}` : 'cache state unknown'}
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                        <tbody>
                            {result.headers.map(([k, v]) => (
                                <tr key={k} style={{ borderTop: '1px solid var(--color-border)' }}>
                                    <td style={{ padding: '4px 8px', opacity: 0.7 }}>{k}</td>
                                    <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{v}</td>
                                </tr>
                            ))}
                            {result.headers.length === 0 && (
                                <tr>
                                    <td colSpan={2} style={{ padding: 16, textAlign: 'center', opacity: 0.6 }}>
                                        No cache-relevant headers in the response.
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                    {matchedRule && (
                        <div>
                            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>vs. policy</div>
                            {mismatches.length === 0 ? (
                                <div style={{ fontSize: 11, color: 'var(--color-accent-green)' }}>✓ matches {matchedRule.pattern}</div>
                            ) : (
                                mismatches.map((m, i) => (
                                    <div key={i} style={{ fontSize: 11, color: 'var(--color-accent-red)' }}>
                                        ✗ {m.header}: expected <code>{m.expected}</code>, got <code>{m.actual}</code>
                                    </div>
                                ))
                            )}
                        </div>
                    )}
                </>
            )}
        </div>
    );
};

export default LiveCheckView;
