// Settings → AI access: AI on this computer and cloud AI, each on or off, for the IDE's agent and the Studio alike.
// Also shown as a dialog when a message is sent while the chosen kind is off (AiAccessDialog). On a business
// installation cloud AI is locked off by the organisation's policy, so its switch is shown but cannot be turned on.
import React, { useEffect, useState } from 'react';
import { useStore } from '../../store';
import { AI_ACCESS_EVENT, AI_ACCESS_PROMPT_EVENT, getAiAccess, setAiAccess } from '../../application/ai/aiAccessService';
import { CLOUD_PROVIDERS, openOllamaSetup } from '../../application/onboarding/firstRun';
import { saveProviderKey } from '../../infrastructure/onboarding/setupRepository';
import type { EffectiveAiAccess } from '../../domain/ai/aiAccess';
import { SectionTitle, Toggle } from './panels';

const external = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

function useAiAccess(): EffectiveAiAccess {
    const [access, setAccess] = useState(getAiAccess);
    useEffect(() => {
        const update = () => setAccess(getAiAccess());
        window.addEventListener(AI_ACCESS_EVENT, update);
        return () => window.removeEventListener(AI_ACCESS_EVENT, update);
    }, []);
    return access;
}

/** The two switches, and what each needs next (a key for cloud AI, a model for local AI). */
export function AiAccessControls() {
    const access = useAiAccess();
    const [provider, setProvider] = useState(CLOUD_PROVIDERS[0].id);
    const [key, setKey] = useState('');
    const [note, setNote] = useState('');
    const chosen = CLOUD_PROVIDERS.find((p) => p.id === provider)!;

    const change = (next: { local: boolean; cloud: boolean }) => {
        setNote('');
        void setAiAccess(next);
    };

    const saveKey = async () => {
        if (!key.trim()) return setNote(`Paste your ${chosen.label} key first.`);
        try {
            await saveProviderKey(chosen.keyName, key.trim());
            setKey('');
            const st = useStore.getState() as unknown as { refreshAvailableModels?: (p?: string) => Promise<void> };
            await st.refreshAvailableModels?.();
            setNote(`Saved. Pick a ${chosen.label} model in the chat panel's model menu.`);
        } catch (error) {
            setNote(`The key was not saved: ${error instanceof Error ? error.message : String(error)}`);
        }
    };

    return (
        <div>
            <div className="settings-card">
                <div className="privacy-item">
                    <div style={{ flex: 1 }}>
                        <div className="settings-row-label">AI on this computer</div>
                        <div className="settings-row-description">Models that run on your own computer through Ollama. Your prompts and code stay on this computer.</div>
                    </div>
                    <Toggle checked={access.local} onChange={(v) => change({ local: v, cloud: access.cloud })} />
                </div>
                <div className="privacy-item">
                    <div style={{ flex: 1 }}>
                        <div className="settings-row-label">Cloud AI</div>
                        <div className="settings-row-description">
                            {access.cloudLocked
                                ? 'Turned off by your organization. Only models on this computer can be used.'
                                : 'Models from Anthropic, OpenAI, Google and others, with your own API key. Your prompts go to that provider.'}
                        </div>
                    </div>
                    {access.cloudLocked ? (
                        <span className="settings-row-description" style={{ whiteSpace: 'nowrap' }}>Managed</span>
                    ) : (
                        <Toggle checked={access.cloud} onChange={(v) => change({ local: access.local, cloud: v })} />
                    )}
                </div>
            </div>

            {!access.local && !access.cloud && (
                <p className="settings-section-subtitle">AI is off. DLWAY does not look for, start or use any model, and everything else works as usual.</p>
            )}

            {access.cloud && (
                <div className="settings-card">
                    <div className="settings-card-title">Add a cloud API key</div>
                    <div className="ollama-wizard-row">
                        <label className="ollama-wizard-label" htmlFor="ai-access-provider">Provider</label>
                        <select id="ai-access-provider" className="ollama-wizard-input" value={provider} onChange={(e) => setProvider(e.target.value)}>
                            {CLOUD_PROVIDERS.map((p) => (
                                <option key={p.id} value={p.id}>{p.label}</option>
                            ))}
                        </select>
                    </div>
                    <div className="ollama-wizard-row">
                        <label className="ollama-wizard-label" htmlFor="ai-access-key">
                            API key (<a href={chosen.keyUrl} onClick={(e) => (e.preventDefault(), external(chosen.keyUrl))}>get one</a>)
                        </label>
                        <input id="ai-access-key" className="ollama-wizard-input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
                    </div>
                    <div className="ollama-wizard-actions">
                        <button type="button" className="ollama-wizard-primary" onClick={() => void saveKey()}>Save key</button>
                    </div>
                    <p className="settings-row-description">Keys are kept in the system keychain. More providers are in Settings → Models &amp; API Keys.</p>
                </div>
            )}

            {access.local && (
                <div className="ollama-wizard-actions">
                    <button type="button" className="ollama-wizard-ghost" onClick={openOllamaSetup}>Set up a model on this computer…</button>
                </div>
            )}

            {note && <p className="settings-row-description" role="status">{note}</p>}
        </div>
    );
}

export function AiAccessPanel() {
    return (
        <div style={{ maxWidth: 680 }}>
            <SectionTitle>AI access</SectionTitle>
            <p className="settings-section-subtitle">Choose which AI DLWAY may use, for the agent, inline completion and the Studio. Change it whenever you like.</p>
            <AiAccessControls />
        </div>
    );
}

/** Opens when a message is sent while the AI it needs is off, so the choices are right there. */
export function AiAccessDialog() {
    const [open, setOpen] = useState(false);
    useEffect(() => {
        const show = () => setOpen(true);
        window.addEventListener(AI_ACCESS_PROMPT_EVENT, show);
        return () => window.removeEventListener(AI_ACCESS_PROMPT_EVENT, show);
    }, []);
    if (!open) return null;
    return (
        <div className="ollama-wizard-overlay" role="dialog" aria-modal="true" aria-labelledby="ai-access-title" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
            <div className="ollama-wizard-card">
                <header className="ollama-wizard-header">
                    <h2 id="ai-access-title">Turn on AI</h2>
                </header>
                <div className="ollama-wizard-body">
                    <p className="ollama-wizard-sub">Your message was not sent. Choose which AI DLWAY may use, then send it again.</p>
                    <AiAccessControls />
                    <div className="ollama-wizard-actions">
                        <button type="button" className="ollama-wizard-ghost" onClick={() => setOpen(false)}>Close</button>
                    </div>
                </div>
            </div>
        </div>
    );
}
