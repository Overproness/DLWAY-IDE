// Panel top bar: conversation switcher, surface switch, and panel actions.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import type { ChatSurface } from '../../application/chat/chatNavigation';
import { deriveTitle, formatRelativeTime } from '../../domain/chat/chatFormat';
import { CONTEXT_SOURCES } from '../../domain/chat/mentions';
import { SLASH_COMMANDS } from '../../domain/chat/slashCommands';
import { Flyout, Icon, IconButton, Switch, useFlyout } from './primitives';

/* ── Conversations ───────────────────────────────────────────────────────── */

export function useConversationTitle(): string {
    const threads = useStore((s) => s.agentThreads);
    const activeId = useStore((s) => s.activeAgentThreadId);
    const messages = useStore((s) => s.agentMessages);
    const thread = threads[activeId];
    const name = thread?.name || 'New conversation';
    // Auto-named tabs ("Chat 3") take their title from the first prompt.
    return /^Chat \d+$/.test(name) ? deriveTitle(messages, messages.length ? name : 'New conversation') : name;
}

const ConversationFlyout: React.FC<{ open: boolean; onClose: () => void; anchorRef: React.RefObject<HTMLElement | null> }> = ({ open, onClose, anchorRef }) => {
    const threads = useStore((s) => s.agentThreads);
    const activeId = useStore((s) => s.activeAgentThreadId);
    const messages = useStore((s) => s.agentMessages);
    const thinking = useStore((s) => s.isAgentThinking);
    const sessions = useStore((s) => s.chatSessions);
    const [query, setQuery] = useState('');
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!open) return;
        setQuery('');
        void useStore.getState().refreshChatSessions();
        setTimeout(() => inputRef.current?.focus(), 0);
    }, [open]);

    const q = query.trim().toLowerCase();
    const openThreads = useMemo(() => Object.values(threads).map((t: any) => {
        const msgs = t.id === activeId ? messages : (t.messages || []);
        const title = /^Chat \d+$/.test(t.name) ? deriveTitle(msgs, t.name) : t.name;
        return { id: t.id as string, title, count: msgs.filter((m: any) => m.role === 'user').length, path: t.chatSessionPath as string | undefined };
    }).filter((t) => !q || t.title.toLowerCase().includes(q)), [threads, activeId, messages, q]);

    const openPaths = new Set(openThreads.map((t) => t.path).filter(Boolean));
    const history = useMemo(() => (sessions || [])
        .filter((s: any) => !openPaths.has(s.path))
        .filter((s: any) => !q || String(s.title || '').toLowerCase().includes(q) || String(s.preview || '').toLowerCase().includes(q)),
    [sessions, q, openThreads]);

    const st = useStore.getState;
    const total = Object.keys(threads).length;

    return (
        <Flyout open={open} onClose={onClose} anchorRef={anchorRef} placement="below-start" width={340} role="dialog" label="Conversations">
            <div className="cx-flyout-search">
                <input ref={inputRef} type="text" value={query} placeholder="Search conversations" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
            </div>
            <div className="cx-flyout-scroll">
                <div className="cx-flyout-group cx-section-label">Open</div>
                {openThreads.map((t) => (
                    <div key={t.id} className="cx-item-row">
                        <button type="button" className={`cx-item${t.id === activeId ? ' is-selected' : ''}`} onClick={() => { st().setActiveAgentThread(t.id); onClose(); }}>
                            {t.id === activeId && thinking ? <span className="cx-live-dot" /> : <Icon name="comment" />}
                            <span className="cx-item-text"><span className="cx-ellipsis">{t.title}</span></span>
                            <span className="cx-item-side">{t.count ? `${t.count} prompt${t.count === 1 ? '' : 's'}` : 'empty'}</span>
                        </button>
                        <IconButton icon="close" label={total > 1 ? 'Close conversation' : 'Clear conversation'} onClick={() => st().closeAgentThread(t.id)} />
                    </div>
                ))}
                {!openThreads.length && <div className="cx-flyout-empty">No open conversations match.</div>}
                <div className="cx-flyout-group cx-section-label">History</div>
                {history.map((s: any) => (
                    <button key={s.path} type="button" className="cx-item" onClick={() => { void st().loadChatSession(s.path); onClose(); }} title={s.preview || s.title}>
                        <Icon name="history" />
                        <span className="cx-item-text">
                            <span className="cx-ellipsis">{s.title || s.name}</span>
                            {s.preview && s.preview !== s.title && <span className="cx-item-sub">{s.preview}</span>}
                        </span>
                        <span className="cx-item-side">{formatRelativeTime(s.updated_at)}</span>
                    </button>
                ))}
                {!history.length && <div className="cx-flyout-empty">{q ? 'No archived conversations match.' : 'Archived conversations appear here.'}</div>}
            </div>
            <div className="cx-flyout-foot">
                <button type="button" className="cx-btn is-primary" onClick={() => { void st().createNewSession(); onClose(); }}><Icon name="add" />New conversation</button>
                <span className="cx-grow" />
                <button type="button" className="cx-btn is-quiet" disabled={!messages.length} onClick={() => void st().archiveCurrentSession()} title="Save this conversation to history">
                    <Icon name="archive" />Archive
                </button>
            </div>
        </Flyout>
    );
};

/* ── Panel menu ──────────────────────────────────────────────────────────── */

const MenuToggle: React.FC<{ icon: string; label: string; on: boolean; onToggle: () => void; disabled?: boolean; hint?: string }> = ({ icon, label, on, onToggle, disabled, hint }) => (
    <button type="button" role="menuitemcheckbox" aria-checked={on} className="cx-item" onClick={onToggle} disabled={disabled} title={hint}>
        <Icon name={icon} /><span className="cx-item-text"><span>{label}</span>{hint && <span className="cx-item-sub">{hint}</span>}</span><Switch on={on} />
    </button>
);

const MenuAction: React.FC<{ icon: string; label: string; onClick: () => void; disabled?: boolean }> = ({ icon, label, onClick, disabled }) => (
    <button type="button" role="menuitem" className="cx-item" onClick={onClick} disabled={disabled}>
        <Icon name={icon} /><span className="cx-item-text">{label}</span>
    </button>
);

const PanelMenu: React.FC<{ open: boolean; onClose: () => void; anchorRef: React.RefObject<HTMLElement | null>; onHelp: () => void }> = ({ open, onClose, anchorRef, onHelp }) => {
    const clean = useStore((s) => s.agentCleanUi);
    const uiMode = useStore((s) => s.agentUiMode);
    const vision = useStore((s) => s.isAgentVisionEnabled);
    const rootAccess = useStore((s) => s.agentRootAccess);
    const backend = useStore((s) => s.agentBackend);
    const airiVision = useStore((s) => s.airiVisionEnabled);
    const airiVisionModel = useStore((s) => s.airiVisionModel);
    const consciousness = useStore((s) => s.airiConsciousnessEnabled);
    const checkpoint = useStore((s) => s.checkpoint);
    const st = useStore.getState;
    const act = (fn: () => void) => () => { onClose(); fn(); };

    return (
        <Flyout open={open} onClose={onClose} anchorRef={anchorRef} placement="below-end" width={280} role="menu" label="Chat options">
            <div className="cx-flyout-scroll">
                <div className="cx-flyout-group cx-section-label">View</div>
                <MenuToggle icon="eye-closed" label="Hide tool noise in replies" on={clean} onToggle={() => st().setAgentCleanUi(!clean)} />
                <MenuToggle icon="smiley" label="AIRI avatar" on={uiMode === 'airi'} onToggle={() => st().setAgentUiMode(uiMode === 'airi' ? 'chat' : 'airi')} />

                <div className="cx-flyout-sep" />
                <div className="cx-flyout-group cx-section-label">Agent</div>
                <MenuToggle icon="eye" label="Live browser vision" hint="Polls the agent browser — uses more memory" on={vision} onToggle={() => st().setAgentVisionEnabled(!vision)} />
                <MenuToggle icon="key" label="Root access" on={rootAccess} onToggle={() => st().setAgentRootAccess(!rootAccess)} />
                <div className="cx-item" style={{ cursor: 'default' }}>
                    <Icon name="server" />
                    <span className="cx-item-text">Engine</span>
                    <span className="cx-segmented" role="radiogroup" aria-label="Agent engine">
                        {(['sentient', 'claurst'] as const).map((b) => (
                            <button key={b} type="button" role="radio" aria-checked={backend === b} className={backend === b ? 'is-active' : ''} onClick={() => st().setAgentBackend(b)} style={{ textTransform: 'capitalize' }}>{b}</button>
                        ))}
                    </span>
                </div>
                <MenuToggle icon="device-camera" label="AIRI vision" hint={airiVisionModel ? airiVisionModel : 'Set a vision model in settings first'} on={airiVision} disabled={!airiVisionModel && !airiVision} onToggle={() => st().setAiriVisionEnabled(!airiVision)} />
                <MenuToggle icon="pulse" label="AIRI consciousness" on={consciousness} onToggle={() => st().setAiriConsciousnessEnabled(!consciousness)} />

                <div className="cx-flyout-sep" />
                <MenuAction icon="type-hierarchy" label="Run timeline" onClick={act(() => st().openTrajectory())} />
                <MenuAction icon="files" label="Review changed files" onClick={act(() => st().openMultiFileReview())} />
                <MenuAction icon="discard" label="Revert open editors to last snapshot" disabled={!checkpoint} onClick={act(() => {
                    if (window.confirm('Revert open editors to the snapshot taken before your last prompt?')) void st().revertToCheckpoint();
                })} />
                <MenuAction icon="plug" label="MCP servers" onClick={act(() => st().openMcpStore('manage'))} />
                <MenuAction icon="package" label="MCP store" onClick={act(() => st().openMcpStore('store'))} />
                <MenuAction icon="gear" label="Agent settings" onClick={act(() => st().openSettings('agent'))} />

                <div className="cx-flyout-sep" />
                <MenuAction icon="question" label="Commands and shortcuts" onClick={act(onHelp)} />
            </div>
        </Flyout>
    );
};

export const HelpFlyout: React.FC<{ open: boolean; onClose: () => void; anchorRef: React.RefObject<HTMLElement | null> }> = ({ open, onClose, anchorRef }) => (
    <Flyout open={open} onClose={onClose} anchorRef={anchorRef} placement="below-end" width={340} role="dialog" label="Commands and shortcuts">
        <div className="cx-flyout-scroll">
            <div className="cx-help">
                <div>
                    <div className="cx-section-label" style={{ marginBottom: 6 }}>Commands</div>
                    <dl>{SLASH_COMMANDS.map((c) => <React.Fragment key={c.name}><dt>{c.name}</dt><dd>{c.description}</dd></React.Fragment>)}</dl>
                </div>
                <div>
                    <div className="cx-section-label" style={{ marginBottom: 6 }}>Context</div>
                    <dl>
                        <dt>@file</dt><dd>Attach a workspace file</dd>
                        {CONTEXT_SOURCES.map((c) => <React.Fragment key={c.name}><dt>{c.name}</dt><dd>{c.description}</dd></React.Fragment>)}
                    </dl>
                </div>
                <div>
                    <div className="cx-section-label" style={{ marginBottom: 6 }}>Keys</div>
                    <dl>
                        <dt>Enter</dt><dd>Send</dd>
                        <dt>Shift+Enter</dt><dd>New line</dd>
                        <dt>↑</dt><dd>Recall last prompt (empty composer)</dd>
                        <dt>Esc</dt><dd>Close suggestions</dd>
                    </dl>
                </div>
                <div className="cx-muted">Drop files or paste images into the composer to attach them. Type “stop” to end a looping run.</div>
            </div>
        </div>
    </Flyout>
);

/* ── Top bar ─────────────────────────────────────────────────────────────── */

const SURFACES: { id: ChatSurface; icon: string; label: string }[] = [
    { id: 'chat', icon: 'comment-discussion', label: 'Chat' },
    { id: 'studio', icon: 'rocket', label: 'Studio' },
    { id: 'memory', icon: 'database', label: 'Memory' },
];

interface TopBarProps {
    surface: ChatSurface;
    onSurface: (s: ChatSurface) => void;
    helpOpen: boolean;
    setHelpOpen: (v: boolean) => void;
}

const TopBar: React.FC<TopBarProps> = ({ surface, onSurface, helpOpen, setHelpOpen }) => {
    const title = useConversationTitle();
    const thinking = useStore((s) => s.isAgentThinking);
    const convo = useFlyout();
    const menu = useFlyout();

    return (
        <div className="cx-topbar">
            <button ref={convo.anchorRef} type="button" className="cx-convo-btn" onClick={convo.toggle} aria-expanded={convo.open} title="Switch conversation">
                {thinking ? <span className="cx-live-dot" /> : <Icon name="comment-discussion" />}
                <span className="cx-ellipsis">{title}</span>
                <Icon name="chevron-down" className="cx-chev" />
            </button>
            <div className="cx-surfaces" role="tablist" aria-label="Panel view">
                {SURFACES.map((s) => (
                    <button
                        key={s.id}
                        type="button"
                        role="tab"
                        aria-selected={surface === s.id}
                        className={`cx-surface-btn${surface === s.id ? ' is-active' : ''}`}
                        onClick={() => onSurface(s.id)}
                        title={s.label}
                    >
                        <Icon name={s.icon} />
                        {surface === s.id && <span>{s.label}</span>}
                    </button>
                ))}
            </div>
            <span className="cx-topbar-sep" />
            <IconButton icon="add" label="New conversation" onClick={() => { void useStore.getState().createNewSession(); onSurface('chat'); }} />
            <IconButton icon="ellipsis" label="Chat options" buttonRef={menu.anchorRef} onClick={menu.toggle} expanded={menu.open} />
            <IconButton icon="close" label="Hide chat" onClick={() => useStore.getState().closeAiriPanel()} />
            <ConversationFlyout open={convo.open} onClose={convo.close} anchorRef={convo.anchorRef} />
            <PanelMenu open={menu.open} onClose={menu.close} anchorRef={menu.anchorRef} onHelp={() => setHelpOpen(true)} />
            <HelpFlyout open={helpOpen} onClose={() => setHelpOpen(false)} anchorRef={menu.anchorRef} />
        </div>
    );
};

export default TopBar;
