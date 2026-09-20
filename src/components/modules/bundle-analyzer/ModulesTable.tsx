// Modules tab: flat, sortable, filterable table of every module across all
// chunks, per plan 09 §3. No react-window virtualization yet — acceptable
// for the module counts real projects produce (low thousands); revisit if
// profiling shows it's needed.

import React, { useMemo, useState } from 'react';
import type { BundleAnalysis, BundleModule } from '../../../domain/modules/bundleAnalyzer';
import { formatBytes } from '../../../application/modules/bundleAnalyzer/service';

export interface ModulesTableProps {
    analysis: BundleAnalysis;
}

type SortKey = 'path' | 'chunk' | 'raw' | 'gzip' | 'percent';
type SortDir = 'asc' | 'desc';

const ModulesTable: React.FC<ModulesTableProps> = ({ analysis }) => {
    const [filter, setFilter] = useState('');
    const [sortKey, setSortKey] = useState<SortKey>('raw');
    const [sortDir, setSortDir] = useState<SortDir>('desc');

    const rows = useMemo(
        () => analysis.chunks.flatMap((c) => c.modules.map((m) => ({ ...m, chunkName: c.name }))),
        [analysis.chunks],
    );

    const totalRaw = analysis.totals.raw || 1;

    const filtered = useMemo(() => {
        const needle = filter.trim().toLowerCase();
        const matched = needle ? rows.filter((r) => r.path.toLowerCase().includes(needle) || r.chunkName.toLowerCase().includes(needle)) : rows;
        const sorted = [...matched].sort((a, b) => {
            let cmp = 0;
            switch (sortKey) {
                case 'path': cmp = a.path.localeCompare(b.path); break;
                case 'chunk': cmp = a.chunkName.localeCompare(b.chunkName); break;
                case 'raw': cmp = a.raw - b.raw; break;
                case 'gzip': cmp = (a.gzip ?? 0) - (b.gzip ?? 0); break;
                case 'percent': cmp = a.raw / totalRaw - b.raw / totalRaw; break;
            }
            return sortDir === 'asc' ? cmp : -cmp;
        });
        return sorted;
    }, [rows, filter, sortKey, sortDir, totalRaw]);

    const toggleSort = (key: SortKey) => {
        if (key === sortKey) {
            setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortKey(key);
            setSortDir('desc');
        }
    };

    const headerCell = (key: SortKey, label: string) => (
        <th
            style={{ textAlign: key === 'path' || key === 'chunk' ? 'left' : 'right', padding: '4px 8px', cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}
            onClick={() => toggleSort(key)}
        >
            {label}
            {sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
        </th>
    );

    return (
        <div style={{ padding: 12, height: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input
                className="settings-input"
                placeholder="Filter by path or chunk…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                style={{ maxWidth: 320 }}
            />
            <div style={{ flex: 1, minHeight: 0, overflow: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                    <thead style={{ position: 'sticky', top: 0, background: 'var(--color-surface-raised)' }}>
                        <tr>
                            {headerCell('path', 'Path')}
                            {headerCell('chunk', 'Chunk')}
                            {headerCell('raw', 'Raw')}
                            {headerCell('gzip', 'Gzip')}
                            {headerCell('percent', '% of bundle')}
                        </tr>
                    </thead>
                    <tbody>
                        {filtered.map((m: BundleModule & { chunkName: string }, i) => (
                            <tr key={`${m.chunk_id}:${m.path}:${i}`} style={{ borderTop: '1px solid var(--color-border)' }}>
                                <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>
                                    {m.path}
                                    {m.first_party && <span style={{ marginLeft: 6, fontSize: 9, opacity: 0.6 }}>first-party</span>}
                                </td>
                                <td style={{ padding: '4px 8px' }}>{m.chunkName}</td>
                                <td style={{ padding: '4px 8px', textAlign: 'right' }}>{formatBytes(m.raw)}</td>
                                <td style={{ padding: '4px 8px', textAlign: 'right' }}>
                                    {m.gzip != null ? `${formatBytes(m.gzip)}${m.estimated ? ' (est.)' : ''}` : '–'}
                                </td>
                                <td style={{ padding: '4px 8px', textAlign: 'right' }}>{((m.raw / totalRaw) * 100).toFixed(1)}%</td>
                            </tr>
                        ))}
                        {filtered.length === 0 && (
                            <tr>
                                <td colSpan={5} style={{ padding: 16, textAlign: 'center', opacity: 0.6 }}>
                                    No modules match this filter.
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

export default ModulesTable;
