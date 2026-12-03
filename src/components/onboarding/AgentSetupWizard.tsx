import React, { useEffect, useState } from 'react';
import { invoke } from '../../tauri_bridge';
import { useStore } from '../../store';
import {
    getKeybindingLabel,
    getKeymapPreset,
    KEYMAP_PRESETS,
    setKeymapPreset,
    type KeymapPreset,
} from '../../application/keybindings/keybindingService';

const SETUP_KEY = 'agent.setup.done';

type Persona = 'dev' | 'workflow' | 'ml';

const PERSONAS: { id: Persona; title: string; desc: string; mode: string; modelHint: string }[] = [
    {
        id: 'dev',
        title: 'Software engineering',
        desc: 'Build features and fix bugs, with checks after every change.',
        mode: 'Harness',
        modelHint: 'For a local model, run `ollama pull gemma4:12b`: it codes well and fits in 16 GB of memory. For a cloud model, add your own API key in Settings.',
    },
    {
        id: 'workflow',
        title: 'Workflow automation',
        desc: 'Plan long tasks, research on the web and write reports.',
        mode: 'Agent',
        modelHint: 'Pick a local Ollama model, or a cloud model from your own API key.',
    },
    {
        id: 'ml',
        title: 'Machine learning',
        desc: 'Train PyTorch models on your GPU, with the agent helping in notebooks.',
        mode: 'Agent',
        modelHint: 'Pick a local Ollama model or a cloud one. The PyTorch ML Studio opens from the flame icon in the activity bar.',
    },
];

const AgentSetupWizard: React.FC = () => {
    const [open, setOpen] = useState(false);
    const [step, setStep] = useState<'persona' | 'keymap' | 'explain' | 'done'>('persona');
    const [persona, setPersona] = useState<Persona>('dev');
    const [keymap, setKeymap] = useState<KeymapPreset>(() => getKeymapPreset());
    const setAgentMode = useStore((s) => s.setAgentMode);

    useEffect(() => {
        try {
            if (localStorage.getItem(SETUP_KEY) === '1') return;
        } catch {
            return;
        }
        const t = window.setTimeout(() => setOpen(true), 800);
        return () => clearTimeout(t);
    }, []);

    const chosen = PERSONAS.find((p) => p.id === persona)!;

    const finish = async () => {
        setAgentMode(chosen.mode);
        await setKeymapPreset(keymap);
        try {
            localStorage.setItem(SETUP_KEY, '1');
            localStorage.setItem('agent.mode', chosen.mode);
        } catch { /* */ }
        await invoke('enterprise_audit_log', {
            action: 'onboarding.agent_setup',
            detail: { persona, mode: chosen.mode, keymap },
        }).catch(() => { });
        setStep('done');
        window.setTimeout(() => setOpen(false), 2400);
    };

    const dismiss = () => {
        try {
            localStorage.setItem(SETUP_KEY, '1');
        } catch { /* */ }
        setOpen(false);
    };

    if (!open) return null;

    return (
        <div className="ollama-wizard-overlay" role="dialog" aria-modal="true" aria-labelledby="agent-setup-title">
            <div className="ollama-wizard-card">
                <header className="ollama-wizard-header">
                    <span className="ollama-wizard-badge">Welcome to DLWAY</span>
                    <h2 id="agent-setup-title">Set up the agent</h2>
                    <p className="ollama-wizard-sub">
                        Two settings decide how the agent works: the <strong>mode</strong>, how much it may do on
                        its own, and the <strong>model</strong>, which language model answers. Both sit in the chat
                        bar, and you can change them at any time.
                    </p>
                </header>

                {step === 'persona' && (
                    <div className="ollama-wizard-body">
                        <p style={{ fontSize: 12, opacity: 0.75, marginBottom: 10 }}>What will you mostly use DLWAY for?</p>
                        <div className="ollama-wizard-models">
                            {PERSONAS.map((p) => (
                                <button
                                    key={p.id}
                                    type="button"
                                    className={`ollama-wizard-model${persona === p.id ? ' is-selected' : ''}`}
                                    onClick={() => setPersona(p.id)}
                                >
                                    <span className="ollama-wizard-model-name">{p.title}</span>
                                    <span className="ollama-wizard-model-desc">{p.desc}</span>
                                </button>
                            ))}
                        </div>
                        <div className="ollama-wizard-actions">
                            <button type="button" className="ollama-wizard-primary" onClick={() => setStep('keymap')}>
                                Continue
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={dismiss}>
                                Skip
                            </button>
                        </div>
                    </div>
                )}

                {step === 'keymap' && (
                    <div className="ollama-wizard-body">
                        <p style={{ fontSize: 12, opacity: 0.75, marginBottom: 10 }}>
                            Which shortcuts are you used to? Everything else follows VS Code either way, and you can switch later in Settings → Keyboard Shortcuts.
                        </p>
                        <div className="ollama-wizard-models">
                            {KEYMAP_PRESETS.map((k) => (
                                <button
                                    key={k.id}
                                    type="button"
                                    className={`ollama-wizard-model${keymap === k.id ? ' is-selected' : ''}`}
                                    onClick={() => setKeymap(k.id)}
                                >
                                    <span className="ollama-wizard-model-name">{k.label}{k.id === 'vscode' ? ' (default)' : ''}</span>
                                    <span className="ollama-wizard-model-desc">{k.description}</span>
                                </button>
                            ))}
                        </div>
                        <div className="ollama-wizard-actions">
                            <button type="button" className="ollama-wizard-primary" onClick={() => setStep('explain')}>
                                Continue
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={() => setStep('persona')}>
                                Back
                            </button>
                        </div>
                    </div>
                )}

                {step === 'explain' && (
                    <div className="ollama-wizard-body">
                        <ul className="ollama-wizard-list">
                            <li>
                                <strong>Mode: {chosen.mode}.</strong> The first button in the chat bar, for example Agent, Harness or Planning.
                            </li>
                            <li>
                                <strong>Model.</strong> The second button. Pick an Ollama model or one from your own API key.
                            </li>
                            <li>{chosen.modelHint}</li>
                            <li>
                                <strong>YOLO / AUTO.</strong> Lets the agent use its tools without asking first, for long unattended runs.
                            </li>
                        </ul>
                        <div className="ollama-wizard-actions">
                            <button type="button" className="ollama-wizard-primary" onClick={() => void finish()}>
                                Start with {chosen.mode}
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={() => setStep('keymap')}>
                                Back
                            </button>
                        </div>
                    </div>
                )}

                {step === 'done' && (
                    <div className="ollama-wizard-body ollama-wizard-center">
                        <p className="ollama-wizard-success">
                            ✓ Mode set to <strong>{chosen.mode}</strong>. Open the chat with <kbd>{getKeybindingLabel('agent.action.focusChat') ?? 'Ctrl+Alt+I'}</kbd>, pick a model and describe the task.
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
};

export default AgentSetupWizard;







