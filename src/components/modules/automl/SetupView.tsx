// Setup: engine picker (gated by real detection), dataset/task/target,
// budget, metric, CV folds.

import React from 'react';
import type { AutoMlCapabilities, AutoMlConfig, AutoMlEngine } from '../../../domain/modules/automl';

export interface SetupViewProps {
    capabilities: AutoMlCapabilities | null;
    config: AutoMlConfig;
    onChange: (config: AutoMlConfig) => void;
    nativeMode: 'grid' | 'random' | 'optuna';
    onNativeModeChange: (mode: 'grid' | 'random' | 'optuna') => void;
    errors: string[];
    onRun: () => void;
    busy: boolean;
}

const ENGINE_OPTIONS: Array<{ id: AutoMlEngine; label: string; capKey: keyof AutoMlCapabilities | null }> = [
    { id: 'native', label: 'Native sweep', capKey: null },
    { id: 'flaml', label: 'FLAML', capKey: 'flaml' },
    { id: 'auto-sklearn', label: 'auto-sklearn', capKey: 'autosklearn' },
    { id: 'h2o', label: 'H2O', capKey: 'h2o' },
];

const SetupView: React.FC<SetupViewProps> = ({ capabilities, config, onChange, nativeMode, onNativeModeChange, errors, onRun, busy }) => {
    const set = <K extends keyof AutoMlConfig>(key: K, value: AutoMlConfig[K]) => onChange({ ...config, [key]: value });

    return (
        <div style={{ padding: 16, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Engine</div>
            <div style={{ display: 'flex', gap: 14, marginBottom: 8, alignItems: 'center' }}>
                {ENGINE_OPTIONS.map((opt) => {
                    const available = opt.capKey === null || !capabilities || capabilities[opt.capKey];
                    return (
                        <label key={opt.id} style={{ opacity: available ? 1 : 0.4 }} title={available ? undefined : 'not detected — see the module status for install guidance'}>
                            <input type="radio" checked={config.engine === opt.id} disabled={!available} onChange={() => set('engine', opt.id)} /> {opt.label}
                        </label>
                    );
                })}
                {config.engine === 'native' && (
                    <select className="settings-select" style={{ fontSize: 11 }} value={nativeMode} onChange={(e) => onNativeModeChange(e.target.value as 'grid' | 'random' | 'optuna')} title="ml_toolkit.py hpo --mode">
                        <option value="grid">grid</option>
                        <option value="random">random</option>
                        <option value="optuna">optuna</option>
                    </select>
                )}
            </div>
            {config.engine === 'native' && (
                <div style={{ opacity: 0.5, fontSize: 10, marginBottom: 12 }}>Runs ML Studio's own hyperparameter search (scripts/ml/ml_toolkit.py hpo) — no separate training path.</div>
            )}

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
                <label style={{ flex: '1 1 220px' }}>
                    <div style={{ opacity: 0.6, marginBottom: 2 }}>Dataset (CSV path)</div>
                    <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={config.datasetPath} onChange={(e) => set('datasetPath', e.target.value)} placeholder="data/churn.csv" />
                </label>
                <label>
                    <div style={{ opacity: 0.6, marginBottom: 2 }}>Task</div>
                    <select className="settings-select" style={{ fontSize: 11 }} value={config.task} onChange={(e) => set('task', e.target.value as AutoMlConfig['task'])}>
                        <option value="classification">classification</option>
                        <option value="regression">regression</option>
                    </select>
                </label>
                <label>
                    <div style={{ opacity: 0.6, marginBottom: 2 }}>Target column</div>
                    <input className="settings-input" style={{ fontSize: 11 }} value={config.target} onChange={(e) => set('target', e.target.value)} placeholder="churned" />
                </label>
            </div>

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
                <label>
                    <div style={{ opacity: 0.6, marginBottom: 2 }}>Budget</div>
                    <div style={{ display: 'flex', gap: 4 }}>
                        <select className="settings-select" style={{ fontSize: 11 }} value={config.budget.kind} onChange={(e) => set('budget', { ...config.budget, kind: e.target.value as 'time' | 'trials' })}>
                            <option value="time">time (s)</option>
                            <option value="trials">trials</option>
                        </select>
                        <input
                            type="number"
                            className="settings-input"
                            style={{ width: 80, fontSize: 11 }}
                            value={config.budget.value}
                            onChange={(e) => set('budget', { ...config.budget, value: Number(e.target.value) })}
                        />
                    </div>
                </label>
                <label>
                    <div style={{ opacity: 0.6, marginBottom: 2 }}>Metric</div>
                    <input className="settings-input" style={{ width: 120, fontSize: 11 }} value={config.metric} onChange={(e) => set('metric', e.target.value)} placeholder="accuracy" />
                </label>
                <label>
                    <div style={{ opacity: 0.6, marginBottom: 2 }}>CV folds</div>
                    <input type="number" className="settings-input" style={{ width: 70, fontSize: 11 }} value={config.cvFolds} onChange={(e) => set('cvFolds', Number(e.target.value))} />
                </label>
            </div>

            {errors.length > 0 && (
                <div style={{ marginBottom: 12 }}>
                    {errors.map((e, i) => (
                        <div key={i} style={{ color: '#f87171' }}>
                            {e}
                        </div>
                    ))}
                </div>
            )}

            <button type="button" className="settings-button success" disabled={busy || errors.length > 0} onClick={onRun}>
                {busy ? 'Running…' : 'Run'}
            </button>
        </div>
    );
};

export default SetupView;
