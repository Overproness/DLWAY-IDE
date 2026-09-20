// Selected step's kind-specific param form + name/inputs/outputs + Remove.

import React from 'react';
import type { PipelineStep } from '../../../domain/modules/pipelines';

export interface StepInspectorProps {
    step: PipelineStep | null;
    onChange: (step: PipelineStep) => void;
    onRemove: (id: string) => void;
}

function TextField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
    return (
        <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 2 }}>{label}</div>
            <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={value} onChange={(e) => onChange(e.target.value)} />
        </div>
    );
}

const StepInspector: React.FC<StepInspectorProps> = ({ step, onChange, onRemove }) => {
    if (!step) {
        return (
            <div style={{ width: 240, flexShrink: 0, borderLeft: '1px solid var(--color-border)', padding: 12, fontSize: 11, opacity: 0.5 }}>
                Select a step to edit its properties.
            </div>
        );
    }

    const setParam = (key: string, value: unknown) => onChange({ ...step, params: { ...step.params, [key]: value } });
    const param = (key: string) => (typeof step.params[key] === 'string' ? (step.params[key] as string) : typeof step.params[key] === 'number' ? String(step.params[key]) : '');

    return (
        <div style={{ width: 240, flexShrink: 0, borderLeft: '1px solid var(--color-border)', padding: 12, overflowY: 'auto', fontSize: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <div style={{ fontWeight: 600 }}>{step.kind}</div>
                <button type="button" className="settings-button" onClick={() => onRemove(step.id)}>
                    <i className="codicon codicon-trash" />
                </button>
            </div>
            <TextField label="Name" value={step.name} onChange={(v) => onChange({ ...step, name: v })} />

            {step.kind === 'shell' && (
                <>
                    <TextField label="Command" value={param('command')} onChange={(v) => setParam('command', v)} />
                    <TextField label="Args (space-separated)" value={(step.params.args as string[] | undefined)?.join(' ') ?? ''} onChange={(v) => setParam('args', v.split(/\s+/).filter(Boolean))} />
                </>
            )}
            {step.kind === 'python' && (
                <>
                    <TextField label="Script path" value={param('script')} onChange={(v) => setParam('script', v)} />
                    <TextField label="Args (space-separated)" value={(step.params.args as string[] | undefined)?.join(' ') ?? ''} onChange={(v) => setParam('args', v.split(/\s+/).filter(Boolean))} />
                </>
            )}
            {step.kind === 'dvc-pull' && <TextField label="Remote (optional)" value={param('remote')} onChange={(v) => setParam('remote', v)} />}
            {step.kind === 'serving-deploy' && (
                <>
                    <TextField label="Setup name" value={param('setupName')} onChange={(v) => setParam('setupName', v)} />
                    <div style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 2 }}>Server</div>
                        <select className="settings-select" style={{ width: '100%', fontSize: 11 }} value={(step.params.server as string) ?? 'native'} onChange={(e) => setParam('server', e.target.value)}>
                            <option value="native">native</option>
                            <option value="torchserve">torchserve</option>
                        </select>
                    </div>
                    <TextField label="Port" value={param('port') || '8080'} onChange={(v) => setParam('port', Number(v))} />
                </>
            )}
            {step.kind === 'automl' && (
                <>
                    <div style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 2 }}>Engine</div>
                        <select className="settings-select" style={{ width: '100%', fontSize: 11 }} value={(step.params.engine as string) ?? 'native'} onChange={(e) => setParam('engine', e.target.value)}>
                            <option value="native">native</option>
                            <option value="flaml">flaml (unsupported from a step)</option>
                            <option value="auto-sklearn">auto-sklearn (unsupported from a step)</option>
                            <option value="h2o">h2o (unsupported from a step)</option>
                        </select>
                    </div>
                    <div style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 2 }}>Mode</div>
                        <select className="settings-select" style={{ width: '100%', fontSize: 11 }} value={(step.params.mode as string) ?? 'random'} onChange={(e) => setParam('mode', e.target.value)}>
                            <option value="grid">grid</option>
                            <option value="random">random</option>
                            <option value="optuna">optuna</option>
                        </select>
                    </div>
                    <TextField label="Trials" value={param('trials') || '9'} onChange={(v) => setParam('trials', Number(v))} />
                </>
            )}
            {step.kind === 'monitoring-score' && (
                <>
                    <TextField label="Monitor id" value={param('monitorId')} onChange={(v) => setParam('monitorId', v)} />
                    <TextField label="Data path" value={param('dataPath')} onChange={(v) => setParam('dataPath', v)} />
                    <TextField label="Labels path (optional)" value={param('labelsPath')} onChange={(v) => setParam('labelsPath', v)} />
                    <TextField label="Predictions path (optional)" value={param('predsPath')} onChange={(v) => setParam('predsPath', v)} />
                </>
            )}
            {step.kind === 'ml-studio-train' && <div style={{ opacity: 0.6, fontSize: 11 }}>Trains ML Studio's currently-configured model — no extra params.</div>}

            <TextField label="Inputs (comma-separated)" value={step.inputs.join(', ')} onChange={(v) => onChange({ ...step, inputs: v.split(',').map((s) => s.trim()).filter(Boolean) })} />
            <TextField label="Outputs (comma-separated)" value={step.outputs.join(', ')} onChange={(v) => onChange({ ...step, outputs: v.split(',').map((s) => s.trim()).filter(Boolean) })} />
        </div>
    );
};

export default StepInspector;
