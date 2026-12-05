// Settings → DLWAY Studio → Data Sources and Data (docs/native-port/14 step 3, docs/mvs/modules/21-settings.md §2).
// The same keys the Studio's Data Hub dialogs save: what is entered here works there without entering it again.
import React, { useCallback, useEffect, useState } from 'react';
import {
    dataSaver,
    huggingFaceState,
    inferenceRuntime,
    installInferenceRuntime,
    kaggleState,
    removeHuggingFace,
    removeKaggle,
    saveHuggingFace,
    saveKaggle,
    secretBackend,
    setDataSaver,
    type AccountState,
    type InferenceRuntime,
} from '../../infrastructure/studio/studioAccounts';
import {
    edaMode,
    setEdaMode,
    setStudioAiFeature,
    studioAiDependencies,
    studioAiOff,
    type EdaMode,
    type StudioAiFeature,
} from '../../infrastructure/studio/studioPreferences';

const title: React.CSSProperties = { fontSize: 13, fontWeight: 600 };
const note: React.CSSProperties = { fontSize: 11, opacity: 0.65, margin: 0 };
const input: React.CSSProperties = {
    flex: 1,
    minWidth: 0,
    padding: '4px 6px',
    fontSize: 12,
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, var(--vscode-panel-border))',
};

const external = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

const Saved: React.FC<{ state: AccountState | null; onRemove: () => void }> = ({ state, onRemove }) =>
    state?.saved ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <span>
                ✓ Saved in the system keychain{state.user ? ` for ${state.user}` : ''}
                {state.updatedAt ? ` · ${new Date(state.updatedAt).toLocaleDateString()}` : ''}
            </span>
            <button type="button" className="settings-button" onClick={onRemove}>
                Remove
            </button>
        </div>
    ) : null;

export const StudioDataSourcesPanel: React.FC = () => {
    const [kaggle, setKaggle] = useState<AccountState | null>(null);
    const [hf, setHf] = useState<AccountState | null>(null);
    const [kaggleUser, setKaggleUser] = useState('');
    const [kaggleKey, setKaggleKey] = useState('');
    const [hfToken, setHfToken] = useState('');
    const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
    const [backend, setBackend] = useState<'keychain' | 'file'>('keychain');
    useEffect(() => void secretBackend().then(setBackend), []);

    const refresh = useCallback(async () => {
        setKaggle(await kaggleState());
        setHf(await huggingFaceState());
    }, []);
    useEffect(() => void refresh(), [refresh]);

    const run = async (work: () => Promise<void>, done: string) => {
        try {
            await work();
            setMessage({ text: done });
        } catch (error) {
            setMessage({ text: error instanceof Error ? error.message : String(error), error: true });
        }
        void refresh();
    };

    return (
        <div style={{ maxWidth: 680, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={title}>Data Sources</div>
            <p style={note}>
                Accounts the Studio's Data Hub imports from. Keys are kept in the system keychain and added to requests by DLWAY itself: the Studio's pages never
                see them. Database connections are set up in the Data Hub (Connections).
            </p>
            {backend === 'file' && (
                <p style={{ ...note, opacity: 0.9 }}>
                    No keychain service (GNOME Keyring, KWallet) is running on this computer, so keys are kept in <code>~/.dlway/secrets.json</code>, which only your user
                    account can read.
                </p>
            )}

            <div style={{ ...title, fontSize: 12 }}>Kaggle</div>
            <Saved state={kaggle} onRemove={() => void run(removeKaggle, 'Kaggle key removed.')} />
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                        await saveKaggle(kaggleKey, kaggleUser || null);
                        setKaggleKey('');
                    }, 'Kaggle key saved.');
                }}
                style={{ display: 'flex', gap: 6 }}
            >
                <input aria-label="Kaggle username" placeholder="Username (for a legacy key)" value={kaggleUser} onChange={(e) => setKaggleUser(e.target.value)} style={{ ...input, flex: '0 0 180px' }} />
                <input aria-label="Kaggle API key" type="password" autoComplete="off" placeholder={kaggle?.saved ? 'Replace the key' : 'API token (KGAT_…) or legacy key'} value={kaggleKey} onChange={(e) => setKaggleKey(e.target.value)} style={input} />
                <button type="submit" className="settings-button" disabled={!kaggleKey.trim()}>
                    Save
                </button>
            </form>
            <p style={note}>
                Create one under{' '}
                <a href="https://www.kaggle.com/settings" onClick={(e) => (e.preventDefault(), external('https://www.kaggle.com/settings'))}>
                    Kaggle → Settings → API
                </a>
                .
            </p>

            <div style={{ ...title, fontSize: 12 }}>Hugging Face</div>
            <Saved state={hf} onRemove={() => void run(removeHuggingFace, 'Hugging Face token removed.')} />
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                        await saveHuggingFace(hfToken);
                        setHfToken('');
                    }, 'Hugging Face token saved.');
                }}
                style={{ display: 'flex', gap: 6 }}
            >
                <input aria-label="Hugging Face token" type="password" autoComplete="off" placeholder={hf?.saved ? 'Replace the token' : 'Access token (hf_…), read access is enough'} value={hfToken} onChange={(e) => setHfToken(e.target.value)} style={input} />
                <button type="submit" className="settings-button" disabled={!hfToken.trim()}>
                    Save
                </button>
            </form>
            <p style={note}>
                Needed only for private and gated datasets and models. Create one under{' '}
                <a href="https://huggingface.co/settings/tokens" onClick={(e) => (e.preventDefault(), external('https://huggingface.co/settings/tokens'))}>
                    Hugging Face → Settings → Access Tokens
                </a>
                .
            </p>
            {message && <div style={{ fontSize: 12, color: message.error ? 'var(--vscode-errorForeground)' : undefined }}>{message.text}</div>}
        </div>
    );
};

export const StudioDataPanel: React.FC = () => {
    const [saver, setSaver] = useState<boolean | null>(() => dataSaver());
    const [eda, setEda] = useState<EdaMode>(() => edaMode());
    const [runtime, setRuntime] = useState<InferenceRuntime | null>(null);
    const [installing, setInstalling] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        void inferenceRuntime().then(setRuntime, (e) => setError(String(e)));
    }, []);

    const choose = (value: boolean | null) => {
        setDataSaver(value);
        setSaver(value);
    };

    return (
        <div style={{ maxWidth: 680, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={title}>Data</div>
            <div style={{ ...title, fontSize: 12 }}>Data saver</div>
            <p style={note}>Holds back large downloads (dataset previews, models) on a metered or slow connection. The Studio's Data Hub follows this choice.</p>
            <div role="radiogroup" aria-label="Data saver" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {(
                    [
                        [null, 'Follow the connection', 'On when Windows or the network says the connection is metered or slow (the default).'],
                        [true, 'Always on', 'Ask before every large download.'],
                        [false, 'Always off', 'Download what the Studio needs without asking.'],
                    ] as const
                ).map(([value, label, hint]) => (
                    <label key={label} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, cursor: 'pointer' }}>
                        <input type="radio" name="data-saver" checked={saver === value} onChange={() => choose(value)} style={{ marginTop: 2 }} />
                        <span>
                            <b>{label}</b>
                            <span style={{ display: 'block', opacity: 0.65, marginTop: 2 }}>{hint}</span>
                        </span>
                    </label>
                ))}
            </div>

            <div style={{ ...title, fontSize: 12, marginTop: 6 }}>Data Hub overview</div>
            <p style={note}>How much the Data Hub works out by itself when a dataset is opened.</p>
            <div role="radiogroup" aria-label="Data Hub overview" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {(
                    [
                        ['off', 'Off', 'Just the table, no analysis.'],
                        ['quick', 'Quick', 'Small charts and the main statistics for each column (the default).'],
                        ['complete', 'Complete', 'All statistics and larger charts for each column, worked out over the whole file.'],
                    ] as const
                ).map(([value, label, hint]) => (
                    <label key={value} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, cursor: 'pointer' }}>
                        <input
                            type="radio"
                            name="eda-mode"
                            checked={eda === value}
                            onChange={() => {
                                setEdaMode(value);
                                setEda(value);
                            }}
                            style={{ marginTop: 2 }}
                        />
                        <span>
                            <b>{label}</b>
                            <span style={{ display: 'block', opacity: 0.65, marginTop: 2 }}>{hint}</span>
                        </span>
                    </label>
                ))}
            </div>

            <div style={{ ...title, fontSize: 12, marginTop: 6 }}>Running models on this computer</div>
            <p style={note}>
                Scoring tables with ONNX models and making text embeddings run natively through ONNX Runtime, on the graphics card (DirectML) when there is one.
                DLWAY downloads it the first time it is needed (about 25 MB); it can also be fetched now.
            </p>
            {error && <div style={{ fontSize: 12, color: 'var(--vscode-errorForeground)' }}>{error}</div>}
            {runtime && (
                <div style={{ fontSize: 12 }}>
                    {!runtime.available
                        ? 'Not available on this computer yet.'
                        : runtime.installed
                          ? `✓ ONNX Runtime ${runtime.version} (${runtime.kind}) is installed${runtime.loaded ? ' and in use' : ''}.`
                          : `ONNX Runtime ${runtime.version} (${runtime.kind}) is not downloaded yet.`}
                </div>
            )}
            {runtime?.available && !runtime.installed && (
                <div>
                    <button
                        type="button"
                        className="settings-button"
                        disabled={installing}
                        onClick={() => {
                            setInstalling(true);
                            setError(null);
                            installInferenceRuntime()
                                .then(setRuntime, (e) => setError(String(e)))
                                .finally(() => setInstalling(false));
                        }}
                    >
                        {installing ? 'Downloading…' : 'Download now'}
                    </button>
                </div>
            )}
        </div>
    );
};

const AI_ROWS: { feature: StudioAiFeature; label: string; hint: string }[] = [
    { feature: 'all', label: 'All Studio AI', hint: 'Every AI feature in the Studio. Everything else in the Studio works without it.' },
    { feature: 'model', label: 'Language model', hint: 'Requests to the AI model set up for the Studio. The features below that need a model stop with it.' },
    { feature: 'globalAgent', label: 'Studio Agent', hint: 'Plans and carries out approved work across the Studio.' },
    { feature: 'copilot', label: 'Copilot', hint: 'The coding chat and coding agent in the Studio.' },
    { feature: 'research', label: 'Research', hint: 'Paper analysis, evidence and reproduction. What it made before stays.' },
    { feature: 'inline', label: 'Inline completions', hint: "Suggestions while typing in the Studio's editors. Needs Copilot." },
    { feature: 'assist', label: 'Local assistants', hint: "The question box and other assistants that work from rules on this computer; they don't use a model." },
];

const FEATURE_NAMES = Object.fromEntries(AI_ROWS.map((row) => [row.feature, row.label])) as Record<StudioAiFeature, string>;

export const StudioAiPanel: React.FC = () => {
    const [off, setOff] = useState<StudioAiFeature[]>(() => studioAiOff());
    const toggle = (feature: StudioAiFeature, on: boolean) => {
        setStudioAiFeature(feature, on);
        setOff(studioAiOff());
    };
    return (
        <div style={{ maxWidth: 680, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={title}>Studio AI</div>
            <p style={note}>
                Which of the Studio's AI features may run. Turning one off stops any request it has under way. This is the Studio's own AI (Data Hub, Model Builder,
                Research); the IDE's chat and agent are set up under Agent.
            </p>
            {AI_ROWS.map((row) => {
                const blockedBy = studioAiDependencies(row.feature).find((f) => f !== row.feature && off.includes(f));
                const on = !off.includes(row.feature);
                return (
                    <label key={row.feature} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, cursor: 'pointer' }}>
                        <input type="checkbox" aria-label={row.label} checked={on} onChange={(e) => toggle(row.feature, e.target.checked)} style={{ marginTop: 2 }} />
                        <span>
                            <b>{row.label}</b>
                            <span style={{ display: 'block', opacity: 0.65, marginTop: 2 }}>{row.hint}</span>
                            {on && blockedBy && <span style={{ display: 'block', opacity: 0.8, marginTop: 2 }}>Not available while {FEATURE_NAMES[blockedBy]} is off.</span>}
                        </span>
                    </label>
                );
            })}
        </div>
    );
};
