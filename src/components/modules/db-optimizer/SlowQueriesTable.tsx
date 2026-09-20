// Slow queries tab: pg_stat_statements-backed table (sortable by
// mean/total/calls/rows) or, for SQLite, untimed candidate SELECTs found
// in the workspace's .sql files.

import React, { useMemo, useState } from 'react';
import type { SlowQueriesResult } from '../../../domain/modules/dbOptimizer';
import { formatMs, formatRows } from '../../../application/modules/dbOptimizer/service';

export interface SlowQueriesTableProps {
    result: SlowQueriesResult;
    onAnalyze: (sql: string) => void;
}

type SortKey = 'mean' | 'total' | 'calls' | 'rows';

const SlowQueriesTable: React.FC<SlowQueriesTableProps> = ({ result, onAnalyze }) => {
    const [sortKey, setSortKey] = useState<SortKey>('mean');

    const sorted = useMemo(() => {
        return [...result.queries].sort((a, b) => {
            switch (sortKey) {
                case 'mean': return b.mean_ms - a.mean_ms;
                case 'total': return b.total_ms - a.total_ms;
                case 'calls': return b.calls - a.calls;
                case 'rows': return b.rows - a.rows;
            }
        });
    }, [result.queries, sortKey]);

    if (!result.available) {
        return (
            <div style={{ padding: 16, fontSize: 11 }}>
                <div style={{ opacity: 0.7, marginBottom: 8 }}>{result.hint}</div>
            </div>
        );
    }

    if (result.hint) {
        return (
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8, height: '100%', overflowY: 'auto' }}>
                <div style={{ fontSize: 10, opacity: 0.6 }}>{result.hint}</div>
                {result.queries.map((q) => (
                    <div key={q.query_id} className="settings-card" style={{ padding: 8, display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{q.text}</span>
                        <button type="button" className="settings-button" onClick={() => onAnalyze(q.text)}>
                            Analyze
                        </button>
                    </div>
                ))}
                {result.queries.length === 0 && <div style={{ fontSize: 11, opacity: 0.5 }}>No candidate SELECTs found.</div>}
            </div>
        );
    }

    const headerCell = (key: SortKey, label: string) => (
        <th style={{ textAlign: 'right', padding: '4px 8px', cursor: 'pointer' }} onClick={() => setSortKey(key)}>
            {label}
            {sortKey === key ? ' ▼' : ''}
        </th>
    );

    return (
        <div style={{ padding: 16, height: '100%', overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                <thead style={{ position: 'sticky', top: 0, background: 'var(--color-surface-raised)' }}>
                    <tr>
                        {headerCell('mean', 'mean')}
                        {headerCell('total', 'total')}
                        {headerCell('calls', 'calls')}
                        {headerCell('rows', 'rows')}
                        <th style={{ textAlign: 'left', padding: '4px 8px' }}>query</th>
                        <th style={{ padding: '4px 8px' }} />
                    </tr>
                </thead>
                <tbody>
                    {sorted.map((q) => (
                        <tr key={q.query_id} style={{ borderTop: '1px solid var(--color-border)' }}>
                            <td style={{ padding: '4px 8px', textAlign: 'right' }}>{formatMs(q.mean_ms)}</td>
                            <td style={{ padding: '4px 8px', textAlign: 'right' }}>{formatMs(q.total_ms)}</td>
                            <td style={{ padding: '4px 8px', textAlign: 'right' }}>{q.calls.toLocaleString()}</td>
                            <td style={{ padding: '4px 8px', textAlign: 'right' }}>{formatRows(q.rows)}</td>
                            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)', maxWidth: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={q.text}>
                                {q.text}
                            </td>
                            <td style={{ padding: '4px 8px' }}>
                                <button type="button" className="settings-button" onClick={() => onAnalyze(q.text)}>
                                    Analyze
                                </button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {sorted.length === 0 && <div style={{ fontSize: 11, opacity: 0.5, padding: 16 }}>No slow queries recorded yet.</div>}
        </div>
    );
};

export default SlowQueriesTable;
