// Pick a metric -> ranked runs, with a per-run sparkline of that metric's
// history when it's already been fetched for the run detail drawer (kept
// simple: no extra fetches here, just the final value ranking).

import React, { useMemo, useState } from 'react';
import type { Run } from '../../../domain/modules/experiments';
import { discoverMetricKeys, leaderboard } from '../../../application/modules/experiments/service';

const LeaderboardView: React.FC<{ runs: Run[]; onOpenRun: (run: Run) => void }> = ({ runs, onOpenRun }) => {
    const metricKeys = useMemo(() => discoverMetricKeys(runs), [runs]);
    const [metricKey, setMetricKey] = useState<string>('');
    const [direction, setDirection] = useState<'desc' | 'asc'>('desc');

    const activeKey = metricKey || metricKeys[0] || '';
    const board = useMemo(() => (activeKey ? leaderboard(runs, activeKey, direction) : []), [runs, activeKey, direction]);

    if (metricKeys.length === 0) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No metrics recorded yet.</div>;
    }

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 12px', borderBottom: '1px solid var(--color-border)' }}>
                <span style={{ fontSize: 11, opacity: 0.7 }}>Sort by</span>
                <select className="settings-select" style={{ fontSize: 11 }} value={activeKey} onChange={(e) => setMetricKey(e.target.value)}>
                    {metricKeys.map((k) => (
                        <option key={k} value={k}>
                            {k}
                        </option>
                    ))}
                </select>
                <button type="button" className="settings-button" onClick={() => setDirection((d) => (d === 'desc' ? 'asc' : 'desc'))}>
                    {direction === 'desc' ? 'Highest first' : 'Lowest first'}
                </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 12px' }}>
                <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                    <thead>
                        <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 10, textTransform: 'uppercase' }}>
                            <th style={{ padding: '6px 0' }}>#</th>
                            <th>Run</th>
                            <th>{activeKey}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {board.map((entry) => (
                            <tr key={entry.run.id} style={{ borderTop: '1px solid var(--color-border)', cursor: 'pointer' }} onClick={() => onOpenRun(entry.run)}>
                                <td style={{ padding: '4px 0', opacity: 0.6 }}>{entry.rank}</td>
                                <td style={{ fontFamily: 'var(--font-mono)' }}>{entry.run.name}</td>
                                <td>{entry.value.toFixed(4)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

export default LeaderboardView;
