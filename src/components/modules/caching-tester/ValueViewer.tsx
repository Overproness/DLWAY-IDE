// Read-only value viewer: string (pretty-printed as JSON when it parses),
// hash fields, list/set members, or zset member+score pairs.

import React from 'react';
import type { ValueResult } from '../../../domain/modules/cachingTester';

export interface ValueViewerProps {
    keyName: string;
    result: ValueResult;
    onClose: () => void;
}

function prettyString(value: string): string {
    try {
        return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
        return value;
    }
}

const ValueViewer: React.FC<ValueViewerProps> = ({ keyName, result, onClose }) => {
    return (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 20 }} onClick={onClose}>
            <div className="settings-card" style={{ width: 560, maxHeight: '80%', overflowY: 'auto', padding: 16, background: 'var(--color-surface)' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600 }}>{keyName}</span>
                    <span style={{ fontSize: 10, opacity: 0.6 }}>{result.type}</span>
                </div>
                {result.truncated && <div style={{ fontSize: 10, color: 'var(--color-accent-yellow)', marginBottom: 6 }}>Value truncated at 2MB.</div>}
                {result.value === null ? (
                    <div style={{ fontSize: 11, opacity: 0.6 }}>(nil)</div>
                ) : typeof result.value === 'string' ? (
                    <pre style={{ fontSize: 11, fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{prettyString(result.value)}</pre>
                ) : Array.isArray(result.value) ? (
                    <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                        {(result.value as unknown[]).map((item, i) => (
                            <div key={i} style={{ padding: '2px 0', borderBottom: '1px solid var(--color-border)' }}>
                                {typeof item === 'object' ? JSON.stringify(item) : String(item)}
                            </div>
                        ))}
                    </div>
                ) : (
                    <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                        {Object.entries(result.value as Record<string, unknown>).map(([k, v]) => (
                            <div key={k} style={{ display: 'flex', gap: 8, padding: '2px 0', borderBottom: '1px solid var(--color-border)' }}>
                                <span style={{ opacity: 0.7, minWidth: 100 }}>{k}</span>
                                <span>{String(v)}</span>
                            </div>
                        ))}
                    </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
                    <button type="button" className="settings-button" onClick={onClose}>
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ValueViewer;
