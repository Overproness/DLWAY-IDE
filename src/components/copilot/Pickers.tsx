// Composer flyouts: run profile (mode + behavior), model, voice, and "add".
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import { AUTONOMY_LABEL, CHAT_MODES, type ModeAutonomy } from '../../domain/chat/chatModes';
import { isActiveModel, modelValue } from '../../domain/chat/chatFormat';
import { setBackendYoloMode } from '../../infrastructure/chat/chatPanelGateway';
import { VOICE_PRESETS } from '../../application/chat/chatVoice';
import { Flyout, Icon, Switch } from './primitives';

interface FlyoutBase {
    open: boolean;
    onClose: () => void;
    anchorRef: React.RefObject<HTMLElement | null>;
    /** Composer box: flyouts open above it rather than over the text. */
    edgeRef?: React.RefObject<HTMLElement | null>;
}

/* ── Run profile ─────────────────────────────────────────────────────────── */

const ToggleRow: React.FC<{ icon: string; label: string; hint: string; on: boolean; onToggle: () => void; disabled?: boolean; children?: React.ReactNode }> = ({ icon, label, hint, on, onToggle, disabled, children }) => (
    <button type="button" role="menuitemcheckbox" aria-checked={on} className="cx-item" onClick={onToggle} disabled={disabled}>
        <Icon name={icon} />
        <span className="cx-item-text">
            <span>{label}</span>
            <span className="cx-item-sub">{hint}</span>
        </span>
        {children}
        <Switch on={on} />
    </button>
);

const GROUPS: { autonomy: ModeAutonomy[]; title: string }[] = [
    { autonomy: ['autonomous', 'maximum'], title: 'Acts on its own' },
    { autonomy: ['read-only'], title: 'Read-only' },
];

export const RunProfileFlyout: React.FC<FlyoutBase> = ({ open, onClose, anchorRef, edgeRef }) => {
    const mode = useStore((s) => s.agentMode);
    const customModes = useStore((s) => s.customModes);
    const isPlanMode = useStore((s) => s.isPlanMode);
    const yolo = useStore((s) => s.isYoloMode);
    const continuous = useStore((s) => s.isContinuousMode);
    const autoAccept = useStore((s) => s.autoAcceptChanges);
    const liveEdits = useStore((s) => s.isCascadeWriteMode);
    const specMode = useStore((s) => s.isSpecModeActive);
    const plannerEnabled = useStore((s) => s.plannerEnabled);
    const serverMode = useStore((s) => s.ollamaServerMode);
    const reasoning = useStore((s) => s.isReasoningEnabled);
    const effort = useStore((s) => s.currentReasoningEffort);
    const st = useStore.getState;

    const pick = (id: string) => { st().setAgentMode(id); onClose(); };

    return (
        <Flyout open={open} onClose={onClose} anchorRef={anchorRef} edgeRef={edgeRef} placement="above-start" width={320} role="menu" label="Mode and run behavior">
            <div className="cx-flyout-scroll">
                {GROUPS.map((g) => (
                    <React.Fragment key={g.title}>
                        <div className="cx-flyout-group cx-section-label">{g.title}</div>
                        {CHAT_MODES.filter((m) => g.autonomy.includes(m.autonomy)).map((m) => {
                            const selected = (mode || 'Harness').toLowerCase() === m.id.toLowerCase();
                            return (
                                <button key={m.id} type="button" role="menuitemradio" aria-checked={selected} className={`cx-item${selected ? ' is-selected' : ''}`} onClick={() => pick(m.id)}>
                                    <Icon name={m.icon} />
                                    <span className="cx-item-text">
                                        <span>{m.label}{m.autonomy === 'maximum' && <span className="cx-pill-flag"> · {AUTONOMY_LABEL.maximum.toUpperCase()}</span>}</span>
                                        <span className="cx-item-sub">{m.description}</span>
                                    </span>
                                    {selected && <Icon name="check" className="cx-item-check" />}
                                </button>
                            );
                        })}
                    </React.Fragment>
                ))}
                {customModes.length > 0 && (
                    <>
                        <div className="cx-flyout-group cx-section-label">Custom</div>
                        {customModes.map((c) => {
                            const id = `custom:${c.id}`;
                            const selected = mode === id;
                            return (
                                <button key={c.id} type="button" role="menuitemradio" aria-checked={selected} className={`cx-item${selected ? ' is-selected' : ''}`} onClick={() => pick(id)}>
                                    <Icon name="person" />
                                    <span className="cx-item-text">
                                        <span>{c.label}</span>
                                        <span className="cx-item-sub">{c.readOnly ? 'Read-only persona' : 'Custom persona'}{c.model ? ` · ${c.model.split('|').pop()}` : ''}</span>
                                    </span>
                                    {selected && <Icon name="check" className="cx-item-check" />}
                                </button>
                            );
                        })}
                    </>
                )}

                <div className="cx-flyout-sep" />
                <div className="cx-flyout-group cx-section-label">Run behavior</div>
                <ToggleRow icon="list-ordered" label="Plan first" hint="Show a task plan and wait for approval" on={isPlanMode} onToggle={() => st().togglePlanMode()} />
                <ToggleRow icon="unlock" label="Auto-approve tools" hint="Run commands and edits without asking (YOLO)" on={yolo} onToggle={() => { st().setYoloMode(!yolo); void setBackendYoloMode(!yolo); }} />
                <ToggleRow icon="sync" label="Keep going" hint="Loop on the next prompt until the work is done" on={continuous} onToggle={() => st().setContinuousMode(!continuous)} />
                <ToggleRow icon="check-all" label="Auto-accept edits" hint="Apply proposed diffs without review" on={autoAccept} onToggle={() => st().setAutoAcceptChanges(!autoAccept)} />
                <ToggleRow icon="pulse" label="Live edits" hint="Stream edits straight into open editors" on={liveEdits} onToggle={() => st().toggleCascadeWriteMode()} />
                <ToggleRow icon="book" label="Spec mode" hint="Send prompts to Studio → Specs instead" on={specMode} onToggle={() => st().setSpecModeActive(!specMode)} />
                <ToggleRow
                    icon="layers"
                    label="Hybrid planner"
                    hint={serverMode === 'local' ? 'Needs a cloud model — unavailable on local Ollama' : 'A stronger model plans, this one executes'}
                    on={plannerEnabled}
                    disabled={serverMode === 'local' && !plannerEnabled}
                    onToggle={() => st().setPlannerEnabled(!plannerEnabled)}
                />
                <ToggleRow icon="lightbulb" label="Extended reasoning" hint="Let the model think before answering" on={reasoning} onToggle={() => st().setReasoningEnabled(!reasoning)} />
                {reasoning && (
                    <div className="cx-item" style={{ cursor: 'default' }}>
                        <span style={{ width: 14 }} />
                        <span className="cx-item-text"><span className="cx-item-sub">Reasoning effort</span></span>
                        <span className="cx-segmented" role="radiogroup" aria-label="Reasoning effort">
                            {['low', 'medium', 'high'].map((e) => (
                                <button key={e} type="button" role="radio" aria-checked={effort === e} className={effort === e ? 'is-active' : ''} onClick={() => st().setReasoningEffort(e)}>{e}</button>
                            ))}
                        </span>
                    </div>
                )}
            </div>
        </Flyout>
    );
};

/* ── Model ───────────────────────────────────────────────────────────────── */

export const ModelFlyout: React.FC<FlyoutBase> = ({ open, onClose, anchorRef, edgeRef }) => {
    const models = useStore((s) => s.availableModels);
    const current = useStore((s) => s.agentModel);
    const [query, setQuery] = useState('');
    const [refreshing, setRefreshing] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!open) return;
        setQuery('');
        setTimeout(() => inputRef.current?.focus(), 0);
        if (!useStore.getState().availableModels.length) void useStore.getState().refreshAvailableModels();
    }, [open]);

    const groups = useMemo(() => {
        const q = query.trim().toLowerCase();
        const by: Record<string, any[]> = {};
        for (const m of models as any[]) {
            if (q && !String(m.id).toLowerCase().includes(q) && !String(m.provider).toLowerCase().includes(q)) continue;
            const p = m.provider || 'other';
            (by[p] ||= []).push(m);
        }
        return Object.entries(by);
    }, [models, query]);

    const refresh = async () => {
        setRefreshing(true);
        try { await useStore.getState().refreshAvailableModels(); } finally { setRefreshing(false); }
    };

    return (
        <Flyout open={open} onClose={onClose} anchorRef={anchorRef} edgeRef={edgeRef} placement="above-start" width={300} role="dialog" label="Choose model">
            <div className="cx-flyout-search">
                <input
                    ref={inputRef}
                    type="text"
                    value={query}
                    placeholder="Search models"
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                            const first = groups[0]?.[1]?.[0];
                            if (first) { useStore.getState().setAgentModel(modelValue(first)); onClose(); }
                        }
                        if (e.key === 'Escape') onClose();
                    }}
                />
            </div>
            <div className="cx-flyout-scroll" role="listbox" aria-label="Models">
                {!models.length && <div className="cx-flyout-empty">{refreshing ? 'Loading models…' : 'No models found. Check a provider in settings.'}</div>}
                {models.length > 0 && !groups.length && <div className="cx-flyout-empty">No models match “{query}”.</div>}
                {groups.map(([provider, list]) => (
                    <React.Fragment key={provider}>
                        <div className="cx-flyout-group cx-section-label">{provider}</div>
                        {list.map((m: any) => {
                            const active = isActiveModel(current, m);
                            return (
                                <button key={`${provider}:${m.id}`} type="button" role="option" aria-selected={active} className={`cx-item${active ? ' is-selected' : ''}`}
                                    onClick={() => { useStore.getState().setAgentModel(modelValue(m)); onClose(); }}>
                                    <span className="cx-item-text"><span className="cx-ellipsis">{m.id}</span></span>
                                    {active && <Icon name="check" className="cx-item-check" />}
                                </button>
                            );
                        })}
                    </React.Fragment>
                ))}
            </div>
            <div className="cx-flyout-foot">
                <button type="button" className="cx-btn is-quiet" onClick={() => void refresh()} disabled={refreshing}>
                    <Icon name={refreshing ? 'loading' : 'refresh'} spin={refreshing} />Refresh
                </button>
                <span className="cx-grow" />
                <button type="button" className="cx-btn is-quiet" onClick={() => { useStore.getState().openSettings('models'); onClose(); }}>
                    <Icon name="gear" />Providers
                </button>
            </div>
        </Flyout>
    );
};

/* ── Voice ───────────────────────────────────────────────────────────────── */

export const VoiceFlyout: React.FC<FlyoutBase & {
    readAloud: boolean;
    setReadAloud: (v: boolean) => void;
    preset: string;
    setPreset: (v: string) => void;
    speaking: boolean;
    onStopSpeaking: () => void;
}> = ({ open, onClose, anchorRef, edgeRef, readAloud, setReadAloud, preset, setPreset, speaking, onStopSpeaking }) => (
    <Flyout open={open} onClose={onClose} anchorRef={anchorRef} edgeRef={edgeRef} placement="above-end" width={240} role="menu" label="Voice">
        <div className="cx-flyout-scroll">
            <ToggleRow icon="unmute" label="Read replies aloud" hint="Speak each answer when it finishes" on={readAloud} onToggle={() => setReadAloud(!readAloud)} />
            {speaking && (
                <button type="button" className="cx-item" onClick={onStopSpeaking}><Icon name="debug-stop" />Stop speaking</button>
            )}
            <div className="cx-flyout-sep" />
            <div className="cx-flyout-group cx-section-label">Voice</div>
            {VOICE_PRESETS.map((v) => (
                <button key={v} type="button" role="menuitemradio" aria-checked={preset === v} className={`cx-item${preset === v ? ' is-selected' : ''}`} onClick={() => setPreset(v)}>
                    <span className="cx-item-text"><span style={{ textTransform: 'capitalize' }}>{v}</span></span>
                    {preset === v && <Icon name="check" className="cx-item-check" />}
                </button>
            ))}
        </div>
    </Flyout>
);

/* ── Add ─────────────────────────────────────────────────────────────────── */

export const AddFlyout: React.FC<FlyoutBase & {
    onAttach: () => void;
    onCapture: () => void;
    onInsert: (text: string) => void;
    onBackground: () => void;
    canBackground: boolean;
}> = ({ open, onClose, anchorRef, edgeRef, onAttach, onCapture, onInsert, onBackground, canBackground }) => {
    const run = (fn: () => void) => () => { onClose(); fn(); };
    return (
        <Flyout open={open} onClose={onClose} anchorRef={anchorRef} edgeRef={edgeRef} placement="above-start" width={250} role="menu" label="Add to message">
            <div className="cx-flyout-scroll">
                <button type="button" role="menuitem" className="cx-item" onClick={run(onAttach)}><Icon name="file-add" /><span className="cx-item-text">Files…</span></button>
                <button type="button" role="menuitem" className="cx-item" onClick={run(onCapture)}><Icon name="device-camera" /><span className="cx-item-text">Screen capture</span></button>
                <button type="button" role="menuitem" className="cx-item" onClick={run(() => onInsert('@'))}><Icon name="mention" /><span className="cx-item-text">Context</span><span className="cx-kbd">@</span></button>
                <button type="button" role="menuitem" className="cx-item" onClick={run(() => onInsert('/'))}><Icon name="terminal-cmd" /><span className="cx-item-text">Command</span><span className="cx-kbd">/</span></button>
                <div className="cx-flyout-sep" />
                <button type="button" role="menuitem" className="cx-item" onClick={run(onBackground)} disabled={!canBackground}>
                    <Icon name="server-process" />
                    <span className="cx-item-text"><span>Run in background</span><span className="cx-item-sub">Send this message to a parallel agent</span></span>
                </button>
            </div>
        </Flyout>
    );
};
