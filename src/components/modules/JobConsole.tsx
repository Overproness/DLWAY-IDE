// Shared log viewer for CLI-orchestrating module jobs (Lighthouse, DVC,
// MLflow, OWASP Dependency-Check, …). Every job-driven panel embeds this
// instead of rolling its own console.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ModuleJobLine } from '../../application/modules/useModuleJob';
import type { JobState } from '../../domain/modules/jobs';
import { formatElapsed } from '../../application/modules/moduleJobUtils';

function stateLabel(state: JobState | null): string {
    switch (state) {
        case 'running': return 'Running…';
        case 'succeeded': return 'Succeeded';
        case 'failed': return 'Failed';
        case 'cancelled': return 'Cancelled';
        case 'timed_out': return 'Timed out';
        default: return 'Idle';
    }
}

function stateColor(state: JobState | null): string {
    switch (state) {
        case 'running': return 'var(--color-accent-blue, #60a5fa)';
        case 'succeeded': return 'var(--color-accent-green, #4ade80)';
        case 'failed': return 'var(--color-accent-red, #f87171)';
        case 'cancelled': return 'var(--color-text-muted)';
        case 'timed_out': return 'var(--color-accent-yellow, #fbbf24)';
        default: return 'var(--color-text-muted)';
    }
}

export interface JobConsoleProps {
    state: JobState | null;
    lines: ModuleJobLine[];
    startedAt?: number | null;
    onCancel?: () => void;
    busy?: boolean;
}

const JobConsole: React.FC<JobConsoleProps> = ({ state, lines, startedAt, onCancel, busy }) => {
    const [stickToBottom, setStickToBottom] = useState(true);
    const [elapsed, setElapsed] = useState(0);
    const scrollRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!startedAt || state !== 'running') return;
        const id = setInterval(() => setElapsed(Date.now() - startedAt), 500);
        return () => clearInterval(id);
    }, [startedAt, state]);

    useEffect(() => {
        if (stickToBottom && scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
    }, [lines, stickToBottom]);

    const elapsedLabel = useMemo(() => formatElapsed(elapsed), [elapsed]);

    const copyLog = () => {
        const text = lines.map((l) => l.text).join('\n');
        navigator.clipboard?.writeText(text).catch(() => {});
    };

    return (
        <div
            style={{
                display: 'flex',
                flexDirection: 'column',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                background: 'var(--color-surface-raised)',
                minHeight: 0,
                flex: 1,
            }}
        >
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '4px 8px',
                    borderBottom: '1px solid var(--color-border)',
                    fontSize: 11,
                    flexShrink: 0,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: stateColor(state), fontWeight: 600 }}>{stateLabel(state)}</span>
                    {startedAt != null && <span style={{ opacity: 0.6 }}>{elapsedLabel}</span>}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, opacity: 0.7 }}>
                        <input
                            type="checkbox"
                            checked={stickToBottom}
                            onChange={(e) => setStickToBottom(e.target.checked)}
                        />
                        Auto-scroll
                    </label>
                    <button type="button" className="settings-button" onClick={copyLog}>
                        Copy log
                    </button>
                    {busy && onCancel && (
                        <button type="button" className="settings-button danger" onClick={onCancel}>
                            Cancel
                        </button>
                    )}
                </div>
            </div>
            <div
                ref={scrollRef}
                onScroll={(e) => {
                    const el = e.currentTarget;
                    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                    setStickToBottom(atBottom);
                }}
                style={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: 'auto',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11,
                    padding: '6px 8px',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all',
                }}
            >
                {lines.length === 0 && (
                    <div style={{ opacity: 0.4 }}>No output yet.</div>
                )}
                {lines.map((l, i) => (
                    <div
                        key={i}
                        style={{
                            color: l.stream === 'err' ? 'var(--color-accent-yellow, #fbbf24)' : 'var(--color-text)',
                        }}
                    >
                        {l.text}
                    </div>
                ))}
            </div>
        </div>
    );
};

export default JobConsole;
