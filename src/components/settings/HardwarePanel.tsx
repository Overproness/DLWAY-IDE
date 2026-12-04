// Settings → DLWAY Studio → Hardware acceleration (docs/native-port/12): how DLWAY uses this computer's GPU, and
// what it found. The choice is about this computer, so Rust keeps it in the app's data, not in the project.
import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../store';
import { pyenv, type AccelStatus, type Acceleration } from '../../infrastructure/pyenv/api';

const CHOICES: { value: Acceleration; label: string; hint: string }[] = [
    { value: 'auto', label: 'Automatic', hint: 'Use the GPU where it is faster and available: training, and later inference and the heavier analytics.' },
    { value: 'prefer-gpu', label: 'Prefer GPU', hint: 'As Automatic, and use the GPU for every operation that has a GPU path. Results can differ slightly from the CPU in the last digits.' },
    { value: 'cpu-only', label: 'CPU only', hint: 'Never use the GPU: for exactly repeatable results, battery life, or a GPU busy with something else.' },
];

const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 16, fontSize: 12, padding: '4px 0', borderBottom: '1px solid var(--vscode-panel-border)' };

const HardwarePanel: React.FC = () => {
    const root = useStore((s) => s.activeRoot) || null;
    const [status, setStatus] = useState<AccelStatus | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);

    const refresh = useCallback(async () => {
        setChecking(true);
        try {
            setStatus(await pyenv.accelStatus(root));
            setError(null);
        } catch (e) {
            setError(String(e));
        } finally {
            setChecking(false);
        }
    }, [root]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const choose = async (choice: Acceleration) => {
        setStatus((s) => (s ? { ...s, choice } : s));
        try {
            await pyenv.accelSet(choice);
        } catch (e) {
            setError(String(e));
        }
        void refresh();
    };

    const gpu = status?.gpu;
    return (
        <div style={{ maxWidth: 680, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>Hardware Acceleration</div>
            <p style={{ fontSize: 11, opacity: 0.65, margin: 0 }}>
                How DLWAY uses this computer's graphics card. This applies to every project on this computer.
            </p>
            <div role="radiogroup" aria-label="Hardware acceleration" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {CHOICES.map((choice) => (
                    <label key={choice.value} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, cursor: 'pointer' }}>
                        <input type="radio" name="hardware-acceleration" checked={status?.choice === choice.value} onChange={() => void choose(choice.value)} disabled={!status} style={{ marginTop: 2 }} />
                        <span>
                            <b>{choice.label}</b>
                            <span style={{ display: 'block', opacity: 0.65, marginTop: 2 }}>{choice.hint}</span>
                        </span>
                    </label>
                ))}
            </div>

            <div style={{ fontSize: 12, fontWeight: 600, marginTop: 6 }}>What DLWAY found</div>
            {error && <div style={{ fontSize: 12, color: 'var(--vscode-errorForeground)' }}>{error}</div>}
            {!status && !error && <div style={{ fontSize: 12, opacity: 0.65 }}>Checking…</div>}
            {status && (
                <div>
                    <div style={row}>
                        <span>Graphics card</span>
                        <span>{gpu ? `${gpu.name}${gpu.memoryTotalMb ? `, ${(gpu.memoryTotalMb / 1024).toFixed(1)} GB` : ''} · driver ${gpu.driver}${gpu.cuda ? ` · CUDA ${gpu.cuda}` : ''}` : 'No NVIDIA graphics card found'}</span>
                    </div>
                    <div style={row}>
                        <span>Project's PyTorch</span>
                        <span>
                            {status.python
                                ? status.python.torch
                                    ? `${status.python.torch}${status.python.cudaBuild ? ` (CUDA ${status.python.cudaBuild})` : ' (CPU build)'}${status.python.cudaAvailable ? ', sees the GPU' : ''}`
                                    : 'Not installed'
                                : root
                                  ? 'No Python set up for this project, or the folder is not trusted'
                                  : 'Open a project folder to check'}
                        </span>
                    </div>
                    <div style={row}>
                        <span>Training</span>
                        <span>{status.training}</span>
                    </div>
                    <div style={row}>
                        <span>Analytics</span>
                        <span>{status.analytics}</span>
                    </div>
                    <div style={row}>
                        <span>Inference</span>
                        <span>{status.inference}</span>
                    </div>
                    {status.advice && <p style={{ fontSize: 11, opacity: 0.8, marginTop: 8 }}>{status.advice}</p>}
                </div>
            )}
            <div>
                <button type="button" className="settings-button" onClick={() => void refresh()} disabled={checking}>
                    {checking ? 'Checking…' : 'Check again'}
                </button>
            </div>
        </div>
    );
};

export default HardwarePanel;
