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
                        <select className="settings-select" style={{ width: '100%', fontSize: 11 }} value={(step.params.engine as string) ?? 'flaml'} onChange={(e) => setParam('engine', e.target.value)}>
                            <option value="flaml">flaml</option>
                            <option value="auto-sklearn">auto-sklearn</option>
                            <option value="h2o">h2o</option>
                        </select>
                    </div>
                    <TextField label="Dataset (CSV path)" value={param('datasetPath')} onChange={(v) => setParam('datasetPath', v)} />
                    <TextField label="Target column" value={param('target')} onChange={(v) => setParam('target', v)} />
                    <div style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 2 }}>Task</div>
                        <select className="settings-select" style={{ width: '100%', fontSize: 11 }} value={(step.params.task as string) ?? 'classification'} onChange={(e) => setParam('task', e.target.value)}>
                            <option value="classification">classification</option>
                            <option value="regression">regression</option>
                        </select>
                    </div>
                    <TextField label="Time budget (seconds)" value={param('budgetSeconds') || '60'} onChange={(v) => setParam('budgetSeconds', Number(v))} />
                </>
            )}
            {step.kind === 'model-builder-train' && (
                <>
                    <TextField label="Design id (empty: the project's first design)" value={param('designId')} onChange={(v) => setParam('designId', v)} />
                    <div style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 2 }}>Device</div>
                        <select className="settings-select" style={{ width: '100%', fontSize: 11 }} value={(step.params.device as string) ?? 'auto'} onChange={(e) => setParam('device', e.target.value)}>
                            <option value="auto">auto</option>
                            <option value="cuda">cuda</option>
                            <option value="cpu">cpu</option>
                        </select>
                    </div>
                    <div style={{ opacity: 0.6, fontSize: 11, marginBottom: 8 }}>Trains the design with PyTorch, with its last training settings. Train it once in the Model Builder first so it is in the project folder.</div>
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
            {step.kind === 'ml-studio-train' && <div style={{ opacity: 0.6, fontSize: 11 }}>The PyTorch ML Studio was removed: replace this step with "Train (Model Builder)".</div>}

            <TextField label="Inputs (comma-separated)" value={step.inputs.join(', ')} onChange={(v) => onChange({ ...step, inputs: v.split(',').map((s) => s.trim()).filter(Boolean) })} />
            <TextField label="Outputs (comma-separated)" value={step.outputs.join(', ')} onChange={(v) => onChange({ ...step, outputs: v.split(',').map((s) => s.trim()).filter(Boolean) })} />
        </div>
    );
};

export default StepInspector;
