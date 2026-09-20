// Score batch: pick a new data file (+ optional labels/predictions) to
// compute drift/quality/perf against the monitor's baseline.

import React, { useState } from 'react';

export interface ScoreBatchDialogProps {
    busy: boolean;
    onScore: (dataPath: string, labelsPath?: string, predsPath?: string) => void;
    onClose: () => void;
}

const ScoreBatchDialog: React.FC<ScoreBatchDialogProps> = ({ busy, onScore, onClose }) => {
    const [dataPath, setDataPath] = useState('');
    const [labelsPath, setLabelsPath] = useState('');
    const [predsPath, setPredsPath] = useState('');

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
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Score a batch</div>
            <label style={{ display: 'block', marginBottom: 6 }}>
                <div style={{ opacity: 0.6, marginBottom: 2 }}>New data (CSV path)</div>
                <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={dataPath} onChange={(e) => setDataPath(e.target.value)} placeholder="data/batch_08.csv" />
            </label>
            <label style={{ display: 'block', marginBottom: 6 }}>
                <div style={{ opacity: 0.6, marginBottom: 2 }}>Labels (optional, one column)</div>
                <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={labelsPath} onChange={(e) => setLabelsPath(e.target.value)} placeholder="data/labels_08.csv" />
            </label>
            <label style={{ display: 'block', marginBottom: 10 }}>
                <div style={{ opacity: 0.6, marginBottom: 2 }}>Predictions (optional, one column)</div>
                <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={predsPath} onChange={(e) => setPredsPath(e.target.value)} placeholder="data/preds_08.csv" />
            </label>
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                <button type="button" className="settings-button" onClick={onClose}>
                    Cancel
                </button>
                <button
                    type="button"
                    className="settings-button success"
                    disabled={busy || !dataPath.trim()}
                    onClick={() => onScore(dataPath.trim(), labelsPath.trim() || undefined, predsPath.trim() || undefined)}
                >
                    {busy ? 'Scoring…' : 'Score batch'}
                </button>
            </div>
        </div>
    );
};

export default ScoreBatchDialog;
