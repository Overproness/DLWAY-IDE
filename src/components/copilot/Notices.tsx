// Things waiting on the user, stacked above the composer. Each appears only
// when it has something to say.
import React, { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../store';
import { clearPendingPlan, useChatRuntime } from '../../application/chat/chatPanelRuntime';
import { approvePendingPlan, rejectPendingPlan, startWebuiLogin, toggleWebuiWindow } from '../../infrastructure/chat/chatPanelGateway';
import { basename, formatDuration } from '../../domain/chat/chatFormat';
import { showToast } from '../ToastManager';
import { Icon, IconButton } from './primitives';
import { confirmed } from '../../infrastructure/tauri/confirm';

const PlanNotice: React.FC = () => {
    const plan = useChatRuntime((s) => s.pendingPlan);
    const [busy, setBusy] = useState(false);
    if (!plan) return null;
    const decide = async (approve: boolean) => {
        setBusy(true);
        try { await (approve ? approvePendingPlan() : rejectPendingPlan()); } catch { /* agent may have ended */ }
        clearPendingPlan();
        setBusy(false);
    };
    return (
        <div className="cx-notice tone-warn" role="alert">
            <div className="cx-notice-top">
                <Icon name="list-ordered" />
                <span className="cx-notice-title">Plan ready for review{plan.iteration ? ` · round ${plan.iteration}` : ''}</span>
                <span className="cx-notice-actions">
                    <button type="button" className="cx-btn is-quiet" disabled={busy} onClick={() => void decide(false)}>Reject</button>
                    <button type="button" className="cx-btn is-primary" disabled={busy} onClick={() => void decide(true)}>Approve</button>
                </span>
            </div>
            {plan.plan && <div className="cx-plan-text">{plan.plan}</div>}
        </div>
    );
};

/** Diffs proposed by the agent that are not yet on disk. */
const ProposedChangesNotice: React.FC = () => {
    const changes = useStore((s) => s.pendingChanges);
    const proposed = useMemo(() => changes.filter((c) => !c.applied), [changes]);
    if (!proposed.length) return null;
    return (
        <div className="cx-notice tone-info">
            <div className="cx-notice-top">
                <Icon name="diff" />
                <span className="cx-notice-title">{proposed.length} proposed change{proposed.length === 1 ? '' : 's'} to review</span>
                <span className="cx-notice-actions">
                    <button type="button" className="cx-btn is-quiet" onClick={() => useStore.getState().rejectAllPendingChanges()}>Reject all</button>
                    <button type="button" className="cx-btn is-primary" onClick={() => void useStore.getState().acceptAllPendingChanges()}>Accept all</button>
                </span>
            </div>
            <div className="cx-notice-files">
                {proposed.slice(0, 6).map((c) => (
                    <button key={c.id} type="button" className="cx-tag" title={c.path} onClick={() => void useStore.getState().openFile(c.path)}>
                        {basename(c.path)}
                    </button>
                ))}
                {proposed.length > 6 && <span className="cx-tag">+{proposed.length - 6}</span>}
            </div>
        </div>
    );
};

/** After a turn: what the agent touched, with review and one-click undo. */
const TurnSummaryNotice: React.FC = () => {
    const edits = useStore((s) => s.pendingAgentEdits);
    const checkpoint = useStore((s) => s.lastAgentCheckpoint);
    const thinking = useStore((s) => s.isAgentThinking);
    const [busy, setBusy] = useState(false);
    // Only after turns that touched files; per-prompt rewind covers the rest.
    if (thinking || !edits.length) return null;

    const dismiss = () => {
        const st = useStore.getState();
        st.clearPendingAgentEdits();
        st.setLastAgentCheckpoint(null);
    };
    const undo = async () => {
        if (!await confirmed('Undo every file change from the last agent turn?')) return;
        setBusy(true);
        const res = await useStore.getState().rollbackLastAgentCheckpoint();
        setBusy(false);
        if (res.ok) { useStore.getState().clearPendingAgentEdits(); showToast('Last turn undone', 'success'); }
        else showToast(`Undo failed: ${res.message}`, 'error');
    };

    return (
        <div className="cx-notice">
            <div className="cx-notice-top">
                <Icon name="files" />
                <span className="cx-notice-title">Edited {edits.length} file{edits.length === 1 ? '' : 's'}</span>
                <span className="cx-notice-actions">
                    {checkpoint && <button type="button" className="cx-btn is-quiet" disabled={busy} onClick={() => void undo()}><Icon name="discard" />Undo</button>}
                    <button type="button" className="cx-btn" onClick={() => useStore.getState().openMultiFileReview()}>Review</button>
                    <IconButton icon="close" label="Dismiss" onClick={dismiss} />
                </span>
            </div>
            <div className="cx-notice-files">
                {edits.slice(0, 6).map((e) => (
                    <button key={e.path} type="button" className="cx-tag" title={e.path} onClick={() => void useStore.getState().openFile(e.path)}>
                        {basename(e.path)}
                    </button>
                ))}
                {edits.length > 6 && <span className="cx-tag">+{edits.length - 6}</span>}
            </div>
        </div>
    );
};

const BackgroundAgentsNotice: React.FC = () => {
    const agents = useStore((s) => s.backgroundAgents);
    const [openId, setOpenId] = useState<string | null>(null);
    const [, tick] = useState(0);
    const running = agents.filter((a) => a.status === 'running' || a.status === 'pending').length;
    useEffect(() => {
        if (!running) return;
        const t = setInterval(() => tick((n) => n + 1), 1000);
        return () => clearInterval(t);
    }, [running]);
    if (!agents.length) return null;
    const finished = agents.length - running;

    return (
        <div className="cx-notice tone-ok">
            <div className="cx-notice-top">
                <Icon name="server-process" />
                <span className="cx-notice-title">
                    Background agents{running ? ` · ${running} running` : ''}
                </span>
                <span className="cx-notice-actions">
                    {finished > 0 && (
                        <button type="button" className="cx-btn is-quiet" onClick={() => {
                            const st = useStore.getState();
                            st.backgroundAgents.filter((a) => a.status === 'done' || a.status === 'error').forEach((a) => st.removeBackgroundAgent(a.id));
                        }}>Clear finished</button>
                    )}
                </span>
            </div>
            <ul className="cx-jobs">
                {agents.map((a) => {
                    const end = a.finishedAt || Date.now();
                    const isOpen = openId === a.id;
                    return (
                        <li key={a.id} className="cx-job">
                            <div className="cx-job-row">
                                <button type="button" className="cx-job-open" onClick={() => setOpenId(isOpen ? null : a.id)} aria-expanded={isOpen} title={a.prompt}>
                                    <span className={`cx-job-dot is-${a.status}`} />
                                    <span className="cx-ellipsis cx-grow">{a.prompt}</span>
                                    <span className="cx-muted" style={{ fontSize: 11 }}>{formatDuration(end - a.startedAt)}</span>
                                </button>
                                <IconButton icon="close" label="Remove" onClick={() => useStore.getState().removeBackgroundAgent(a.id)} />
                            </div>
                            {isOpen && <div className="cx-job-result">{a.result || (a.status === 'running' ? 'Still working…' : 'No output.')}</div>}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
};

/** Browser-session ("WebUI") models need an account picker. */
function webUiProviderKey(model: string): string {
    const lower = (model || '').toLowerCase();
    if (!lower.includes('webui')) return '';
    const provider = (model.includes('|') ? model.split('|')[0] : model).toLowerCase();
    if (provider.includes('openwebui')) return 'openwebui';
    return provider.replace(' (webui)', '').replace('-webui', '').replace('webui', '').split(':')[0].trim() || 'openai';
}

const WebUiNotice: React.FC = () => {
    const model = useStore((s) => s.agentModel);
    const sessions = useStore((s) => s.webuiSessions);
    const activeId = useStore((s) => s.activeWebuiSessionId);
    const key = webUiProviderKey(model);
    const [account, setAccount] = useState('');

    useEffect(() => {
        if (!key) return;
        const st = useStore.getState();
        void st.refreshWebuiSessions(key);
        const t = setInterval(() => void useStore.getState().refreshWebuiSessions(key), 5000);
        return () => clearInterval(t);
    }, [key]);

    if (!key) return null;
    return (
        <div className="cx-notice">
            <div className="cx-notice-top">
                <Icon name="browser" />
                <span className="cx-notice-title">Browser session · {key}</span>
                <span className="cx-notice-actions">
                    {activeId && <IconButton icon="eye" label="Show / hide browser window" onClick={() => void toggleWebuiWindow(activeId)} />}
                </span>
            </div>
            <div className="cx-notice-files">
                {sessions.map((s) => (
                    <span key={s.session_id} className={`cx-tag${s.session_id === activeId ? ' tone-info' : ''}`}>
                        <button type="button" className="cx-path-link" style={{ fontFamily: 'inherit', color: 'inherit' }} onClick={() => void useStore.getState().switchWebuiSession(s.session_id)}>
                            {s.display_name}{s.has_token ? '' : ' (signed out)'}
                        </button>
                        <IconButton icon="close" label="Remove session" onClick={() => void useStore.getState().deleteWebuiSession(s.session_id)} />
                    </span>
                ))}
            </div>
            <form
                className="cx-detail-row"
                onSubmit={(e) => {
                    e.preventDefault();
                    const name = account.trim() || 'default';
                    void startWebuiLogin(`${key}:${name}`).catch((err) => showToast(`Sign-in failed: ${err}`, 'error'));
                    setAccount('');
                }}
            >
                <input type="text" value={account} placeholder="Account label" onChange={(e) => setAccount(e.target.value)} onKeyDown={(e) => e.stopPropagation()} style={{ flex: 1, height: 22, fontSize: 12 }} />
                <button type="submit" className="cx-btn">Sign in</button>
            </form>
        </div>
    );
};

const Notices: React.FC = () => (
    <div className="cx-notices">
        <PlanNotice />
        <ProposedChangesNotice />
        <TurnSummaryNotice />
        <BackgroundAgentsNotice />
        <WebUiNotice />
    </div>
);

export default Notices;
