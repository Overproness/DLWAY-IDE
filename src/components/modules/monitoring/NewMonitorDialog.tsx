// + Monitor: name + reference data path + optional target column +
// thresholds, then immediately builds the baseline from that data — a
// monitor without a baseline isn't useful, so this is one combined step.

import React, { useState } from 'react';
import type { Thresholds } from '../../../domain/modules/monitoring';

export interface NewMonitorDialogProps {
    busy: boolean;
    onCreate: (name: string, dataPath: string, targetColumn: string, thresholds: Thresholds) => void;
    onClose: () => void;
}

const DEFAULT_THRESHOLDS: Thresholds = { psiWarn: 0.2, psiAlert: 0.25, decayPct: 0.05 };

const NewMonitorDialog: React.FC<NewMonitorDialogProps> = ({ busy, onCreate, onClose }) => {
    const [name, setName] = useState('');
    const [dataPath, setDataPath] = useState('');
    const [targetColumn, setTargetColumn] = useState('');
    const [thresholds, setThresholds] = useState<Thresholds>(DEFAULT_THRESHOLDS);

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
                width: 320,
            }}
        >
            <div style={{ fontWeight: 600, marginBottom: 8 }}>New monitor</div>
            <label style={{ display: 'block', marginBottom: 6 }}>
                <div style={{ opacity: 0.6, marginBottom: 2 }}>Name</div>
                <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="churn-model" />
            </label>
            <label style={{ display: 'block', marginBottom: 6 }}>
                <div style={{ opacity: 0.6, marginBottom: 2 }}>Reference data (CSV path)</div>
                <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={dataPath} onChange={(e) => setDataPath(e.target.value)} placeholder="data/reference.csv" />
            </label>
            <label style={{ display: 'block', marginBottom: 10 }}>
                <div style={{ opacity: 0.6, marginBottom: 2 }}>Target column (optional)</div>
                <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={targetColumn} onChange={(e) => setTargetColumn(e.target.value)} placeholder="churned" />
            </label>
            <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                <label style={{ flex: 1 }}>
                    <div style={{ opacity: 0.6, fontSize: 10 }}>PSI warn</div>
                    <input
                        type="number"
                        step="0.01"
                        className="settings-input"
                        style={{ width: '100%', fontSize: 11 }}
                        value={thresholds.psiWarn}
                        onChange={(e) => setThresholds((t) => ({ ...t, psiWarn: Number(e.target.value) }))}
                    />
                </label>
                <label style={{ flex: 1 }}>
                    <div style={{ opacity: 0.6, fontSize: 10 }}>PSI alert</div>
                    <input
                        type="number"
                        step="0.01"
                        className="settings-input"
                        style={{ width: '100%', fontSize: 11 }}
                        value={thresholds.psiAlert}
                        onChange={(e) => setThresholds((t) => ({ ...t, psiAlert: Number(e.target.value) }))}
                    />
                </label>
                <label style={{ flex: 1 }}>
                    <div style={{ opacity: 0.6, fontSize: 10 }}>Decay %</div>
                    <input
                        type="number"
                        step="0.01"
                        className="settings-input"
                        style={{ width: '100%', fontSize: 11 }}
                        value={thresholds.decayPct}
                        onChange={(e) => setThresholds((t) => ({ ...t, decayPct: Number(e.target.value) }))}
                    />
                </label>
            </div>
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                <button type="button" className="settings-button" onClick={onClose}>
                    Cancel
                </button>
                <button
                    type="button"
                    className="settings-button success"
                    disabled={busy || !name.trim() || !dataPath.trim()}
                    onClick={() => onCreate(name.trim(), dataPath.trim(), targetColumn.trim(), thresholds)}
                >
                    {busy ? 'Building…' : 'Create & Build Baseline'}
                </button>
            </div>
        </div>
    );
};

export default NewMonitorDialog;
