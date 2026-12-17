// The first-run setup (docs/native-port/15 item 8): look and keys, AI (local Ollama, a cloud key, or none), Python,
// Git, then New Project / Open Folder. Every step can be skipped; "DLWAY: Run First-Time Setup" opens it again.
import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../store';
import { applyColorTheme, getCurrentColorThemeId } from '../../application/theme/themeService';
import { getKeymapPreset, KEYMAP_PRESETS, setKeymapPreset, type KeymapPreset } from '../../application/keybindings/keybindingService';
import { pyenv, type PyEnvironment } from '../../infrastructure/pyenv/api';
import { FIRST_RUN_CLOSED_EVENT } from '../../application/onboarding/tour';
import { sendInstallPing, setSharingInstallCount } from '../../application/telemetry/installPing';
import { gitInfo, ollamaModels as listOllamaModels, ollamaRunning, saveProviderKey, type GitInfo } from '../../infrastructure/onboarding/setupRepository';
import { getAiAccess, setAiAccess } from '../../application/ai/aiAccessService';
import {
    CLOUD_PROVIDERS,
    FIRST_RUN_EVENT,
    markFirstRunDone,
    OLLAMA_SETUP_CLOSED_EVENT,
    openOllamaSetup,
    shouldShowFirstRun,
} from '../../application/onboarding/firstRun';

type Step = 'look' | 'ai' | 'python' | 'git' | 'start';
const STEPS: { id: Step; label: string }[] = [
    { id: 'look', label: 'Look' },
    { id: 'ai', label: 'AI' },
    { id: 'python', label: 'Python' },
    { id: 'git', label: 'Git' },
    { id: 'start', label: 'Start' },
];

type AiChoice = 'ollama' | 'cloud' | 'none';

const run = (id: string) => (window as any).executeCommand?.(id);
const external = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

const FirstRunSetup: React.FC = () => {
    const [open, setOpen] = useState(false);
    const [step, setStep] = useState<Step>('look');
    const [theme, setTheme] = useState(() => getCurrentColorThemeId());
    const [keymap, setKeymap] = useState<KeymapPreset>(() => getKeymapPreset());

    const [ollamaUp, setOllamaUp] = useState<boolean | null>(null);
    const [ollamaModels, setOllamaModels] = useState<string[]>([]);
    const [ollamaModel, setOllamaModel] = useState('');
    // Starts from what the person chose before; a business installation never offers cloud AI.
    const [access] = useState(getAiAccess);
    const [ai, setAi] = useState<AiChoice>(() => (access.local ? 'ollama' : access.cloud ? 'cloud' : 'none'));
    const [provider, setProvider] = useState(CLOUD_PROVIDERS[0].id);
    const [key, setKey] = useState('');
    const [share, setShare] = useState(true);
    const [aiNote, setAiNote] = useState('');

    const [pythons, setPythons] = useState<PyEnvironment[] | null>(null);
    const [git, setGit] = useState<GitInfo | null>(null);

    useEffect(() => {
        const show = () => {
            setStep('look');
            setOpen(true);
        };
        window.addEventListener(FIRST_RUN_EVENT, show);
        const timer = shouldShowFirstRun() ? window.setTimeout(show, 600) : undefined;
        return () => {
            window.removeEventListener(FIRST_RUN_EVENT, show);
            if (timer) clearTimeout(timer);
        };
    }, []);

    const checkOllama = useCallback(async () => {
        setOllamaUp(null);
        try {
            const up = await ollamaRunning();
            setOllamaUp(up);
            const models = up ? await listOllamaModels().catch(() => [] as string[]) : [];
            setOllamaModels(models);
            setOllamaModel((current) => current || models[0] || '');
            // With no local model and no Ollama, "no AI" is the honest starting choice.
            if (!up || models.length === 0) setAi((current) => (current === 'ollama' ? 'none' : current));
        } catch {
            setOllamaUp(false);
        }
    }, []);

    const checkPython = useCallback(async () => {
        setPythons(null);
        setPythons(await pyenv.environments(null).catch(() => []));
    }, []);

    const checkGit = useCallback(async () => {
        setGit(null);
        setGit(await gitInfo().catch((): GitInfo => ({ found: false })));
    }, []);

    useEffect(() => {
        // A model downloaded in the Ollama window shows up here.
        const recheck = () => void checkOllama().then(() => setAi('ollama'));
        if (!open) return;
        window.addEventListener(OLLAMA_SETUP_CLOSED_EVENT, recheck);
        return () => window.removeEventListener(OLLAMA_SETUP_CLOSED_EVENT, recheck);
    }, [open, checkOllama]);

    // Everything is looked up as soon as the setup opens (finding Python takes a few seconds), so the later steps
    // are usually ready when the person reaches them.
    useEffect(() => {
        if (!open) return;
        void checkPython();
        void checkGit();
    }, [open, checkPython, checkGit]);

    // Ollama is only looked for once the person picks a model on this computer: "no AI" means nothing is searched for.
    useEffect(() => {
        if (open && ai === 'ollama' && ollamaUp === null) void checkOllama();
    }, [open, ai, ollamaUp, checkOllama]);

    const close = () => {
        markFirstRunDone();
        // The choice was on the screen the whole time: it is recorded however the setup ends.
        setSharingInstallCount(share);
        void sendInstallPing();
        setOpen(false);
        window.dispatchEvent(new Event(FIRST_RUN_CLOSED_EVENT));
    };

    const chooseTheme = (id: string) => {
        setTheme(id);
        void applyColorTheme(id);
    };

    const applyAi = async (): Promise<boolean> => {
        setAiNote('');
        if (ai === 'none') {
            await setAiAccess({ local: false, cloud: false });
            return true;
        }
        if (ai === 'ollama') {
            if (!ollamaModel) {
                setAiNote('Pick a model, or download one first.');
                return false;
            }
            const store = useStore.getState() as any;
            store.setInferenceBackend?.('ollama');
            store.setOllamaServerMode?.('local');
            await store.syncOllamaEndpoint?.();
            store.setAgentModel?.(`Ollama|${ollamaModel}`);
            try {
                localStorage.setItem('inferenceBackend', 'ollama');
                localStorage.setItem('agentModel', `Ollama|${ollamaModel}`);
            } catch {
                /* the choice still holds for this session */
            }
            await setAiAccess({ local: true, cloud: false });
            void store.refreshAvailableModels?.('ollama');
            return true;
        }
        const chosen = CLOUD_PROVIDERS.find((p) => p.id === provider)!;
        if (!key.trim()) {
            setAiNote(`Paste your ${chosen.label} key, or choose another option.`);
            return false;
        }
        try {
            await saveProviderKey(chosen.keyName, key.trim());
        } catch (error) {
            setAiNote(`The key was not saved: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
        setKey('');
        await setAiAccess({ local: false, cloud: true });
        void (useStore.getState() as any).refreshAvailableModels?.(chosen.id);
        return true;
    };

    if (!open) return null;

    const index = STEPS.findIndex((s) => s.id === step);
    const next = () => setStep(STEPS[Math.min(index + 1, STEPS.length - 1)].id);
    const back = () => setStep(STEPS[Math.max(index - 1, 0)].id);
    const provider_ = CLOUD_PROVIDERS.find((p) => p.id === provider)!;

    return (
        <div className="ollama-wizard-overlay" role="dialog" aria-modal="true" aria-labelledby="first-run-title">
            <div className="ollama-wizard-card">
                <header className="ollama-wizard-header">
                    <span className="ollama-wizard-badge">Welcome to DLWAY</span>
                    <h2 id="first-run-title">Set up DLWAY</h2>
                    <div className="first-run-steps" aria-label="Steps">
                        {STEPS.map((s, i) => (
                            <button
                                key={s.id}
                                type="button"
                                className={`first-run-step${s.id === step ? ' is-current' : ''}${i < index ? ' is-done' : ''}`}
                                onClick={() => setStep(s.id)}
                                aria-current={s.id === step ? 'step' : undefined}
                            >
                                {i + 1}. {s.label}
                            </button>
                        ))}
                    </div>
                </header>

                {step === 'look' && (
                    <div className="ollama-wizard-body">
                        <div className="ollama-wizard-row">
                            <label className="ollama-wizard-label">Colour theme</label>
                            <div className="ollama-wizard-chips">
                                {[
                                    ['dlway-dark', 'DLWAY Dark'],
                                    ['dlway-light', 'DLWAY Light'],
                                ].map(([id, label]) => (
                                    <button key={id} type="button" className={`ollama-wizard-chip${theme === id ? ' is-active' : ''}`} onClick={() => chooseTheme(id)}>
                                        {label}
                                    </button>
                                ))}
                                <button type="button" className="ollama-wizard-chip" onClick={() => run('workbench.action.selectTheme')}>
                                    Other themes…
                                </button>
                            </div>
                        </div>
                        <div className="ollama-wizard-row">
                            <label className="ollama-wizard-label">Keyboard shortcuts</label>
                            <div className="ollama-wizard-models">
                                {KEYMAP_PRESETS.map((k) => (
                                    <button
                                        key={k.id}
                                        type="button"
                                        className={`ollama-wizard-model${keymap === k.id ? ' is-selected' : ''}`}
                                        onClick={() => {
                                            setKeymap(k.id);
                                            void setKeymapPreset(k.id);
                                        }}
                                    >
                                        <span className="ollama-wizard-model-name">
                                            {k.label}
                                            {k.id === 'vscode' ? ' (default)' : ''}
                                        </span>
                                        <span className="ollama-wizard-model-desc">{k.description}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="ollama-wizard-actions">
                            <button type="button" className="ollama-wizard-primary" onClick={next}>
                                Continue
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={close}>
                                Skip setup
                            </button>
                        </div>
                    </div>
                )}

                {step === 'ai' && (
                    <div className="ollama-wizard-body">
                        <p className="ollama-wizard-sub">
                            The same choice serves the IDE's agent and the Studio's AI features. You can change it at any time in Settings → AI access.{access.cloudLocked ? ' Cloud AI is turned off by your organization.' : ''}
                        </p>
                        <div className="ollama-wizard-models">
                            <button type="button" className={`ollama-wizard-model${ai === 'ollama' ? ' is-selected' : ''}`} onClick={() => setAi('ollama')}>
                                <span className="ollama-wizard-model-name">A model on this computer (Ollama)</span>
                                <span className="ollama-wizard-model-desc">
                                    {ollamaUp === null
                                        ? 'Looking for Ollama…'
                                        : ollamaUp
                                          ? ollamaModels.length
                                              ? `Ollama is running with ${ollamaModels.length} model${ollamaModels.length === 1 ? '' : 's'}.`
                                              : 'Ollama is running, with no model yet.'
                                          : 'Ollama is not running on this computer.'}
                                </span>
                            </button>
                            {!access.cloudLocked && (
                                <button type="button" className={`ollama-wizard-model${ai === 'cloud' ? ' is-selected' : ''}`} onClick={() => setAi('cloud')}>
                                    <span className="ollama-wizard-model-name">A cloud model with your own key</span>
                                    <span className="ollama-wizard-model-desc">Anthropic, OpenAI, Google and others. The key stays in the system keychain.</span>
                                </button>
                            )}
                            <button type="button" className={`ollama-wizard-model${ai === 'none' ? ' is-selected' : ''}`} onClick={() => setAi('none')}>
                                <span className="ollama-wizard-model-name">No AI for now</span>
                                <span className="ollama-wizard-model-desc">The editor, Python, notebooks and the Studio's data tools all work without it.</span>
                            </button>
                        </div>

                        {ai === 'ollama' && ollamaUp === false && (
                            <div className="ollama-wizard-warn">
                                Install Ollama from{' '}
                                <a href="https://ollama.com/download" onClick={(e) => (e.preventDefault(), external('https://ollama.com/download'))}>
                                    ollama.com
                                </a>
                                , start it, and press Check again.
                            </div>
                        )}
                        {ai === 'ollama' && ollamaUp && ollamaModels.length > 0 && (
                            <div className="ollama-wizard-row">
                                <label className="ollama-wizard-label" htmlFor="first-run-model">
                                    Model
                                </label>
                                <select id="first-run-model" className="ollama-wizard-input" value={ollamaModel} onChange={(e) => setOllamaModel(e.target.value)}>
                                    {ollamaModels.map((m) => (
                                        <option key={m} value={m}>
                                            {m}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}
                        {ai === 'cloud' && (
                            <>
                                <div className="ollama-wizard-row">
                                    <label className="ollama-wizard-label" htmlFor="first-run-provider">
                                        Provider
                                    </label>
                                    <select id="first-run-provider" className="ollama-wizard-input" value={provider} onChange={(e) => setProvider(e.target.value)}>
                                        {CLOUD_PROVIDERS.map((p) => (
                                            <option key={p.id} value={p.id}>
                                                {p.label}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <div className="ollama-wizard-row">
                                    <label className="ollama-wizard-label" htmlFor="first-run-key">
                                        API key (
                                        <a href={provider_.keyUrl} onClick={(e) => (e.preventDefault(), external(provider_.keyUrl))}>
                                            get one
                                        </a>
                                        )
                                    </label>
                                    <input id="first-run-key" className="ollama-wizard-input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
                                </div>
                            </>
                        )}
                        {aiNote && <p className="ollama-wizard-error">{aiNote}</p>}
                        <div className="ollama-wizard-actions">
                            <button type="button" className="ollama-wizard-primary" onClick={() => void applyAi().then((ok) => ok && next())}>
                                Continue
                            </button>
                            {ai === 'ollama' && (
                                <>
                                    <button type="button" className="ollama-wizard-ghost" onClick={() => void checkOllama()}>
                                        Check again
                                    </button>
                                    {ollamaUp && (
                                        <button type="button" className="ollama-wizard-ghost" onClick={openOllamaSetup}>
                                            Download a model…
                                        </button>
                                    )}
                                </>
                            )}
                            <button type="button" className="ollama-wizard-ghost" onClick={back}>
                                Back
                            </button>
                        </div>
                    </div>
                )}

                {step === 'python' && (
                    <div className="ollama-wizard-body">
                        {pythons === null ? (
                            <div className="ollama-wizard-center">
                                <div className="ollama-wizard-spinner" aria-hidden />
                                <p>Looking for Python on this computer…</p>
                            </div>
                        ) : pythons.length > 0 ? (
                            <>
                                <p className="ollama-wizard-sub">
                                    Found {pythons.length} Python environment{pythons.length === 1 ? '' : 's'}. Each project picks its own in the Python view; DLWAY can also make a
                                    new one for a project, with the packages it needs.
                                </p>
                                <ul className="ollama-wizard-list">
                                    {pythons.slice(0, 6).map((env) => (
                                        <li key={env.id}>
                                            <strong>{env.name || env.kind}</strong> {env.version && `· Python ${env.version}`} <span style={{ opacity: 0.6 }}>· {env.prefix}</span>
                                        </li>
                                    ))}
                                </ul>
                            </>
                        ) : (
                            <p className="ollama-wizard-sub">
                                No Python was found. That is fine: when a project needs Python, DLWAY downloads it and makes an environment for that project (Python view →
                                Create). Nothing is installed into your system.
                            </p>
                        )}
                        <div className="ollama-wizard-actions">
                            <button type="button" className="ollama-wizard-primary" onClick={next}>
                                Continue
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={() => void checkPython()}>
                                Look again
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={back}>
                                Back
                            </button>
                        </div>
                    </div>
                )}

                {step === 'git' && (
                    <div className="ollama-wizard-body">
                        {git === null ? (
                            <div className="ollama-wizard-center">
                                <div className="ollama-wizard-spinner" aria-hidden />
                                <p>Looking for Git…</p>
                            </div>
                        ) : git.found ? (
                            <p className="ollama-wizard-sub">
                                ✓ Git {git.version ?? ''} {git.own ? "(DLWAY's own copy)" : ''} is ready for Source Control and checkpoints.
                                <br />
                                <span style={{ opacity: 0.6 }}>{git.path}</span>
                            </p>
                        ) : (
                            <div className="ollama-wizard-warn">
                                Git is not installed.{' '}
                                {git.downloading ? 'DLWAY is downloading its own copy in the background; press Check again in a minute, or ' : ''}
                                install{' '}
                                <a href="https://git-scm.com/downloads" onClick={(e) => (e.preventDefault(), external('https://git-scm.com/downloads'))}>
                                    Git
                                </a>{' '}
                                yourself. Everything except Source Control works without it.
                            </div>
                        )}
                        <div className="ollama-wizard-actions">
                            <button type="button" className="ollama-wizard-primary" onClick={next}>
                                Continue
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={() => void checkGit()}>
                                Check again
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={back}>
                                Back
                            </button>
                        </div>
                    </div>
                )}

                {step === 'start' && (
                    <div className="ollama-wizard-body">
                        <p className="ollama-wizard-sub">All set. Start with a project, or open a folder you already have.</p>
                        <div className="ollama-wizard-actions">
                            <button
                                type="button"
                                className="ollama-wizard-primary"
                                onClick={() => {
                                    close();
                                    run('dlway.project.new');
                                }}
                            >
                                New Project…
                            </button>
                            <button
                                type="button"
                                className="ollama-wizard-ghost"
                                onClick={() => {
                                    close();
                                    run('explorer.openFolder');
                                }}
                            >
                                Open Folder…
                            </button>
                            <button type="button" className="ollama-wizard-ghost" onClick={close}>
                                Close
                            </button>
                        </div>
                        <p className="ollama-wizard-sub" style={{ marginTop: 12 }}>
                            Run this setup again from the Command Palette: <em>DLWAY: Run First-Time Setup</em>.
                        </p>
                    </div>
                )}
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 4px 0', fontSize: 11, opacity: 0.75 }}>
                    <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
                    <span>Share an anonymous install count: the version, system and package type with a random id. Nothing about your files or projects. You can change this under Help → Check for Updates.</span>
                </label>
            </div>
        </div>
    );
};

export default FirstRunSetup;
