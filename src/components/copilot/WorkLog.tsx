// The agent's tool activity for one reply, drawn as steps on a rail.
import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import type { AgentStep } from '../../store/types';
import {
    collapseToolBlocksForDisplay,
    type AgentToolBlock, type DisplayToolBlock, type ReconSummary,
} from '../../domain/agent/agentToolBlocks';
import { computeInlineDiff } from '../../domain/agent/inlineDiff';
import { basename } from '../../domain/chat/chatFormat';
import { Icon, InlineCodeText } from './primitives';

const KIND_ICON: Record<AgentToolBlock['kind'], string> = {
    terminal: 'terminal',
    read: 'file',
    edit: 'edit',
    search: 'search-large',
    todo: 'checklist',
    canvas: 'graph',
    generic: 'tools',
};

const LIVE_TAIL = 6;

function isRecon(b: DisplayToolBlock): b is ReconSummary {
    return (b as ReconSummary).type === 'recon-summary';
}

function openPath(path?: string) {
    if (path) void useStore.getState().openFile(path);
}

const Console: React.FC<{ block: AgentToolBlock }> = ({ block }) => {
    const ref = useRef<HTMLDivElement>(null);
    const lines = block.outputLines.slice(-400);
    useEffect(() => {
        if (block.status === 'running' && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
    }, [lines.length, block.status]);
    return (
        <div className="cx-console" ref={ref}>
            {block.command && <div className="cx-cmd">{block.command}</div>}
            {lines.map((l, i) => {
                const err = /^\[stderr\] ?/.test(l);
                return <div key={i} className={err ? 'cx-stderr' : undefined}>{err ? l.replace(/^\[stderr\] ?/, '') : l || ' '}</div>;
            })}
            {!lines.length && block.status === 'running' && <div className="cx-muted">waiting for output…</div>}
        </div>
    );
};

const Diff: React.FC<{ block: AgentToolBlock }> = ({ block }) => {
    const lines = useMemo(() => {
        if (block.oldText != null || block.newText != null) {
            return computeInlineDiff(block.oldText || '', block.newText || '', 60);
        }
        return null;
    }, [block.oldText, block.newText]);
    if (!lines) {
        return block.preview ? <div className="cx-console">{block.preview}</div> : null;
    }
    return (
        <div className="cx-diff">
            {lines.map((l, i) => <div key={i} className={`is-${l.type}`}>{l.text}</div>)}
        </div>
    );
};

const TodoList: React.FC<{ block: AgentToolBlock }> = ({ block }) => {
    const items = block.todos || [];
    if (!items.length) return null;
    const icon = (s: string) => s === 'completed' ? 'pass-filled' : s === 'in_progress' ? 'circle-large-filled' : s === 'cancelled' ? 'circle-slash' : 'circle-large-outline';
    return (
        <ul className="cx-todo">
            {items.map((t) => (
                <li key={t.id} className={`is-${t.status}`}><Icon name={icon(t.status)} /><span>{t.text}</span></li>
            ))}
        </ul>
    );
};

function stepMeta(block: AgentToolBlock): string {
    if (block.kind === 'terminal' && block.exitCode != null) return `exit ${block.exitCode}`;
    if (block.kind === 'read' && block.lineRange) return block.lineRange;
    if (block.kind === 'todo' && block.todos?.length) {
        const done = block.todos.filter((t) => t.status === 'completed').length;
        return `${done}/${block.todos.length}`;
    }
    return '';
}

function hasDetail(block: AgentToolBlock): boolean {
    switch (block.kind) {
        case 'terminal': return true;
        case 'edit': return !!(block.oldText || block.newText || block.preview || block.path);
        case 'todo': return !!block.todos?.length;
        case 'canvas': return true;
        default: return !!(block.outputLines.length || block.path || block.pattern);
    }
}

const StepRow: React.FC<{ block: AgentToolBlock }> = memo(({ block }) => {
    const autoOpen = (block.kind === 'terminal' && (block.status === 'running' || block.status === 'error')) || block.kind === 'todo';
    const [open, setOpen] = useState<boolean | null>(null);
    const expanded = open ?? autoOpen;
    const detail = hasDetail(block);
    const meta = stepMeta(block);
    const statusIcon = block.status === 'running' ? 'loading' : block.status === 'error' ? 'error' : KIND_ICON[block.kind];

    return (
        <li className={`cx-step is-${block.status}`}>
            <span className="cx-step-dot"><Icon name={statusIcon} spin={block.status === 'running'} /></span>
            <button
                type="button"
                className="cx-step-line"
                onClick={() => detail && setOpen(!expanded)}
                aria-expanded={detail ? expanded : undefined}
                title={block.command || block.path || block.title}
            >
                <span className="cx-step-title"><InlineCodeText text={block.title} /></span>
                {meta && <span className="cx-step-meta">{meta}</span>}
                {detail && <Icon name="chevron-right" className="cx-step-caret" />}
            </button>
            {expanded && detail && (
                <div className="cx-step-detail">
                    {block.kind === 'terminal' && <Console block={block} />}
                    {block.kind === 'edit' && <Diff block={block} />}
                    {block.kind === 'todo' && <TodoList block={block} />}
                    {(block.kind === 'read' || block.kind === 'search' || block.kind === 'generic') && block.outputLines.length > 0 && (
                        <div className="cx-console">{block.outputLines.slice(-200).join('\n')}</div>
                    )}
                    {(block.path || block.kind === 'canvas') && (
                        <div className="cx-detail-row">
                            {block.path && (
                                <button type="button" className="cx-path-link" onClick={() => openPath(block.path)} title={block.path}>
                                    {basename(block.path)}
                                </button>
                            )}
                            {block.kind === 'search' && block.pattern && <span className="cx-tag">{block.pattern}</span>}
                            {block.kind === 'canvas' && block.canvasId && (
                                <button type="button" className="cx-btn" onClick={() => useStore.getState().openCanvasTab(block.canvasId!)}>
                                    <Icon name="link-external" /> Open canvas
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}
        </li>
    );
});

const ReconRow: React.FC<{ item: ReconSummary }> = ({ item }) => {
    const [open, setOpen] = useState(false);
    return (
        <li className="cx-step is-done">
            <span className="cx-step-dot"><Icon name="search-large" /></span>
            <button type="button" className="cx-step-line" onClick={() => setOpen(!open)} aria-expanded={open}>
                <span className="cx-step-title">Explored {item.count} items</span>
                <Icon name="chevron-right" className="cx-step-caret" />
            </button>
            {open && (
                <div className="cx-step-detail">
                    <ul className="cx-todo">
                        {item.labels.map((l, i) => <li key={i}><Icon name="dash" /><span className="cx-ellipsis"><InlineCodeText text={l} /></span></li>)}
                        {item.count > item.labels.length && <li className="cx-muted">…and {item.count - item.labels.length} more</li>}
                    </ul>
                </div>
            )}
        </li>
    );
};

/** Older engines report `steps` instead of tool blocks. */
function stepsToBlocks(steps: AgentStep[]): AgentToolBlock[] {
    return steps.map((s, i) => ({
        id: s.callId || `step-${i}-${s.name}`,
        kind: s.type === 'terminal' ? 'terminal' : s.type === 'filesystem' ? 'read' : 'generic',
        tool: s.name,
        title: s.summary || s.name.replace(/_/g, ' '),
        status: s.status === 'success' ? 'done' : s.status,
        ts: 0,
        outputLines: s.result ? String(s.result).split('\n').slice(0, 60) : [],
    }));
}

interface WorkLogProps {
    blocks: AgentToolBlock[];
    steps?: AgentStep[];
    live: boolean;
}

const WorkLog: React.FC<WorkLogProps> = ({ blocks, steps, live }) => {
    const all = useMemo(() => (blocks.length ? blocks : stepsToBlocks(steps || [])), [blocks, steps]);
    const display = useMemo(() => collapseToolBlocksForDisplay(all), [all]);
    const [open, setOpen] = useState<boolean | null>(null);
    const [showAll, setShowAll] = useState(false);
    if (!all.length) return null;

    const expanded = open ?? live;
    const edits = new Set(all.filter((b) => b.kind === 'edit' && b.path).map((b) => b.path)).size;
    const commands = all.filter((b) => b.kind === 'terminal').length;
    const failed = all.filter((b) => b.status === 'error').length;
    const running = all.some((b) => b.status === 'running');

    const hidden = live && !showAll ? Math.max(0, display.length - LIVE_TAIL) : 0;
    const visible = hidden ? display.slice(-LIVE_TAIL) : display;

    return (
        <div className="cx-log">
            <button type="button" className="cx-log-summary" onClick={() => setOpen(!expanded)} aria-expanded={expanded}>
                <Icon name={running ? 'loading' : 'checklist'} spin={running} />
                <span className="cx-grow cx-ellipsis">
                    {running ? 'Working' : 'Worked'} · {all.length} step{all.length === 1 ? '' : 's'}
                </span>
                {edits > 0 && <span className="cx-tag"><Icon name="edit" />{edits}</span>}
                {commands > 0 && <span className="cx-tag"><Icon name="terminal" />{commands}</span>}
                {failed > 0 && <span className="cx-tag tone-err"><Icon name="error" />{failed}</span>}
                <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
            </button>
            {expanded && (
                <div className="cx-log-body">
                    {hidden > 0 && (
                        <button type="button" className="cx-log-more" onClick={() => setShowAll(true)}>
                            Show {hidden} earlier step{hidden === 1 ? '' : 's'}
                        </button>
                    )}
                    <ol className="cx-steps">
                        {visible.map((b) => (isRecon(b) ? <ReconRow key={b.id} item={b} /> : <StepRow key={b.id} block={b} />))}
                    </ol>
                </div>
            )}
        </div>
    );
};

export default memo(WorkLog);
