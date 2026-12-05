// Experiment Tracker panel — browses MLflow (local filesystem or SQLite
// store), and runs the retired PyTorch ML Studio left in .dlway/ml/runs. Every backend here is auto-detected and
// zero-config (mlflow-server/wandb are a documented v1 cut — see
// domain/modules/experiments.ts). See catalog/plans/26-mlflow-tracker.md.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { experimentTrackerRepository } from '../../../infrastructure/modules/experiments';
import type { Experiment, Run, TrackerBackend } from '../../../domain/modules/experiments';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import RunsTable from './RunsTable';
import RunDetailDrawer from './RunDetailDrawer';
import CompareView from './CompareView';
import LeaderboardView from './LeaderboardView';

const MODULE_ID = 'mlflow-tracker';
type ViewId = 'runs' | 'compare' | 'leaderboard';

const BACKEND_LABELS: Record<TrackerBackend, string> = {
    'ml-studio': 'Old ML Studio runs',
    'mlflow-local': 'MLflow (local)',
    'mlflow-sqlite': 'MLflow (SQLite)',
    'mlflow-server': 'MLflow (server)',
    wandb: 'Weights & Biases',
};

// Local MLflow first, then SQLite, then whatever the retired ML Studio left on disk (decision D-23).
// The Model Builder's own training runs are on the Studio's Training page.
const BACKEND_PRIORITY: TrackerBackend[] = ['mlflow-local', 'mlflow-sqlite', 'ml-studio'];

const ExperimentTrackerPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [backends, setBackends] = useState<TrackerBackend[]>([]);
    const [backend, setBackend] = useState<TrackerBackend | null>(null);
    const [sqlitePath, setSqlitePath] = useState<string | null>(null);
    const [experiments, setExperiments] = useState<Experiment[]>([]);
    const [experimentId, setExperimentId] = useState<string | null>(null);
    const [runs, setRuns] = useState<Run[]>([]);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [openRun, setOpenRun] = useState<Run | null>(null);
    const [view, setView] = useState<ViewId>('runs');
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!open || !activeRoot) return;
        experimentTrackerRepository
            .detect(activeRoot)
            .then((detected) => {
                setBackends(detected);
                const preferred = BACKEND_PRIORITY.find((b) => detected.includes(b)) ?? detected[0] ?? null;
                setBackend(preferred);
            })
            .catch((e) => setError(String(e)));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    useEffect(() => {
        if (!activeRoot || !backend) return;
        setExperiments([]);
        setExperimentId(null);
        setRuns([]);
        setSelectedIds(new Set());

        const loadExperiments = (path: string | null) => {
            experimentTrackerRepository
                .listExperiments(activeRoot, backend, path ?? undefined)
                .then((exps) => {
                    setExperiments(exps);
                    setExperimentId(exps[0]?.id ?? null);
                })
                .catch((e) => setError(String(e)));
        };

        if (backend === 'mlflow-sqlite') {
            experimentTrackerRepository
                .defaultSqlitePath(activeRoot)
                .then((path) => {
                    setSqlitePath(path);
                    loadExperiments(path);
                })
                .catch((e) => setError(String(e)));
        } else {
            setSqlitePath(null);
            loadExperiments(null);
        }
    }, [activeRoot, backend]);

    useEffect(() => {
        if (!activeRoot || !backend || !experimentId) return;
        experimentTrackerRepository
            .listRuns(activeRoot, backend, experimentId, sqlitePath ?? undefined)
            .then(setRuns)
            .catch((e) => setError(String(e)));
    }, [activeRoot, backend, experimentId, sqlitePath]);

    const toggleSelect = useCallback((id: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    const selectedRuns = useMemo(() => runs.filter((r) => selectedIds.has(r.id)), [runs, selectedIds]);
    const status = backend ? `${BACKEND_LABELS[backend]} · ${runs.length} run${runs.length === 1 ? '' : 's'}` : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Experiment Tracker"
            codicon="graph-line"
            status={status}
            actions={
                <>
                    {backends.length > 1 && (
                        <select className="settings-select" style={{ fontSize: 11 }} value={backend ?? ''} onChange={(e) => setBackend(e.target.value as TrackerBackend)}>
                            {backends.map((b) => (
                                <option key={b} value={b}>
                                    {BACKEND_LABELS[b]}
                                </option>
                            ))}
                        </select>
                    )}
                    {experiments.length > 1 && (
                        <select className="settings-select" style={{ fontSize: 11 }} value={experimentId ?? ''} onChange={(e) => setExperimentId(e.target.value)}>
                            {experiments.map((exp) => (
                                <option key={exp.id} value={exp.id}>
                                    {exp.name} ({exp.runCount})
                                </option>
                            ))}
                        </select>
                    )}
                    <PanelTabs
                        tabs={[
                            { id: 'runs', label: 'Runs' },
                            { id: 'compare', label: `Compare (${selectedIds.size})` },
                            { id: 'leaderboard', label: 'Leaderboard' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="graph-line" message="Open a folder to use the Experiment Tracker." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && backends.length === 0 && (
                <PanelEmptyState
                    codicon="graph-line"
                    message="No experiment data found yet. Point this workspace at an mlruns/ directory or an MLflow SQLite store. Model Builder runs are on the Studio's Training page."
                />
            )}
            {activeRoot && backend && (
                <div style={{ height: '100%', position: 'relative', overflow: 'hidden' }}>
                    {view === 'runs' && <RunsTable runs={runs} selected={selectedIds} onToggleSelect={toggleSelect} onOpenRun={setOpenRun} />}
                    {view === 'compare' && <CompareView runs={selectedRuns} />}
                    {view === 'leaderboard' && <LeaderboardView runs={runs} onOpenRun={setOpenRun} />}
                    {openRun && activeRoot && (
                        <RunDetailDrawer root={activeRoot} backend={backend} sqlitePath={sqlitePath ?? undefined} run={openRun} onClose={() => setOpenRun(null)} />
                    )}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default ExperimentTrackerPanel;
