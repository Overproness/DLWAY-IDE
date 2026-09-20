// Schema inspector: tables, columns/types, indexes (unused ones flagged),
// approx row counts, and on-disk size where the engine reports it.

import React, { useState } from 'react';
import type { SchemaTable } from '../../../domain/modules/dbOptimizer';
import { formatRows } from '../../../application/modules/dbOptimizer/service';

export interface SchemaInspectorProps {
    tables: SchemaTable[];
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let value = bytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }
    return `${value.toFixed(1)} ${units[unitIndex]}`;
}

const SchemaInspector: React.FC<SchemaInspectorProps> = ({ tables }) => {
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const toggle = (name: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(name)) next.delete(name);
            else next.add(name);
            return next;
        });

    return (
        <div style={{ padding: 16, height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {tables.map((t) => {
                const isOpen = expanded.has(t.name);
                const unusedIndexes = t.indexes.filter((i) => i.scans === 0);
                return (
                    <div key={`${t.schema}.${t.name}`} className="settings-card" style={{ padding: 10 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }} onClick={() => toggle(t.name)}>
                            <span style={{ fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono)' }}>
                                {isOpen ? '▾' : '▸'} {t.schema}.{t.name}
                            </span>
                            <span style={{ fontSize: 10, opacity: 0.7 }}>
                                {t.approx_rows != null ? `${formatRows(t.approx_rows)} rows` : ''}
                                {t.size_bytes != null ? ` · ${formatBytes(t.size_bytes)}` : ''}
                                {unusedIndexes.length > 0 && (
                                    <span style={{ color: 'var(--color-accent-yellow)' }}> · {unusedIndexes.length} unused index{unusedIndexes.length === 1 ? '' : 'es'}</span>
                                )}
                            </span>
                        </div>
                        {isOpen && (
                            <div style={{ marginTop: 8, fontSize: 11 }}>
                                <div style={{ opacity: 0.6, marginBottom: 4 }}>Columns</div>
                                {t.columns.map((c) => (
                                    <div key={c.name} style={{ display: 'flex', gap: 8, padding: '2px 0' }}>
                                        <span style={{ fontFamily: 'var(--font-mono)', minWidth: 140 }}>{c.name}</span>
                                        <span style={{ opacity: 0.7 }}>{c.type}</span>
                                        {!c.nullable && <span style={{ opacity: 0.5 }}>not null</span>}
                                    </div>
                                ))}
                                <div style={{ opacity: 0.6, margin: '8px 0 4px' }}>Indexes</div>
                                {t.indexes.length === 0 && <div style={{ opacity: 0.5 }}>none</div>}
                                {t.indexes.map((idx) => (
                                    <div key={idx.name} style={{ display: 'flex', gap: 8, padding: '2px 0', color: idx.scans === 0 ? 'var(--color-accent-yellow)' : undefined }}>
                                        <span style={{ fontFamily: 'var(--font-mono)' }}>{idx.name}</span>
                                        <span style={{ opacity: 0.7 }}>({idx.columns.join(', ')})</span>
                                        {idx.unique && <span style={{ opacity: 0.5 }}>unique</span>}
                                        {idx.scans != null && <span>{idx.scans === 0 ? 'never scanned ⚠' : `${idx.scans} scans`}</span>}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                );
            })}
            {tables.length === 0 && <div style={{ fontSize: 11, opacity: 0.6 }}>No tables found.</div>}
        </div>
    );
};

export default SchemaInspector;
