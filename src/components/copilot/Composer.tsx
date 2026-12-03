// Message composer: context tags, autocompleting textarea, and the run bar
// (add · mode · model … voice · mic · send/stop).
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import type { FileEntry } from '../../store/types';
import { resolveMode } from '../../domain/chat/chatModes';
import { formatTokens, shortModelLabel } from '../../domain/chat/chatFormat';
import { applySuggestion, buildSuggestions, findTriggerToken, type Suggestion, type TriggerToken } from '../../domain/chat/mentions';
import { stopAgent } from '../../application/agent/stopAgent';
import {
    attachContextSource, attachDroppedFiles, attachPastedImage, attachViaPicker, captureScreenToChat,
} from '../../application/chat/chatAttachments';
import { isDictationSupported, startDictation, type DictationHandle } from '../../application/chat/chatVoice';
import { showToast } from '../ToastManager';
import { AddFlyout, ModelFlyout, RunProfileFlyout, VoiceFlyout } from './Pickers';
import { Flyout, Icon, IconButton, useFlyout } from './primitives';

export interface ComposerHandle {
    focus: () => void;
    setText: (text: string) => void;
}

interface ComposerProps {
    onSend: (text: string) => Promise<void>;
    readAloud: boolean;
    setReadAloud: (v: boolean) => void;
    voicePreset: string;
    setVoicePreset: (v: string) => void;
    speaking: boolean;
    onStopSpeaking: () => void;
}

function flattenFiles(entries: FileEntry[], out: { name: string; path: string }[] = []): { name: string; path: string }[] {
    for (const e of entries) {
        if (!e.is_dir) out.push({ name: e.name, path: e.path });
        if (e.children?.length) flattenFiles(e.children as FileEntry[], out);
    }
    return out;
}

const SUGGEST_GROUP: Record<Suggestion['kind'], string> = { context: 'Context', file: 'Files', command: 'Commands' };

const Composer = forwardRef<ComposerHandle, ComposerProps>(({ onSend, readAloud, setReadAloud, voicePreset, setVoicePreset, speaking, onStopSpeaking }, ref) => {
    const [text, setText] = useState('');
    const [caret, setCaret] = useState(0);
    const [hot, setHot] = useState(0);
    const [suggestDismissed, setSuggestDismissed] = useState(false);
    const [dropping, setDropping] = useState(false);
    const [listening, setListening] = useState(false);
    const [attaching, setAttaching] = useState(false);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const boxRef = useRef<HTMLDivElement>(null);
    const dictationRef = useRef<DictationHandle | null>(null);

    const attached = useStore((s) => s.attachedFiles);
    const thinking = useStore((s) => s.isAgentThinking);
    const mode = useStore((s) => s.agentMode);
    const customModes = useStore((s) => s.customModes);
    const model = useStore((s) => s.agentModel);
    const yolo = useStore((s) => s.isYoloMode);
    const continuous = useStore((s) => s.isContinuousMode);
    const planFirst = useStore((s) => s.isPlanMode);
    const specMode = useStore((s) => s.isSpecModeActive);
    const fileTree = useStore((s) => s.fileTree);
    const root = useStore((s) => s.activeRoot);
    const tokenUsage = useStore((s) => s.tokenUsage);
    const messages = useStore((s) => s.agentMessages);

    const runFly = useFlyout();
    const modelFly = useFlyout();
    const voiceFly = useFlyout();
    const addFly = useFlyout();

    const resolved = useMemo(() => resolveMode(mode, customModes), [mode, customModes]);
    const files = useMemo(() => flattenFiles(fileTree || []), [fileTree]);
    const token: TriggerToken | null = useMemo(() => findTriggerToken(text, caret), [text, caret]);
    const suggestions = useMemo(() => (token ? buildSuggestions(token, files, root) : []), [token, files, root]);
    const suggestOpen = !!token && suggestions.length > 0 && !suggestDismissed;

    useEffect(() => { setHot(0); setSuggestDismissed(false); }, [token?.start, token?.trigger]);
    useEffect(() => { setHot(0); }, [token?.query]);

    const autosize = useCallback(() => {
        const el = inputRef.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
    }, []);
    useEffect(autosize, [text, autosize]);

    const setValue = useCallback((value: string, nextCaret?: number) => {
        setText(value);
        const c = nextCaret ?? value.length;
        setCaret(c);
        requestAnimationFrame(() => {
            const el = inputRef.current;
            if (!el) return;
            el.focus();
            el.setSelectionRange(c, c);
        });
    }, []);

    useImperativeHandle(ref, () => ({
        focus: () => inputRef.current?.focus(),
        setText: (t: string) => setValue(t),
    }), [setValue]);

    const choose = useCallback((s: Suggestion) => {
        if (!token) return;
        const next = applySuggestion(text, token, s);
        setValue(next.text, next.caret);
        if (s.kind === 'context' && s.path) attachContextSource({ path: s.path, name: s.label }, 'special');
        if (s.kind === 'file' && s.path) attachContextSource({ path: s.path, name: s.label }, 'file');
    }, [text, token, setValue]);

    const send = useCallback(async () => {
        const value = text;
        if (!value.trim() && !useStore.getState().attachedFiles.length) return;
        // While a run is going, only "stop" (ends a looping run) gets through;
        // anything else stays in the composer for after the run.
        if (thinking && !/^stop\b/i.test(value.trim())) return;
        setText('');
        setCaret(0);
        await onSend(value);
    }, [text, thinking, onSend]);

    const toggleDictation = useCallback(() => {
        if (listening) { dictationRef.current?.stop(); return; }
        const handle = startDictation({
            onText: (t) => setText(t),
            onEnd: (final) => {
                setListening(false);
                dictationRef.current = null;
                if (final.trim()) { setText(''); void onSend(final); }
            },
            onError: (m) => showToast(`Voice input: ${m}`, 'warning'),
        });
        if (handle) { dictationRef.current = handle; setListening(true); }
    }, [listening, onSend]);

    const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        // Keep IDE-wide shortcuts (Ctrl+W, sidebar toggles…) out of the composer.
        e.stopPropagation();
        if (suggestOpen) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHot((h) => (h + 1) % suggestions.length); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setHot((h) => (h - 1 + suggestions.length) % suggestions.length); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(suggestions[hot]); return; }
            if (e.key === 'Escape') { e.preventDefault(); setSuggestDismissed(true); return; }
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
            return;
        }
        // Up on an empty composer recalls the last prompt.
        if (e.key === 'ArrowUp' && !text) {
            const last = [...messages].reverse().find((m) => m.role === 'user' && m.content);
            if (last) { e.preventDefault(); setValue(last.content); }
        }
    };

    const attach = async () => {
        if (attaching) return;
        setAttaching(true);
        try { await attachViaPicker(); }
        catch (e: any) { showToast(`Could not attach: ${e?.message || e}`, 'error'); }
        finally { setAttaching(false); }
    };

    const capture = async () => {
        try { await captureScreenToChat(); }
        catch (e: any) { if (e?.name !== 'NotAllowedError') showToast(`Screen capture failed: ${e?.message || e}`, 'error'); }
    };

    const insertTrigger = (t: string) => {
        const needsSpace = text.length > 0 && !/\s$/.test(text);
        const value = t === '/' ? '/' : `${text}${needsSpace ? ' ' : ''}@`;
        setValue(value);
    };

    const runInBackground = () => {
        const value = text.trim();
        if (!value) return;
        void useStore.getState().runBackgroundAgent(value);
        setText('');
        showToast('Started a background agent', 'info');
    };

    const canSend = !thinking && (text.trim().length > 0 || attached.length > 0);
    const modelLabel = shortModelLabel(model) || 'Choose model';
    const placeholder = specMode
        ? 'Describe a feature — it goes to Studio → Specs'
        : resolved.autonomy === 'read-only'
            ? `Ask DLWAY AI anything · ${resolved.label} mode won’t change files`
            : 'Ask DLWAY AI · @ for context, / for commands';
    const flags = [planFirst && 'PLAN', yolo && 'YOLO', continuous && 'LOOP'].filter(Boolean) as string[];

    let groupShown = '';
    return (
        <>
            <div
                ref={boxRef}
                className={`cx-composer${dropping ? ' is-dropping' : ''}`}
                onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
                onDragLeave={(e) => { if (!boxRef.current?.contains(e.relatedTarget as Node)) setDropping(false); }}
                onDrop={(e) => {
                    e.preventDefault();
                    setDropping(false);
                    if (e.dataTransfer.files.length) void attachDroppedFiles(e.dataTransfer.files);
                }}
            >
                {attached.length > 0 && (
                    <div className="cx-composer-ctx" aria-label="Attached context">
                        {attached.map((f) => (
                            <span key={f.id || f.path} className="cx-ctx" title={(f as any).gist || f.path}>
                                {f.thumbnail ? <img src={f.thumbnail} alt="" /> : <Icon name={String(f.path).startsWith('__') ? 'mention' : 'file'} />}
                                <span className="cx-ellipsis">{f.name}</span>
                                <IconButton icon="close" label={`Remove ${f.name}`} onClick={() => useStore.getState().removeFile(f.path)} />
                            </span>
                        ))}
                    </div>
                )}
                <textarea
                    ref={inputRef}
                    className="cx-input"
                    rows={1}
                    value={text}
                    placeholder={placeholder}
                    aria-label="Message DLWAY AI"
                    onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
                    onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
                    onKeyDown={onKeyDown}
                    onPaste={(e) => { if (attachPastedImage(e.clipboardData.items)) e.preventDefault(); }}
                />
                <div className="cx-composer-bar">
                    <IconButton icon={attaching ? 'loading' : 'add'} spin={attaching} label="Add files, context or commands" buttonRef={addFly.anchorRef} onClick={addFly.toggle} expanded={addFly.open} />
                    <button ref={runFly.anchorRef} type="button" className="cx-pill" onClick={runFly.toggle} aria-expanded={runFly.open} title="Mode and run behavior">
                        <span className={`cx-pill-dot autonomy-${resolved.autonomy}`} />
                        <span>{resolved.label}</span>
                        {flags.length > 0 && <span className="cx-pill-flag">{flags.join(' · ')}</span>}
                        <Icon name="chevron-down" className="cx-chev" />
                    </button>
                    <button ref={modelFly.anchorRef} type="button" className="cx-pill is-model" onClick={modelFly.toggle} aria-expanded={modelFly.open} title={model || 'Choose model'}>
                        <span className="cx-ellipsis">{modelLabel}</span>
                        <Icon name="chevron-down" className="cx-chev" />
                    </button>
                    <span className="cx-grow" />
                    <IconButton icon={readAloud ? 'unmute' : 'mute'} label="Voice" active={readAloud} buttonRef={voiceFly.anchorRef} onClick={voiceFly.toggle} expanded={voiceFly.open} />
                    {isDictationSupported() && (
                        <IconButton icon="mic" label={listening ? 'Stop dictation' : 'Dictate'} className={listening ? 'is-live' : ''} onClick={toggleDictation} />
                    )}
                    {thinking ? (
                        <button type="button" className="cx-send is-stop" onClick={() => void stopAgent()} title="Stop" aria-label="Stop the agent">
                            <Icon name="debug-stop" />
                        </button>
                    ) : (
                        <button type="button" className="cx-send" onClick={() => void send()} disabled={!canSend} title="Send (Enter)" aria-label="Send">
                            <Icon name="arrow-up" />
                        </button>
                    )}
                </div>
            </div>
            <div className="cx-footnote">
                {specMode && <span className="cx-tag tone-info"><Icon name="book" />spec mode</span>}
                <span className="cx-grow" />
                {tokenUsage > 0 && <span title="Tokens used this session">~{formatTokens(tokenUsage)} tokens</span>}
                <span><span className="cx-kbd">⇧↵</span> new line</span>
            </div>

            <Flyout
                open={suggestOpen}
                onClose={() => setSuggestDismissed(true)}
                anchorRef={boxRef}
                placement="above-start"
                width="anchor"
                role="listbox"
                label={token?.trigger === '/' ? 'Commands' : 'Add context'}
                className="cx-suggest"
                ignoreRefs={[inputRef]}
            >
                <div className="cx-flyout-scroll">
                    {suggestions.map((s, i) => {
                        const group = SUGGEST_GROUP[s.kind];
                        const header = group !== groupShown ? (groupShown = group) : null;
                        return (
                            <React.Fragment key={s.key}>
                                {header && <div className="cx-flyout-group cx-section-label">{header}</div>}
                                <button
                                    type="button"
                                    role="option"
                                    aria-selected={i === hot}
                                    className={`cx-item${i === hot ? ' is-hot' : ''}`}
                                    onMouseEnter={() => setHot(i)}
                                    onMouseDown={(e) => { e.preventDefault(); choose(s); }}
                                >
                                    <Icon name={s.icon} />
                                    <span className="cx-item-text"><span className="cx-ellipsis">{s.label}</span></span>
                                    {s.detail && <span className="cx-item-side" title={s.detail}>{s.detail}</span>}
                                </button>
                            </React.Fragment>
                        );
                    })}
                </div>
            </Flyout>
            <RunProfileFlyout open={runFly.open} onClose={runFly.close} anchorRef={runFly.anchorRef} edgeRef={boxRef} />
            <ModelFlyout open={modelFly.open} onClose={modelFly.close} anchorRef={modelFly.anchorRef} edgeRef={boxRef} />
            <VoiceFlyout
                open={voiceFly.open}
                onClose={voiceFly.close}
                anchorRef={voiceFly.anchorRef}
                edgeRef={boxRef}
                readAloud={readAloud}
                setReadAloud={setReadAloud}
                preset={voicePreset}
                setPreset={setVoicePreset}
                speaking={speaking}
                onStopSpeaking={onStopSpeaking}
            />
            <AddFlyout
                open={addFly.open}
                onClose={addFly.close}
                anchorRef={addFly.anchorRef}
                edgeRef={boxRef}
                onAttach={() => void attach()}
                onCapture={() => void capture()}
                onInsert={insertTrigger}
                onBackground={runInBackground}
                canBackground={!!text.trim()}
            />
        </>
    );
});

export default Composer;
