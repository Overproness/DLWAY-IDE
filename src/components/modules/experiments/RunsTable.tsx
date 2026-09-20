// Sortable/filterable runs table with dynamically-discovered param/metric
// columns and multi-select checkboxes (for Compare).

import React, { useMemo, useState } from 'react';
import type { Run } from '../../../domain/modules/experiments';
import { discoverMetricKeys, discoverParamKeys, filterRuns } from '../../../application/modules/experiments/service';

export interface RunsTableProps {
    runs: Run[];
    selected: Set<string>;
    onToggleSelect: (id: string) => void;
    onOpenRun: (run: Run) => void;
}

function formatDuration(ms?: number): string {
    if (ms === undefined) return '—';
    const totalSec = Math.round(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return min > 0 ? `${min}m${sec}s` : `${sec}s`;
}

const RunsTable: React.FC<RunsTableProps> = ({ runs, selected, onToggleSelect, onOpenRun }) => {
    const [filterText, setFilterText] = useState('');
    const [sortKey, setSortKey] = useState<string>('startedAt');

    const filtered = useMemo(() => filterRuns(runs, filterText), [runs, filterText]);
    const paramKeys = useMemo(() => discoverParamKeys(filtered).slice(0, 4), [filtered]);
    const metricKeys = useMemo(() => discoverMetricKeys(filtered).slice(0, 4), [filtered]);

    const sorted = useMemo(() => {
        const list = [...filtered];
        list.sort((a, b) => {
            if (sortKey === 'startedAt') return b.startedAt.localeCompare(a.startedAt);
            if (sortKey === 'status') return a.status.localeCompare(b.status);
            if (metricKeys.includes(sortKey)) return (b.metrics[sortKey] ?? -Infinity) - (a.metrics[sortKey] ?? -Infinity);
            return 0;
        });
        return list;
    }, [filtered, sortKey, metricKeys]);

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '6px 12px', borderBottom: '1px solid var(--color-border)' }}>
                <input
                    className="settings-input"
                    style={{ width: '100%', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                    placeholder="status:done metric:acc>0.9 param:lr<0.01 free-text…"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                />
            </div>
            <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                    <thead>
                        <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 10, textTransform: 'uppercase', position: 'sticky', top: 0, background: 'var(--color-surface)' }}>
                            <th />
                            <th>Run</th>
                            <th onClick={() => setSortKey('status')} style={{ cursor: 'pointer' }}>
                                Status
                            </th>
                            {paramKeys.map((k) => (
                                <th key={k}>{k}</th>
                            ))}
                            {metricKeys.map((k) => (
                                <th key={k} onClick={() => setSortKey(k)} style={{ cursor: 'pointer' }}>
                                    {k} {sortKey === k ? '▼' : ''}
                                </th>
                            ))}
                            <th>Duration</th>
                            <th onClick={() => setSortKey('startedAt')} style={{ cursor: 'pointer' }}>
                                When
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {sorted.map((run) => (
                            <tr key={run.id} style={{ borderTop: '1px solid var(--color-border)' }}>
                                <td style={{ padding: '4px 6px' }}>
                                    <input type="checkbox" checked={selected.has(run.id)} onChange={() => onToggleSelect(run.id)} />
                                </td>
                                <td style={{ cursor: 'pointer', fontFamily: 'var(--font-mono)' }} onClick={() => onOpenRun(run)}>
                                    {run.name}
                                </td>
                                <td>{run.status}</td>
                                {paramKeys.map((k) => (
                                    <td key={k} style={{ opacity: 0.8 }}>
                                        {run.params[k] ?? '—'}
                                    </td>
                                ))}
                                {metricKeys.map((k) => (
                                    <td key={k}>{run.metrics[k] !== undefined ? run.metrics[k].toFixed(4) : '—'}</td>
                                ))}
                                <td>{formatDuration(run.durationMs)}</td>
                                <td style={{ opacity: 0.6 }}>{new Date(run.startedAt).toLocaleString()}</td>
                            </tr>
                        ))}
                        {sorted.length === 0 && (
                            <tr>
                                <td colSpan={5 + paramKeys.length + metricKeys.length} style={{ opacity: 0.5, padding: 12 }}>
                                    No runs match this filter.
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

export default RunsTable;
