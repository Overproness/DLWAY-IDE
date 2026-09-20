// AutoML panel — native sweep (reuses ML Studio's own hpo command) plus
// FLAML/auto-sklearn/H2O (generated scripts via the shared job runner).
// See catalog/plans/30-automl.md.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { automlRepository } from '../../../infrastructure/modules/automl';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import { runMlHpo } from '../../../application/ml/mlStudio';
import {
    buildRunScriptJobSpec,
    generateScriptForEngine,
    nativeSweepCommandPreview,
    resolveBudgetSeconds,
    resolveNativeTrials,
    validateConfig,
} from '../../../application/modules/automl/service';
import type { AutoMlCapabilities, AutoMlConfig, AutoMlRun, LeaderboardEntry } from '../../../domain/modules/automl';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import SetupView from './SetupView';
import LeaderboardView from './LeaderboardView';
import ModelDetailView from './ModelDetailView';
import ScriptView from './ScriptView';

const MODULE_ID = 'automl';
type ViewId = 'setup' | 'leaderboard' | 'model' | 'script';

const DEFAULT_CONFIG: AutoMlConfig = {
    engine: 'native',
    datasetPath: '',
    task: 'classification',
    target: '',
    budget: { kind: 'trials', value: 9 },
    metric: 'accuracy',
    cvFolds: 5,
};

const AutoMlPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const setLayoutMode = useStore((s) => s.setLayoutMode);
    const open = activeModulePanel === MODULE_ID;

    const [capabilities, setCapabilities] = useState<AutoMlCapabilities | null>(null);
    const [config, setConfig] = useState<AutoMlConfig>(DEFAULT_CONFIG);
    const [nativeMode, setNativeMode] = useState<'grid' | 'random' | 'optuna'>('random');
    const [currentRun, setCurrentRun] = useState<AutoMlRun | null>(null);
    const [selectedEntry, setSelectedEntry] = useState<LeaderboardEntry | null>(null);
    const [scriptCode, setScriptCode] = useState('');
    const [view, setView] = useState<ViewId>('setup');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [message, setMessage] = useState<string | null>(null);

    const job = useModuleJob(MODULE_ID);
    const pendingRunRef = useRef<{ runId: string; leaderboardPath: string } | null>(null);

    useEffect(() => {
        if (!open) return;
        automlRepository.detect().then(setCapabilities).catch((e) => setError(String(e)));
    }, [open]);

    const errors = validateConfig(config, []);

    const runSearch = useCallback(async () => {
        if (!activeRoot || errors.length > 0) return;
        setBusy(true);
        setError(null);
        setMessage(null);
        try {
            const run = await automlRepository.createRun(activeRoot, config);
            if (config.engine === 'native') {
                const trials = resolveNativeTrials(config.budget);
                setScriptCode(nativeSweepCommandPreview(activeRoot, nativeMode, trials));
                await runMlHpo(activeRoot, nativeMode, trials);
                const leaderboard = await automlRepository.readNativeHpoResults(activeRoot);
                const updated = await automlRepository.saveLeaderboard(activeRoot, run.id, leaderboard);
                setCurrentRun(updated);
                setView('leaderboard');
            } else {
                const leaderboardPath = `${activeRoot}/.dlway/modules/automl/runs/${run.id}/leaderboard.json`;
                const code = generateScriptForEngine(config.engine, {
                    datasetPath: config.datasetPath,
                    task: config.task,
                    target: config.target,
                    budgetSeconds: resolveBudgetSeconds(config.budget),
                    metric: config.metric,
                    leaderboardPath,
                });
                setScriptCode(code);
                const scriptPath = await automlRepository.writeScript(activeRoot, run.id, code);
                pendingRunRef.current = { runId: run.id, leaderboardPath };
                setCurrentRun(run);
                await job.start(buildRunScriptJobSpec(capabilities?.pythonExecutable ?? 'python3', activeRoot, scriptPath));
            }
        } catch (e) {
            setError(String(e));
        } finally {
            if (config.engine === 'native') setBusy(false);
        }
    }, [activeRoot, config, nativeMode, errors.length, job, capabilities]);

    useEffect(() => {
        if (!activeRoot || job.state !== 'succeeded' || !pendingRunRef.current) return;
        const { runId, leaderboardPath } = pendingRunRef.current;
        pendingRunRef.current = null;
        automlRepository
            .readGenericLeaderboard(leaderboardPath)
            .then((leaderboard) => automlRepository.saveLeaderboard(activeRoot, runId, leaderboard))
            .then((updated) => {
                setCurrentRun(updated);
                setView('leaderboard');
            })
            .catch((e) => setError(String(e)))
            .finally(() => setBusy(false));
    }, [job.state, activeRoot]);

    useEffect(() => {
        if (job.state === 'failed' || job.state === 'cancelled') {
            pendingRunRef.current = null;
            setBusy(false);
        }
    }, [job.state]);

    const promote = useCallback(
        (entry: LeaderboardEntry) => {
            if (!activeRoot || !currentRun) return;
            automlRepository
                .promote(activeRoot, currentRun.id, entry.modelId)
                .then((result) => {
                    setMessage(result.message);
                    if (result.promoted) setLayoutMode('ml-studio');
                })
                .catch((e) => setError(String(e)));
        },
        [activeRoot, currentRun, setLayoutMode],
    );

    const status = currentRun
        ? `${config.engine} · ${currentRun.leaderboard.length} result${currentRun.leaderboard.length === 1 ? '' : 's'}${currentRun.leaderboard[0] ? ` · best ${currentRun.leaderboard[0].metric.toFixed(3)}` : ''}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="AutoML"
            codicon="beaker"
            status={status}
            actions={
                <PanelTabs
                    tabs={[
                        { id: 'setup', label: 'Setup' },
                        { id: 'leaderboard', label: 'Leaderboard' },
                        { id: 'model', label: 'Model' },
                        { id: 'script', label: 'Script' },
                    ]}
                    active={view}
                    onChange={(id) => setView(id as ViewId)}
                />
            }
        >
            {!activeRoot && <PanelEmptyState codicon="beaker" message="Open a folder to use AutoML." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && message && !error && <PanelErrorBanner message={message} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                        {view === 'setup' && (
                            <SetupView
                                capabilities={capabilities}
                                config={config}
                                onChange={setConfig}
                                nativeMode={nativeMode}
                                onNativeModeChange={setNativeMode}
                                errors={errors}
                                onRun={runSearch}
                                busy={busy || job.busy}
                            />
                        )}
                        {view === 'leaderboard' && <LeaderboardView leaderboard={currentRun?.leaderboard ?? []} onSelect={setSelectedEntry} onPromote={promote} selectedModelId={selectedEntry?.modelId} />}
                        {view === 'model' && <ModelDetailView entry={selectedEntry} />}
                        {view === 'script' && <ScriptView engine={config.engine} code={scriptCode} />}
                    </div>
                    {job.state && (
                        <div style={{ height: 160, flexShrink: 0, borderTop: '1px solid var(--color-border)' }}>
                            <JobConsole state={job.state} lines={job.lines} busy={job.busy} onCancel={job.cancel} />
                        </div>
                    )}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default AutoMlPanel;
