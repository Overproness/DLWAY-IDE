// The conversation: prompts, replies (thinking → work log → answer), autoscroll.
import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import type { AgentMessage } from '../../store/types';
import type { AgentToolBlock } from '../../domain/agent/agentToolBlocks';
import { cleanAgentContent } from '../../domain/agent/cleanAgentContent';
import { basename, formatDuration, isTranscriptMessage } from '../../domain/chat/chatFormat';
import { speakReply } from '../../application/chat/chatVoice';
import { showToast } from '../ToastManager';
import Markdown from './Markdown';
import WorkLog from './WorkLog';
import { Icon, IconButton } from './primitives';
import { confirmed } from '../../infrastructure/tauri/confirm';

const EMPTY_BLOCKS: AgentToolBlock[] = [];

function copyText(text: string, onDone: () => void) {
    navigator.clipboard.writeText(text).then(onDone).catch(() => { });
}

function useCopied(): [boolean, () => void] {
    const [copied, setCopied] = useState(false);
    const flash = useCallback(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
    }, []);
    return [copied, flash];
}

/* ── User prompt ─────────────────────────────────────────────────────────── */

const PromptBlock: React.FC<{
    msg: AgentMessage;
    index: number;
    busy: boolean;
    onResend: (index: number, text: string) => void;
}> = memo(({ msg, index, busy, onResend }) => {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(msg.content);
    const [copied, flash] = useCopied();
    const ctx = (msg.context || []) as any[];

    const rewind = async () => {
        const summary = (msg.checkpointDescription || msg.content || '').slice(0, 80);
        const ok = await confirmed(`Rewind the workspace to just before this prompt?\n\n"${summary}"\n\nFile changes made after it are discarded and the conversation is cut here.`);
        if (!ok) return;
        const res = await useStore.getState().restoreToMessageCheckpoint(msg.timestamp!);
        if (!res.ok) showToast(`Rewind failed: ${res.message}`, 'error');
        else showToast('Workspace rewound', 'success');
    };

    if (editing) {
        return (
            <div className="cx-prompt">
                <div className="cx-prompt-edit">
                    <textarea
                        value={draft}
                        autoFocus
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (draft.trim()) { setEditing(false); onResend(index, draft); } }
                            if (e.key === 'Escape') setEditing(false);
                        }}
                    />
                    <div className="cx-prompt-edit-row">
                        <span className="cx-muted cx-grow" style={{ fontSize: 11.5 }}>Resending drops every message after this one.</span>
                        <button type="button" className="cx-btn is-quiet" onClick={() => setEditing(false)}>Cancel</button>
                        <button type="button" className="cx-btn is-primary" disabled={!draft.trim() || busy} onClick={() => { setEditing(false); onResend(index, draft); }}>
                            Resend
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="cx-prompt">
            <div className="cx-hover-actions">
                <IconButton icon="edit" label="Edit and resend" disabled={busy} onClick={() => { setDraft(msg.content); setEditing(true); }} />
                <IconButton icon={copied ? 'check' : 'copy'} label="Copy" onClick={() => copyText(msg.content, flash)} />
                {msg.checkpointId && msg.timestamp && <IconButton icon="discard" label="Rewind workspace to here" disabled={busy} onClick={rewind} />}
            </div>
            {msg.content && <div className="cx-prompt-text">{msg.content}</div>}
            {ctx.length > 0 && (
                <div className="cx-prompt-ctx">
                    {ctx.map((c, i) => (
                        <span key={c.id || i} className="cx-tag" title={c.path || c.name}>
                            {c.thumbnail ? <img src={c.thumbnail} alt="" /> : <Icon name={String(c.path || '').startsWith('__') ? 'mention' : 'file'} />}
                            <span className="cx-ellipsis">{c.name}</span>
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
});

/* ── Thinking ────────────────────────────────────────────────────────────── */

const Thinking: React.FC<{ text: string; live: boolean; startedAt?: number; durationMs?: number }> = ({ text, live, startedAt, durationMs }) => {
    const [open, setOpen] = useState(false);
    const [, tick] = useState(0);
    useEffect(() => {
        if (!live) return;
        const t = setInterval(() => tick((n) => n + 1), 1000);
        return () => clearInterval(t);
    }, [live]);
    const label = live
        ? `Thinking${startedAt ? ` · ${formatDuration(Date.now() - startedAt)}` : '…'}`
        : durationMs ? `Thought for ${formatDuration(durationMs)}` : 'Reasoning';
    return (
        <div className="cx-think">
            <button type="button" className="cx-think-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
                <Icon name="lightbulb" /> {label} <Icon name={open ? 'chevron-up' : 'chevron-down'} />
            </button>
            {open && <div className="cx-think-body">{text}</div>}
        </div>
    );
};

/* ── Assistant reply ─────────────────────────────────────────────────────── */

const ReplyBlock: React.FC<{
    msg: AgentMessage;
    index: number;
    live: boolean;
    liveBlocks: AgentToolBlock[];
    clean: boolean;
    activity: string;
    onRetry?: (assistantIndex: number) => void;
    readAloudPreset: string;
}> = memo(({ msg, index, live, liveBlocks, clean, activity, onRetry, readAloudPreset }) => {
    const [copied, flash] = useCopied();
    const content = useMemo(() => (clean ? cleanAgentContent(msg.content || '') : (msg.content || '')), [msg.content, clean]);
    const blocks = useMemo(
        () => (liveBlocks.length ? [...(msg.toolBlocks || []), ...liveBlocks] : (msg.toolBlocks || EMPTY_BLOCKS)),
        [msg.toolBlocks, liveBlocks],
    );
    const time = msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const files = msg.files || [];
    const artifacts = msg.artifacts || [];

    return (
        <div className="cx-reply">
            <div className="cx-reply-meta">
                <span className="cx-who"><Icon name="sparkle" />DLWAY AI</span>
                {time && <span>{time}</span>}
                {msg.isSubAgentResponse && <span className="cx-tag">sub-agent</span>}
                {!live && content && (
                    <span className="cx-reply-actions">
                        <IconButton icon={copied ? 'check' : 'copy'} label="Copy reply" onClick={() => copyText(content, flash)} />
                        <IconButton icon="unmute" label="Read aloud" onClick={() => void speakReply(content, readAloudPreset)} />
                        {onRetry && <IconButton icon="refresh" label="Retry this prompt" onClick={() => onRetry(index)} />}
                    </span>
                )}
            </div>
            {msg.thoughts && <Thinking text={msg.thoughts} live={live && !content} startedAt={msg.thoughtStartedAt} durationMs={msg.thoughtDurationMs} />}
            <WorkLog blocks={blocks} steps={msg.steps} live={live} />
            {content
                ? <Markdown content={content} streaming={live} />
                : live && !blocks.length && (
                    <div className="cx-working"><Icon name="loading" spin /><span className="cx-working-text">{activity}</span></div>
                )}
            {(files.length > 0 || artifacts.length > 0) && (
                <div className="cx-attach-row">
                    {files.map((f) => (
                        <button key={f} type="button" className="cx-tag" title={f} onClick={() => void useStore.getState().openFile(f)}>
                            <Icon name="file" /><span className="cx-ellipsis">{basename(f)}</span>
                        </button>
                    ))}
                    {artifacts.map((a) => (
                        <button key={a.id} type="button" className="cx-tag tone-info" title={a.description || a.path} onClick={() => a.path && void useStore.getState().openFile(a.path)}>
                            <Icon name={a.type === 'screenshot' ? 'device-camera' : a.type === 'diff' ? 'diff' : 'file-text'} />
                            <span className="cx-ellipsis">{a.title || basename(a.path)}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
});

/* ── Transcript ──────────────────────────────────────────────────────────── */

interface TranscriptProps {
    onResend: (index: number, text: string) => void;
    activity: string;
    readAloudPreset: string;
}

const NEAR_BOTTOM_PX = 80;

const Transcript: React.FC<TranscriptProps> = ({ onResend, activity, readAloudPreset }) => {
    const messages = useStore((s) => s.agentMessages);
    const isThinking = useStore((s) => s.isAgentThinking);
    const liveBlocks = useStore((s) => s.agentToolBlocks);
    const clean = useStore((s) => s.agentCleanUi);
    const scrollRef = useRef<HTMLDivElement>(null);
    const stickRef = useRef(true);
    const [showJump, setShowJump] = useState(false);
    const lastCountRef = useRef(messages.length);

    const rows = useMemo(
        () => messages.map((m, index) => ({ m, index })).filter(({ m }) => isTranscriptMessage(m)),
        [messages],
    );
    const lastAssistantIndex = useMemo(() => {
        for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'assistant') return i;
        return -1;
    }, [messages]);
    const liveActive = isThinking || liveBlocks.length > 0;

    // Fold live tool cards into the reply once the run ends.
    useEffect(() => {
        if (!isThinking && liveBlocks.length > 0) useStore.getState().finalizeAgentToolBlocks?.();
    }, [isThinking, liveBlocks.length]);

    const scrollToBottom = useCallback((smooth = false) => {
        const el = scrollRef.current;
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    }, []);

    useLayoutEffect(() => {
        const grew = messages.length > lastCountRef.current;
        lastCountRef.current = messages.length;
        if (grew && messages[messages.length - 1]?.role === 'user') stickRef.current = true;
        if (stickRef.current) scrollToBottom();
    }, [messages, liveBlocks, isThinking, scrollToBottom]);

    const onScroll = useCallback(() => {
        const el = scrollRef.current;
        if (!el) return;
        const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
        stickRef.current = near;
        setShowJump(!near);
    }, []);

    const messagesRef = useRef(messages);
    messagesRef.current = messages;
    const retry = useCallback((assistantIndex: number) => {
        const msgs = messagesRef.current;
        for (let i = assistantIndex - 1; i >= 0; i--) {
            if (msgs[i].role === 'user') { onResend(i, msgs[i].content); return; }
        }
    }, [onResend]);

    return (
        <>
            <div className="cx-scroll" ref={scrollRef} onScroll={onScroll}>
                <div className="cx-transcript" role="log" aria-live="polite">
                    {rows.map(({ m, index }) => {
                        if (m.role === 'user') {
                            return <PromptBlock key={`${m.timestamp ?? index}-u`} msg={m} index={index} busy={isThinking} onResend={onResend} />;
                        }
                        const live = liveActive && index === lastAssistantIndex;
                        return (
                            <ReplyBlock
                                key={`${m.timestamp ?? index}-a`}
                                msg={m}
                                index={index}
                                live={live && isThinking}
                                liveBlocks={live ? liveBlocks : EMPTY_BLOCKS}
                                clean={clean}
                                activity={live ? activity : ''}
                                onRetry={isThinking ? undefined : retry}
                                readAloudPreset={readAloudPreset}
                            />
                        );
                    })}
                </div>
            </div>
            {showJump && (
                <button type="button" className="cx-jump" onClick={() => { stickRef.current = true; scrollToBottom(true); }}>
                    <Icon name="arrow-down" /> Latest
                </button>
            )}
        </>
    );
};

export default Transcript;
