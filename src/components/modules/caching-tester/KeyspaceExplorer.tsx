// Keyspace explorer: non-blocking SCAN by pattern (Redis) or slab stats
// (Memcached, which has no SCAN); big-key finder + TTL histogram computed
// from whatever's been scanned so far (labeled "sample of N").

import React, { useCallback, useState } from 'react';
import type { CacheConn, KeyInfo, SlabStat, ValueResult } from '../../../domain/modules/cachingTester';
import { cachingTesterRepository } from '../../../infrastructure/modules/cachingTester';
import { formatBytes, topKeysBySize, ttlHistogram } from '../../../application/modules/cachingTester/service';
import { Histogram } from '../charts';
import ValueViewer from './ValueViewer';

export interface KeyspaceExplorerProps {
    conn: CacheConn;
}

const PAGE_SIZE = 200;

const KeyspaceExplorer: React.FC<KeyspaceExplorerProps> = ({ conn }) => {
    const [pattern, setPattern] = useState('*');
    const [keys, setKeys] = useState<KeyInfo[]>([]);
    const [slabs, setSlabs] = useState<SlabStat[]>([]);
    const [cursor, setCursor] = useState(0);
    const [done, setDone] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [viewing, setViewing] = useState<{ key: string; result: ValueResult } | null>(null);

    const scan = useCallback(
        async (reset: boolean) => {
            setLoading(true);
            setError(null);
            try {
                const page = await cachingTesterRepository.scan(conn.id, pattern, reset ? 0 : cursor, PAGE_SIZE);
                if (page.kind === 'memcached') {
                    setSlabs(page.slabs);
                    setDone(true);
                } else {
                    setKeys((prev) => (reset ? page.keys : [...prev, ...page.keys]));
                    setCursor(page.next_cursor);
                    setDone(page.next_cursor === 0);
                }
            } catch (e) {
                setError(String(e));
            } finally {
                setLoading(false);
            }
        },
        [conn.id, pattern, cursor],
    );

    const view = async (key: string) => {
        try {
            const result = await cachingTesterRepository.getValue(conn.id, key);
            setViewing({ key, result });
        } catch (e) {
            setError(String(e));
        }
    };

    const del = async (key: string) => {
        try {
            await cachingTesterRepository.delete(conn.id, key);
            setKeys((prev) => prev.filter((k) => k.key !== key));
        } catch (e) {
            setError(String(e));
        }
    };

    if (conn.kind === 'memcached') {
        return (
            <div style={{ padding: 16 }}>
                <div style={{ fontSize: 11, opacity: 0.7, marginBottom: 8 }}>
                    Memcached has no SCAN — showing per-slab stats instead.
                </div>
                <button type="button" className="settings-button" onClick={() => scan(true)} disabled={loading}>
                    {loading ? 'Loading…' : 'Load slab stats'}
                </button>
                {error && <div style={{ color: 'var(--color-accent-red)', fontSize: 11, marginTop: 8 }}>{error}</div>}
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, marginTop: 10 }}>
                    <thead>
                        <tr>
                            <th style={{ textAlign: 'left', padding: 4 }}>Slab</th>
                            <th style={{ textAlign: 'right', padding: 4 }}>Chunk size</th>
                            <th style={{ textAlign: 'right', padding: 4 }}>Used</th>
                            <th style={{ textAlign: 'right', padding: 4 }}>Total</th>
                        </tr>
                    </thead>
                    <tbody>
                        {slabs.map((s) => (
                            <tr key={s.slab_id} style={{ borderTop: '1px solid var(--color-border)' }}>
                                <td style={{ padding: 4 }}>{s.slab_id}</td>
                                <td style={{ padding: 4, textAlign: 'right' }}>{formatBytes(s.chunk_size)}</td>
                                <td style={{ padding: 4, textAlign: 'right' }}>{s.used_chunks}</td>
                                <td style={{ padding: 4, textAlign: 'right' }}>{s.total_chunks}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        );
    }

    const bigKeys = topKeysBySize(keys, 10);
    const histogram = ttlHistogram(keys);

    return (
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, height: '100%', overflowY: 'auto' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input className="settings-input" style={{ width: 220 }} value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="pattern, e.g. user:*" />
                <button type="button" className="settings-button" disabled={loading} onClick={() => scan(true)}>
                    {loading ? 'Scanning…' : 'Scan'}
                </button>
                <span style={{ fontSize: 11, opacity: 0.7 }}>{keys.length.toLocaleString()} keys matched (sample of {keys.length})</span>
            </div>
            {error && <div style={{ color: 'var(--color-accent-red)', fontSize: 11 }}>{error}</div>}

            <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', maxHeight: 280, overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                    <thead style={{ position: 'sticky', top: 0, background: 'var(--color-surface-raised)' }}>
                        <tr>
                            <th style={{ textAlign: 'left', padding: 4 }}>Key</th>
                            <th style={{ textAlign: 'left', padding: 4 }}>Type</th>
                            <th style={{ textAlign: 'right', padding: 4 }}>TTL</th>
                            <th style={{ textAlign: 'right', padding: 4 }}>Size</th>
                            <th style={{ textAlign: 'right', padding: 4 }}>Idle</th>
                            <th style={{ padding: 4 }} />
                        </tr>
                    </thead>
                    <tbody>
                        {keys.map((k) => (
                            <tr key={k.key} style={{ borderTop: '1px solid var(--color-border)' }}>
                                <td style={{ padding: 4, fontFamily: 'var(--font-mono)' }}>{k.key}</td>
                                <td style={{ padding: 4 }}>{k.type}</td>
                                <td style={{ padding: 4, textAlign: 'right' }}>{k.ttl === -1 ? 'no ttl' : `${k.ttl}s`}</td>
                                <td style={{ padding: 4, textAlign: 'right' }}>{k.size != null ? formatBytes(k.size) : '—'}</td>
                                <td style={{ padding: 4, textAlign: 'right' }}>{k.idle != null ? `${k.idle}s` : '—'}</td>
                                <td style={{ padding: 4, display: 'flex', gap: 4 }}>
                                    <button type="button" className="settings-button" onClick={() => view(k.key)}>
                                        view
                                    </button>
                                    <button type="button" className="settings-button danger" onClick={() => del(k.key)}>
                                        del
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {!done && keys.length > 0 && (
                <button type="button" className="settings-button" disabled={loading} onClick={() => scan(false)}>
                    Load more
                </button>
            )}

            {bigKeys.length > 0 && (
                <div>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>Big keys (sample of {keys.length} scanned)</div>
                    {bigKeys.map((k) => (
                        <div key={k.key} style={{ fontSize: 11, display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                            <span style={{ fontFamily: 'var(--font-mono)' }}>{k.key}</span>
                            <span style={{ color: 'var(--color-accent-yellow)' }}>{formatBytes(k.size ?? 0)}</span>
                        </div>
                    ))}
                </div>
            )}

            {keys.length > 0 && (
                <div>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>TTL distribution</div>
                    <Histogram bins={histogram.map((b) => ({ label: b.label, counts: [b.count] }))} seriesNames={['keys']} width={420} height={160} />
                </div>
            )}

            {viewing && <ValueViewer keyName={viewing.key} result={viewing.result} onClose={() => setViewing(null)} />}
        </div>
    );
};

export default KeyspaceExplorer;
