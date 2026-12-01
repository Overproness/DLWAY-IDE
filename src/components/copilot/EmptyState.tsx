// First screen of a new conversation: what you can ask, and where you left off.
import React, { useEffect, useMemo } from 'react';
import { useStore } from '../../store';
import { resolveMode, AUTONOMY_LABEL } from '../../domain/chat/chatModes';
import { basename, formatRelativeTime, shortModelLabel } from '../../domain/chat/chatFormat';
import { STARTERS, explainFileStarter, type Starter } from '../../domain/chat/starters';
import { Icon } from './primitives';

interface EmptyStateProps {
    onStarter: (starter: Starter) => void;
}

const EmptyState: React.FC<EmptyStateProps> = ({ onStarter }) => {
    const rootName = useStore((s) => s.activeRootName);
    const mode = useStore((s) => s.agentMode);
    const customModes = useStore((s) => s.customModes);
    const model = useStore((s) => s.agentModel);
    const tabs = useStore((s) => s.tabs);
    const activeTabId = useStore((s) => s.activeTabId);
    const sessions = useStore((s) => s.chatSessions);

    useEffect(() => { void useStore.getState().refreshChatSessions(); }, []);

    const resolved = resolveMode(mode, customModes);
    const activeFile = tabs.find((t) => t.id === activeTabId && (!t.type || t.type === 'file') && t.path);
    const starters = useMemo(
        () => (activeFile ? [explainFileStarter(activeFile.path, basename(activeFile.path)), ...STARTERS] : STARTERS),
        [activeFile],
    );
    const recents = (sessions || []).slice(0, 4);

    return (
        <div className="cx-empty">
            <div className="cx-hello">
                <div className="cx-hello-mark"><Icon name="sparkle" /></div>
                <h2>What are we working on?</h2>
                <div className="cx-hello-meta">
                    {rootName && <><span><Icon name="root-folder" /> {rootName}</span><span className="cx-dot-sep">·</span></>}
                    <span title={AUTONOMY_LABEL[resolved.autonomy]}><span className={`cx-pill-dot autonomy-${resolved.autonomy}`} style={{ display: 'inline-block', marginRight: 5 }} />{resolved.label}</span>
                    {model && <><span className="cx-dot-sep">·</span><span>{shortModelLabel(model)}</span></>}
                </div>
            </div>

            <section>
                <div className="cx-section-label" style={{ padding: '0 8px 6px' }}>Start with</div>
                <div className="cx-starters">
                    {starters.map((s) => (
                        <button key={s.id} type="button" className="cx-starter" onClick={() => onStarter(s)}>
                            <span className="cx-starter-icon"><Icon name={s.icon} /></span>
                            <span className="cx-starter-text">
                                <span className="cx-starter-label cx-ellipsis">{s.label}</span>
                                <span className="cx-starter-hint cx-ellipsis">{s.hint}</span>
                            </span>
                            <Icon name={s.kind === 'studio' ? 'link-external' : 'arrow-right'} className="cx-starter-go" />
                        </button>
                    ))}
                </div>
            </section>

            {recents.length > 0 && (
                <section>
                    <div className="cx-section-label" style={{ padding: '0 8px 6px' }}>Pick up where you left off</div>
                    <div className="cx-recents">
                        {recents.map((s: any) => (
                            <button key={s.path} type="button" className="cx-recent" onClick={() => void useStore.getState().loadChatSession(s.path)} title={s.preview || s.title}>
                                <Icon name="history" />
                                <span className="cx-ellipsis cx-grow">{s.title || s.name}</span>
                                <span className="cx-recent-time">{formatRelativeTime(s.updated_at)}</span>
                            </button>
                        ))}
                    </div>
                </section>
            )}

            <div className="cx-tips">
                <span><span className="cx-kbd">@</span> add context</span>
                <span><span className="cx-kbd">/</span> commands</span>
                <span>drop files or paste images</span>
            </div>
        </div>
    );
};

export default EmptyState;
