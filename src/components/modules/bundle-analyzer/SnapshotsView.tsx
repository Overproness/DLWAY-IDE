// Snapshots tab: total gzip trend, per-chunk sparklines (matched across
// rebuilds by hashed-stem normalization), and an A/B compare diff table,
// per plan 09 §3.

import React, { useMemo, useState } from 'react';
import type { BundleSnapshot } from '../../../domain/modules/bundleAnalyzer';
import { diffSnapshots, formatBytes, normalizeHashedStem } from '../../../application/modules/bundleAnalyzer/service';
import { LineChart, Sparkline } from '../charts';

export interface SnapshotsViewProps {
    snapshots: BundleSnapshot[];
    onAddSnapshot: () => Promise<void>;
    saving?: boolean;
}

const SnapshotsView: React.FC<SnapshotsViewProps> = ({ snapshots, onAddSnapshot, saving }) => {
    const ordered = useMemo(() => [...snapshots].sort((a, b) => a.at.localeCompare(b.at)), [snapshots]);
    const [beforeIdx, setBeforeIdx] = useState(0);
    const [afterIdx, setAfterIdx] = useState(Math.max(0, ordered.length - 1));

    const chunkTrends = useMemo(() => {
        const byStem = new Map<string, number[]>();
        ordered.forEach((snap, i) => {
            const seen = new Set<string>();
            for (const chunk of snap.chunks) {
                const stem = normalizeHashedStem(chunk.name);
                seen.add(stem);
                const arr = byStem.get(stem) ?? new Array(ordered.length).fill(NaN);
                arr[i] = chunk.gzip;
                byStem.set(stem, arr);
            }
        });
        return [...byStem.entries()].map(([stem, values]) => ({ stem, values }));
    }, [ordered]);

    const before = ordered[beforeIdx];
    const after = ordered[afterIdx];
    const diff = useMemo(() => (before && after ? diffSnapshots(before, after) : []), [before, after]);

    return (
        <div style={{ padding: 12, height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div>
                <button type="button" className="settings-button success" disabled={saving} onClick={onAddSnapshot}>
                    {saving ? 'Saving…' : 'Snapshot now'}
                </button>
            </div>

            {ordered.length === 0 && <div style={{ fontSize: 11, opacity: 0.6 }}>No snapshots yet — click "Snapshot now" to start tracking size over time.</div>}

            {ordered.length > 0 && (
                <>
                    <div>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Total gzip over time</div>
                        <LineChart
                            x={ordered.map((_, i) => i)}
                            series={[{ name: 'Total gzip', values: ordered.map((s) => s.totals.gzip) }]}
                            yTickFormat={formatBytes}
                            xTickFormat={(i) => ordered[i] ? new Date(ordered[i].at).toLocaleDateString() : ''}
                            width={640}
                            height={200}
                            areaFill
                        />
                    </div>

                    {chunkTrends.length > 0 && (
                        <div>
                            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Per-chunk trend</div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 8 }}>
                                {chunkTrends.map((t) => (
                                    <div key={t.stem} className="settings-card" style={{ padding: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                        <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)' }}>{t.stem}</span>
                                        <Sparkline values={t.values} />
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {ordered.length >= 2 && (
                        <div>
                            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Compare</div>
                            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                                <select className="settings-select" value={beforeIdx} onChange={(e) => setBeforeIdx(Number(e.target.value))}>
                                    {ordered.map((s, i) => (
                                        <option key={s.at} value={i}>
                                            {new Date(s.at).toLocaleString()}{s.label ? ` — ${s.label}` : ''}
                                        </option>
                                    ))}
                                </select>
                                <span style={{ fontSize: 11 }}>→</span>
                                <select className="settings-select" value={afterIdx} onChange={(e) => setAfterIdx(Number(e.target.value))}>
                                    {ordered.map((s, i) => (
                                        <option key={s.at} value={i}>
                                            {new Date(s.at).toLocaleString()}{s.label ? ` — ${s.label}` : ''}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', maxHeight: 240, overflowY: 'auto' }}>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                                    <thead style={{ position: 'sticky', top: 0, background: 'var(--color-surface-raised)' }}>
                                        <tr>
                                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Path</th>
                                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Status</th>
                                            <th style={{ textAlign: 'right', padding: '4px 8px' }}>Before</th>
                                            <th style={{ textAlign: 'right', padding: '4px 8px' }}>After</th>
                                            <th style={{ textAlign: 'right', padding: '4px 8px' }}>Δ</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {diff.map((d) => (
                                            <tr key={d.path} style={{ borderTop: '1px solid var(--color-border)' }}>
                                                <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{d.path}</td>
                                                <td
                                                    style={{
                                                        padding: '4px 8px',
                                                        color:
                                                            d.status === 'added' || d.status === 'grown'
                                                                ? 'var(--color-accent-yellow)'
                                                                : d.status === 'removed' || d.status === 'shrunk'
                                                                  ? 'var(--color-accent-green)'
                                                                  : undefined,
                                                    }}
                                                >
                                                    {d.status}
                                                </td>
                                                <td style={{ padding: '4px 8px', textAlign: 'right' }}>{formatBytes(d.beforeGzip)}</td>
                                                <td style={{ padding: '4px 8px', textAlign: 'right' }}>{formatBytes(d.afterGzip)}</td>
                                                <td style={{ padding: '4px 8px', textAlign: 'right' }}>
                                                    {d.delta > 0 ? '+' : ''}
                                                    {formatBytes(d.delta)}
                                                </td>
                                            </tr>
                                        ))}
                                        {diff.length === 0 && (
                                            <tr>
                                                <td colSpan={5} style={{ padding: 16, textAlign: 'center', opacity: 0.6 }}>
                                                    No differences.
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
};

export default SnapshotsView;
