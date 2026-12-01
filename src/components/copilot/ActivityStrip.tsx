// One line that says what the agent is doing right now, with run controls.
import React, { useEffect, useState } from 'react';
import { useStore } from '../../store';
import { useChatRuntime } from '../../application/chat/chatPanelRuntime';
import { stopAgent } from '../../application/agent/stopAgent';
import { pauseAgent } from '../../application/agent/pauseAgent';
import { resumeAgent } from '../../application/agent/resumeAgent';
import { formatClock } from '../../domain/chat/chatFormat';
import { Icon, IconButton, InlineCodeText } from './primitives';

const PHASES = ['ANALYZE', 'PLAN', 'EXECUTE', 'VERIFY', 'REPORT'] as const;
const PHASE_LABEL: Record<string, string> = {
    ANALYZE: 'Analyzing', PLAN: 'Planning', EXECUTE: 'Executing', VERIFY: 'Verifying', REPORT: 'Reporting',
};

/** Best description of the current step, most specific first. */
export function useActivityLabel(): string {
    const blocks = useStore((s) => s.agentToolBlocks);
    const action = useStore((s) => s.agentCurrentAction);
    const phase = useStore((s) => s.currentPhase);
    const inference = useChatRuntime((s) => s.inference);
    const running = [...blocks].reverse().find((b) => b.status === 'running');
    if (running) return running.title;
    if (action) return action;
    if (inference?.status === 'loading') return `Loading model${inference.progress ? ` · ${Math.round(inference.progress)}%` : '…'}`;
    if (phase && phase !== 'IDLE') return `${PHASE_LABEL[phase] || phase}…`;
    return 'Thinking…';
}

const ActivityStrip: React.FC<{ showStop?: boolean }> = ({ showStop = true }) => {
    const thinking = useStore((s) => s.isAgentThinking);
    const paused = useStore((s) => s.isAgentPaused);
    const continuous = useStore((s) => s.isContinuousMode);
    const phase = useStore((s) => s.currentPhase);
    const verify = useChatRuntime((s) => s.verify);
    const inference = useChatRuntime((s) => s.inference);
    const label = useActivityLabel();
    const [startedAt, setStartedAt] = useState<number | null>(null);
    const [, tick] = useState(0);

    const active = thinking || paused;
    useEffect(() => {
        if (active) setStartedAt((t) => t ?? Date.now());
        else setStartedAt(null);
    }, [active]);
    useEffect(() => {
        if (!active || paused) return;
        const t = setInterval(() => tick((n) => n + 1), 1000);
        return () => clearInterval(t);
    }, [active, paused]);

    if (!active) return null;
    const phaseIdx = PHASES.indexOf(phase as typeof PHASES[number]);

    return (
        <div className={`cx-activity${paused ? ' is-paused' : ''}`} role="status">
            <span className="cx-phases" title={phaseIdx >= 0 ? PHASE_LABEL[phase] : 'Working'} aria-hidden>
                {PHASES.map((p, i) => (
                    <span key={p} className={`cx-phase${phaseIdx > i ? ' is-past' : ''}${phaseIdx === i ? ' is-now' : ''}`} />
                ))}
            </span>
            <span className="cx-activity-label cx-ellipsis">
                {paused ? 'Paused' : <InlineCodeText text={label} />}
            </span>
            {verify && (
                <span className={`cx-tag ${verify.passed ? 'tone-ok' : 'tone-warn'}`} title={verify.title}>
                    <Icon name={verify.passed ? 'pass' : 'warning'} />{verify.passed ? 'verified' : 'fixing'}
                </span>
            )}
            {inference?.status === 'generating' && inference.tokensPerSec > 0 && (
                <span className="cx-activity-clock">{inference.tokensPerSec.toFixed(0)} tok/s</span>
            )}
            {continuous && (
                <button type="button" className="cx-tag tone-info" style={{ border: 0 }} title="Continuous mode — click to finish after this step" onClick={() => useStore.getState().setContinuousMode(false)}>
                    <Icon name="sync" />loop
                </button>
            )}
            {startedAt && <span className="cx-activity-clock">{formatClock(Date.now() - startedAt)}</span>}
            <IconButton
                icon={paused ? 'debug-continue' : 'debug-pause'}
                label={paused ? 'Resume' : 'Pause'}
                onClick={() => void (paused ? resumeAgent() : pauseAgent())}
            />
            {showStop && <IconButton icon="debug-stop" label="Stop" onClick={() => void stopAgent()} />}
        </div>
    );
};

export default ActivityStrip;
