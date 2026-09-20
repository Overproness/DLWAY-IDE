// Run history + a live/completed run's node-state graph (reuses the same
// PipelineDag/StepNode components as the editor, colored by node status).
// Only the currently-executing step's console is live — completed steps
// show their final status only (no historical log replay in this
// version; the job runner's own log files aren't re-read after the fact).

import React, { useMemo, useState } from 'react';
import type { Pipeline, PipelineRun } from '../../../domain/modules/pipelines';
import PipelineDag from './PipelineDag';

export interface RunsViewProps {
    pipeline: Pipeline;
    runs: PipelineRun[];
    activeRun: PipelineRun | null;
}

const RunsView: React.FC<RunsViewProps> = ({ pipeline, runs, activeRun }) => {
    const [selectedRunId, setSelectedRunId] = useState<string | null>(activeRun?.id ?? runs[0]?.id ?? null);
    const shown = useMemo(() => (activeRun && activeRun.id === selectedRunId ? activeRun : runs.find((r) => r.id === selectedRunId)) ?? activeRun ?? runs[0] ?? null, [runs, activeRun, selectedRunId]);

    if (!shown) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No runs yet — click Run in the Editor tab.</div>;
    }

    const nodeStatuses = Object.fromEntries(Object.entries(shown.nodeStates).map(([id, s]) => [id, s.status]));

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 12px', borderBottom: '1px solid var(--color-border)' }}>
                <select className="settings-select" style={{ fontSize: 11 }} value={shown.id} onChange={(e) => setSelectedRunId(e.target.value)}>
                    {(activeRun && !runs.some((r) => r.id === activeRun.id) ? [activeRun, ...runs] : runs).map((r) => (
                        <option key={r.id} value={r.id}>
                            run-{r.id.slice(0, 8)} · {r.status} · {new Date(r.startedAt).toLocaleString()}
                        </option>
                    ))}
                </select>
                <span style={{ fontSize: 11, opacity: 0.7 }}>{shown.status}</span>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                <PipelineDag steps={pipeline.steps} edges={pipeline.edges} selectedId={null} onSelect={() => {}} onConnect={() => {}} nodeStatuses={nodeStatuses} readOnly />
            </div>
        </div>
    );
};

export default RunsView;
