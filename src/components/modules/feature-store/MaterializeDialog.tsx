// Small inline materialize form: a date range (`feast materialize <start>
// <end>`) or a single end date for incremental (`feast
// materialize-incremental <end>`).

import React, { useState } from 'react';

export interface MaterializeDialogProps {
    busy: boolean;
    onRun: (mode: 'range' | 'incremental', start: string, end: string) => void;
    onClose: () => void;
}

function todayIso(): string {
    return new Date().toISOString().slice(0, 10);
}

const MaterializeDialog: React.FC<MaterializeDialogProps> = ({ busy, onRun, onClose }) => {
    const [mode, setMode] = useState<'range' | 'incremental'>('incremental');
    const [start, setStart] = useState('2024-01-01');
    const [end, setEnd] = useState(todayIso());

    return (
        <div
            style={{
                position: 'absolute',
                top: 40,
                right: 12,
                zIndex: 20,
                background: 'var(--color-surface)',
                border: '1px solid var(--color-border)',
                borderRadius: 6,
                padding: 12,
                fontSize: 12,
                boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                width: 260,
            }}
        >
            <div style={{ display: 'flex', gap: 12, marginBottom: 8 }}>
                <label>
                    <input type="radio" checked={mode === 'incremental'} onChange={() => setMode('incremental')} /> Incremental
                </label>
                <label>
                    <input type="radio" checked={mode === 'range'} onChange={() => setMode('range')} /> Range
                </label>
            </div>
            {mode === 'range' && (
                <label style={{ display: 'block', marginBottom: 6 }}>
                    <span style={{ opacity: 0.6, marginRight: 6 }}>Start</span>
                    <input type="date" className="settings-input" style={{ fontSize: 11 }} value={start} onChange={(e) => setStart(e.target.value)} />
                </label>
            )}
            <label style={{ display: 'block', marginBottom: 10 }}>
                <span style={{ opacity: 0.6, marginRight: 6 }}>End</span>
                <input type="date" className="settings-input" style={{ fontSize: 11 }} value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                <button type="button" className="settings-button" onClick={onClose}>
                    Cancel
                </button>
                <button type="button" className="settings-button success" disabled={busy} onClick={() => onRun(mode, start, end)}>
                    {busy ? 'Running…' : 'Run'}
                </button>
            </div>
        </div>
    );
};

export default MaterializeDialog;
