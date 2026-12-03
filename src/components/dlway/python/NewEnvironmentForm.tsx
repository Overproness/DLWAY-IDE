// "How should DLWAY manage Python for this project?" (docs/mvs/05-managed-python.md section 1).
// Pressing Create with nothing changed gives the default: a venv with Python 3.12 and the DLWAY base packages.
import React, { useEffect, useState } from 'react';
import { offeredVersions, usePythonStore } from '../../../application/python/pythonStore';

const field: React.CSSProperties = {
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, var(--vscode-panel-border))',
    padding: '4px 6px',
    fontSize: 12,
    borderRadius: 2,
};

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <label style={{ display: 'grid', gridTemplateColumns: '130px 1fr', gap: 8, alignItems: 'center', margin: '6px 0', fontSize: 12 }}>
        <span style={{ opacity: 0.8 }}>{label}</span>
        <span>{children}</span>
    </label>
);

export const NewEnvironmentForm: React.FC<{ onDone: () => void }> = ({ onDone }) => {
    const builds = usePythonStore((s) => s.builds);
    const loadBuilds = usePythonStore((s) => s.loadBuilds);
    const create = usePythonStore((s) => s.create);
    const gpu = usePythonStore((s) => s.gpu);
    const conda = usePythonStore((s) => s.status?.conda);
    const running = usePythonStore((s) => s.job.running);

    const [manager, setManager] = useState<'venv' | 'conda'>('venv');
    const [version, setVersion] = useState('3.12');
    const [preset, setPreset] = useState<'base' | 'minimal' | 'none'>('base');
    const [torch, setTorch] = useState<'auto' | 'cpu' | 'none'>(gpu ? 'auto' : 'none');

    useEffect(() => {
        void loadBuilds();
    }, [loadBuilds]);

    const versions = offeredVersions(builds);
    const submit = async () => {
        const created = await create({ manager, pythonVersion: version, preset, torch });
        if (created) onDone();
    };

    return (
        <div style={{ border: '1px solid var(--vscode-panel-border)', padding: '10px 14px', borderRadius: 3, background: 'var(--vscode-editorWidget-background, transparent)' }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>How should DLWAY manage Python for this project?</div>
            <Row label="Environment">
                <select aria-label="Environment manager" value={manager} onChange={(e) => setManager(e.target.value as 'venv' | 'conda')} style={field}>
                    <option value="venv">venv: DLWAY downloads Python and creates .venv in the project (recommended)</option>
                    <option value="conda">conda: a conda-forge environment{conda ? ' (uses your conda)' : ' (DLWAY downloads micromamba)'}</option>
                </select>
            </Row>
            <Row label="Python version">
                <select aria-label="Python version" value={version} onChange={(e) => setVersion(e.target.value)} style={field}>
                    {versions.map((v) => (
                        <option key={v} value={v}>
                            {v}
                        </option>
                    ))}
                </select>
            </Row>
            <Row label="Packages">
                <select aria-label="Package set" value={preset} onChange={(e) => setPreset(e.target.value as 'base' | 'minimal' | 'none')} style={field}>
                    <option value="base">DLWAY base: numpy, pandas, scikit-learn, matplotlib, pyarrow, scipy, duckdb, onnx</option>
                    <option value="minimal">Minimal: numpy, pandas, matplotlib</option>
                    <option value="none">None: install what I need myself</option>
                </select>
            </Row>
            <Row label="PyTorch">
                <select aria-label="PyTorch" value={torch} onChange={(e) => setTorch(e.target.value as 'auto' | 'cpu' | 'none')} style={field}>
                    <option value="auto">{gpu ? `Yes, with GPU support (${gpu.name} found)` : 'Yes (no NVIDIA GPU found: CPU build)'}</option>
                    <option value="cpu">Yes, CPU only</option>
                    <option value="none">No, not now</option>
                </select>
            </Row>
            <p style={{ fontSize: 11, opacity: 0.7, margin: '8px 0' }}>
                DLWAY downloads Python into its own folder and never changes your system PATH. The first time needs the internet; after that the downloads are reused by every project.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="dlway-button" disabled={running} onClick={() => void submit()} style={buttonStyle(true)}>
                    {running ? 'Working…' : 'Create environment'}
                </button>
                <button type="button" onClick={onDone} disabled={running} style={buttonStyle(false)}>
                    Not now
                </button>
            </div>
        </div>
    );
};

export function buttonStyle(primary: boolean): React.CSSProperties {
    return {
        background: primary ? 'var(--vscode-button-background)' : 'transparent',
        color: primary ? 'var(--vscode-button-foreground)' : 'inherit',
        border: primary ? '1px solid transparent' : '1px solid var(--vscode-panel-border)',
        padding: '4px 12px',
        fontSize: 12,
        borderRadius: 2,
        cursor: 'pointer',
    };
}
