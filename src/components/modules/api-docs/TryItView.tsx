import React, { useState } from 'react';
import type { ApiOperation, OpenApiModel } from '../../../domain/modules/apiDocs';
import { apiDocsRepository } from '../../../infrastructure/modules/apiDocs';
import { buildSkeleton, toCurl } from '../../../application/modules/apiDocs/service';
import MethodBadge from './MethodBadge';

const TryItView: React.FC<{ model: OpenApiModel; operation?: ApiOperation }> = ({ model, operation }) => {
    const [method, setMethod] = useState(operation?.method ?? 'get');
    const [url, setUrl] = useState(() => (model.servers[0] ?? '') + (operation?.path ?? ''));
    const [headersText, setHeadersText] = useState('Accept: application/json');
    const [body, setBody] = useState(() => {
        if (!operation?.has_request_body) return '';
        return JSON.stringify(buildSkeleton({ kind: 'unknown' }, model.schemas), null, 2);
    });
    const [allowInvalidCerts, setAllowInvalidCerts] = useState(false);
    const [sending, setSending] = useState(false);
    const [result, setResult] = useState<Awaited<ReturnType<typeof apiDocsRepository.tryRequest>> | null>(null);
    const [error, setError] = useState<string | null>(null);

    const send = async () => {
        setSending(true);
        setError(null);
        const headers: Array<[string, string]> = headersText
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => {
                const idx = l.indexOf(':');
                return idx === -1 ? [l, ''] : [l.slice(0, idx).trim(), l.slice(idx + 1).trim()];
            });
        try {
            const res = await apiDocsRepository.tryRequest({
                method,
                url,
                headers,
                body: body || undefined,
                allow_invalid_certs: allowInvalidCerts,
            });
            setResult(res);
        } catch (e) {
            setError(String(e));
        } finally {
            setSending(false);
        }
    };

    const copyCurl = () => {
        const headers: Array<[string, string]> = headersText
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => {
                const idx = l.indexOf(':');
                return idx === -1 ? [l, ''] : [l.slice(0, idx).trim(), l.slice(idx + 1).trim()];
            });
        navigator.clipboard?.writeText(toCurl({ method, url, headers, body: body || undefined, allow_invalid_certs: allowInvalidCerts })).catch(() => {});
    };

    return (
        <div style={{ padding: 16, height: '100%', overflowY: 'auto' }}>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <select className="settings-select" value={method} onChange={(e) => setMethod(e.target.value)}>
                    {['get', 'post', 'put', 'patch', 'delete'].map((m) => (
                        <option key={m} value={m}>
                            {m.toUpperCase()}
                        </option>
                    ))}
                </select>
                <input className="settings-input" style={{ flex: 1 }} value={url} onChange={(e) => setUrl(e.target.value)} />
                <button type="button" className="settings-button success" disabled={sending} onClick={send}>
                    {sending ? 'Sending…' : 'Send'}
                </button>
                <button type="button" className="settings-button" onClick={copyCurl}>
                    Copy curl
                </button>
            </div>
            <div style={{ display: 'flex', gap: 16 }}>
                <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 4 }}>Headers (one per line, "Key: Value")</div>
                    <textarea
                        className="settings-input"
                        style={{ width: '100%', height: 80, fontFamily: 'var(--font-mono)', fontSize: 11 }}
                        value={headersText}
                        onChange={(e) => setHeadersText(e.target.value)}
                    />
                    <label style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                        <input type="checkbox" checked={allowInvalidCerts} onChange={(e) => setAllowInvalidCerts(e.target.checked)} />
                        Allow invalid certs (this request)
                    </label>
                </div>
                <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 4 }}>Body</div>
                    <textarea
                        className="settings-input"
                        style={{ width: '100%', height: 80, fontFamily: 'var(--font-mono)', fontSize: 11 }}
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                    />
                </div>
            </div>

            {error && (
                <div style={{ marginTop: 12, padding: 8, background: 'rgba(127,29,29,0.35)', border: '1px solid #7f1d1d', color: '#fca5a5', borderRadius: 6, fontSize: 11 }}>
                    {error}
                </div>
            )}

            {result && (
                <div style={{ marginTop: 12 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11 }}>
                        <MethodBadge method={method} />
                        <span
                            style={{
                                fontWeight: 700,
                                color: result.status < 300 ? 'var(--color-accent-green)' : result.status < 500 ? 'var(--color-accent-yellow)' : 'var(--color-accent-red)',
                            }}
                        >
                            {result.status}
                        </span>
                        <span style={{ opacity: 0.6 }}>{result.elapsed_ms}ms · {result.size} bytes{result.truncated ? ' (truncated)' : ''}</span>
                    </div>
                    <div style={{ marginTop: 8, fontSize: 10, opacity: 0.6 }}>Headers</div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, maxHeight: 100, overflowY: 'auto' }}>
                        {result.headers.map(([k, v]) => (
                            <div key={k}>
                                {k}: {v}
                            </div>
                        ))}
                    </div>
                    <div style={{ marginTop: 8, fontSize: 10, opacity: 0.6 }}>Body</div>
                    <pre
                        style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            background: 'var(--color-surface-raised)',
                            padding: 8,
                            borderRadius: 6,
                            maxHeight: 300,
                            overflow: 'auto',
                            whiteSpace: 'pre-wrap',
                        }}
                    >
                        {result.body_text ?? (result.body_base64 ? '(binary response — base64 available)' : '')}
                    </pre>
                </div>
            )}
        </div>
    );
};

export default TryItView;
