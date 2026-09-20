// Retrieve (test) console: build entities + a feature selection, run
// get_online_features/get_historical_features via a generated script (the
// only reliable cross-version path — see service.ts's module doc), and
// show the raw JSON result.

import React, { useMemo, useState } from 'react';
import type { FeastRegistry, RetrieveRequest } from '../../../domain/modules/featureStore';

export interface RetrieveViewProps {
    registry: FeastRegistry;
    disabled: boolean;
    busy: boolean;
    onRun: (request: RetrieveRequest) => void;
    resultText?: string;
}

const RetrieveView: React.FC<RetrieveViewProps> = ({ registry, disabled, busy, onRun, resultText }) => {
    const [mode, setMode] = useState<'online' | 'historical'>('online');
    const [entitiesText, setEntitiesText] = useState('{\n  "driver_id": [1001, 1002]\n}');
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [error, setError] = useState<string | null>(null);

    const allFeatures = useMemo(() => registry.featureViews.flatMap((v) => v.features.map((f) => `${v.name}:${f.name}`)), [registry]);

    const toggle = (ref: string) => {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(ref)) next.delete(ref);
            else next.add(ref);
            return next;
        });
    };

    const run = () => {
        setError(null);
        let entities: Record<string, Array<string | number>>;
        try {
            entities = JSON.parse(entitiesText);
        } catch {
            setError('Entities must be valid JSON, e.g. {"driver_id": [1001, 1002]}');
            return;
        }
        if (selected.size === 0) {
            setError('Select at least one feature.');
            return;
        }
        onRun({ mode, entities, features: [...selected] });
    };

    return (
        <div style={{ padding: 12, fontSize: 12, height: '100%', overflowY: 'auto' }}>
            {disabled && <div style={{ opacity: 0.6, marginBottom: 12 }}>Python is required to run the generated retrieve script.</div>}

            <div style={{ display: 'flex', gap: 12, marginBottom: 10 }}>
                <label>
                    <input type="radio" checked={mode === 'online'} onChange={() => setMode('online')} /> Online
                </label>
                <label>
                    <input type="radio" checked={mode === 'historical'} onChange={() => setMode('historical')} /> Historical
                </label>
            </div>

            <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 4 }}>Entities (JSON)</div>
            <textarea
                className="settings-input"
                style={{ width: '100%', height: 70, fontFamily: 'var(--font-mono)', fontSize: 11 }}
                value={entitiesText}
                onChange={(e) => setEntitiesText(e.target.value)}
            />

            <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', margin: '10px 0 4px' }}>Features</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {allFeatures.map((ref) => (
                    <label key={ref} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <input type="checkbox" checked={selected.has(ref)} onChange={() => toggle(ref)} /> {ref}
                    </label>
                ))}
                {allFeatures.length === 0 && <span style={{ opacity: 0.5 }}>No features discovered in the registry yet.</span>}
            </div>

            <div style={{ marginTop: 12 }}>
                <button type="button" className="settings-button success" disabled={disabled || busy} onClick={run}>
                    {busy ? 'Running…' : mode === 'online' ? 'Get Online Features' : 'Get Historical Features'}
                </button>
            </div>
            {error && <div style={{ color: '#f87171', marginTop: 8 }}>{error}</div>}
            {resultText && (
                <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 4 }}>Result</div>
                    <pre style={{ background: 'var(--color-surface-raised)', padding: 8, borderRadius: 4, overflowX: 'auto', maxHeight: 240 }}>{resultText}</pre>
                </div>
            )}
        </div>
    );
};

export default RetrieveView;
