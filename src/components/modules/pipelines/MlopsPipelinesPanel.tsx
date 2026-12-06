// MLOps Pipelines panel — the Track E composer. Native runner executes
// steps for real (sequentially, reusing plans 25/27/29/30's own
// repositories/JobSpec builders); KFP/TFX targets generate transparent,
// editable code but submission to a cluster isn't wired up in this
// version (documented — see GeneratedCodeView). See
// catalog/plans/31-mlops-pipelines.md.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { pipelinesRepository } from '../../../infrastructure/modules/pipelines';
import { monitoringRepository } from '../../../infrastructure/modules/monitoring';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import { automlRepository } from '../../../infrastructure/modules/automl';
import { portableRepository } from '../../../infrastructure/modules/portable';
import { buildRunScriptJobSpec, generateScriptForEngine, resolveBudgetSeconds } from '../../../application/modules/automl/service';
import { generateKfpPipeline, generateNativeManifest, generateTfxPipeline, PIPELINE_TEMPLATES, resolveStepExecution, validateDag } from '../../../application/modules/pipelines/service';
import type { JobSpec } from '../../../domain/modules/jobs';
import type { NodeState, Pipeline, PipelineRun, PipelineStep, PipelineStepKind, PipelinesCapabilities } from '../../../domain/modules/pipelines';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import StepPalette from './StepPalette';
import PipelineDag from './PipelineDag';
import StepInspector from './StepInspector';
import GeneratedCodeView from './GeneratedCodeView';
import RunsView from './RunsView';
import { PythonNote } from '../PythonNote';

const MODULE_ID = 'mlops-pipelines';
type ViewId = 'editor' | 'code' | 'runs';

function blankPipeline(): Pipeline {
    return { id: `pipeline-${Date.now()}`, name: 'new-pipeline', target: 'native', steps: [], edges: [] };
}

function newStepId(steps: PipelineStep[]): string {
    return `step-${steps.length + 1}-${Math.random().toString(36).slice(2, 6)}`;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

const MlopsPipelinesPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [capabilities, setCapabilities] = useState<PipelinesCapabilities | null>(null);
    const [pipelines, setPipelines] = useState<Pipeline[]>([]);
    const [pipeline, setPipeline] = useState<Pipeline>(blankPipeline());
    const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
    const [runs, setRuns] = useState<PipelineRun[]>([]);
    const [activeRun, setActiveRun] = useState<PipelineRun | null>(null);
    const [view, setView] = useState<ViewId>('editor');
    const [busy, setBusy] = useState(false);
    const [writing, setWriting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const job = useModuleJob(MODULE_ID);
    const jobResolverRef = useRef<((succeeded: boolean) => void) | null>(null);

    useEffect(() => {
        if (!open) return;
        pipelinesRepository.detect(activeRoot).then(setCapabilities).catch((e) => setError(String(e)));
    }, [open, activeRoot]);

    const refreshPipelines = useCallback(() => {
        if (!activeRoot) return;
        pipelinesRepository.list(activeRoot).then(setPipelines).catch((e) => setError(String(e)));
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        refreshPipelines();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const refreshRuns = useCallback(() => {
        if (!activeRoot) return;
        pipelinesRepository.runs(activeRoot, pipeline.id).then(setRuns).catch(() => {});
    }, [activeRoot, pipeline.id]);

    useEffect(() => {
        refreshRuns();
    }, [refreshRuns]);

    useEffect(() => {
        if (!jobResolverRef.current) return;
        if (job.state === 'succeeded') {
            jobResolverRef.current(true);
            jobResolverRef.current = null;
        } else if (job.state === 'failed' || job.state === 'cancelled' || job.state === 'timed_out') {
            jobResolverRef.current(false);
            jobResolverRef.current = null;
        }
    }, [job.state]);

    const runJobAndWait = useCallback(
        (spec: Omit<JobSpec, 'module_id'>) =>
            new Promise<boolean>((resolve) => {
                jobResolverRef.current = resolve;
                void job.start(spec);
            }),
        [job],
    );

    const validation = useMemo(() => validateDag(pipeline.steps, pipeline.edges), [pipeline.steps, pipeline.edges]);
    const generatedCode = useMemo(() => {
        if (validation.errors.length > 0) return '';
        if (pipeline.target === 'kfp') return generateKfpPipeline(pipeline, validation.order);
        if (pipeline.target === 'tfx') return generateTfxPipeline(pipeline, validation.order);
        return generateNativeManifest(pipeline, validation.order);
    }, [pipeline, validation]);

    const savePipeline = useCallback(
        (next: Pipeline) => {
            setPipeline(next);
            if (!activeRoot) return;
            pipelinesRepository.save(activeRoot, next).then(refreshPipelines).catch((e) => setError(String(e)));
        },
        [activeRoot, refreshPipelines],
    );

    const addStep = useCallback(
        (kind: PipelineStepKind) => {
            const id = newStepId(pipeline.steps);
            const step: PipelineStep = { id, kind, name: kind, params: {}, inputs: [], outputs: [] };
            savePipeline({ ...pipeline, steps: [...pipeline.steps, step] });
            setSelectedStepId(id);
        },
        [pipeline, savePipeline],
    );

    const updateStep = useCallback(
        (updated: PipelineStep) => {
            savePipeline({ ...pipeline, steps: pipeline.steps.map((s) => (s.id === updated.id ? updated : s)) });
        },
        [pipeline, savePipeline],
    );

    const removeStep = useCallback(
        (id: string) => {
            savePipeline({ ...pipeline, steps: pipeline.steps.filter((s) => s.id !== id), edges: pipeline.edges.filter((e) => e.from !== id && e.to !== id) });
            setSelectedStepId((sel) => (sel === id ? null : sel));
        },
        [pipeline, savePipeline],
    );

    const connectSteps = useCallback(
        (from: string, to: string) => {
            if (pipeline.edges.some((e) => e.from === from && e.to === to)) return;
            savePipeline({ ...pipeline, edges: [...pipeline.edges, { from, to }] });
        },
        [pipeline, savePipeline],
    );

    const loadPipeline = useCallback(
        (id: string) => {
            if (!activeRoot) return;
            pipelinesRepository.get(activeRoot, id).then((loaded) => {
                setPipeline(loaded);
                setSelectedStepId(null);
            }).catch((e) => setError(String(e)));
        },
        [activeRoot],
    );

    const applyTemplate = useCallback((templateId: string) => {
        const template = PIPELINE_TEMPLATES[templateId];
        if (!template) return;
        setPipeline({ ...JSON.parse(JSON.stringify(template)), id: `pipeline-${Date.now()}` });
        setSelectedStepId(null);
    }, []);

    const writeGeneratedCode = useCallback(async () => {
        if (!activeRoot || !generatedCode) return;
        setWriting(true);
        try {
            await pipelinesRepository.writeGeneratedCode(activeRoot, pipeline.id, pipeline.target === 'kfp' ? 'pipeline.py' : 'pipeline_tfx.py', generatedCode);
        } catch (e) {
            setError(String(e));
        } finally {
            setWriting(false);
        }
    }, [activeRoot, pipeline.id, pipeline.target, generatedCode]);

    const runPipeline = useCallback(async () => {
        if (!activeRoot || pipeline.target !== 'native' || validation.errors.length > 0) return;
        setBusy(true);
        setError(null);

        const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const nodeStates: Record<string, NodeState> = {};
        for (const id of validation.order) nodeStates[id] = { status: 'pending' };
        let run: PipelineRun = { id: runId, pipelineId: pipeline.id, status: 'running', startedAt: new Date().toISOString(), nodeStates, artifacts: [] };
        setActiveRun(run);
        await pipelinesRepository.saveRun(activeRoot, run).catch(() => {});

        const byId = new Map(pipeline.steps.map((s) => [s.id, s]));
        let blocked = false;

        for (const id of validation.order) {
            const step = byId.get(id)!;
            if (blocked) {
                run = { ...run, nodeStates: { ...run.nodeStates, [id]: { status: 'blocked' } } };
                setActiveRun(run);
                continue;
            }
            run = { ...run, nodeStates: { ...run.nodeStates, [id]: { status: 'running' } } };
            setActiveRun(run);

            const execution = resolveStepExecution(step, activeRoot, capabilities?.pythonExecutable ?? 'python3');
            let ok = false;
            try {
                if (execution.kind === 'job') {
                    ok = await runJobAndWait(execution.spec);
                } else if (execution.kind === 'model-builder-train') {
                    // The design's PyTorch runner, as the Model Builder's Train starts it; the step ends when the process does.
                    const started = await portableRepository.start({ path: activeRoot, designId: execution.designId, device: execution.device });
                    const runId = started.run.runId;
                    while ((await portableRepository.running()).some((key) => key.endsWith(`::${runId}`))) await sleep(2000);
                    const info = (await portableRepository.runs(activeRoot)).find((r) => r.id === runId);
                    ok = info?.state === 'finished' && info.status === 'completed';
                    if (!ok) setError(info?.note ?? `Training run ${runId} ended ${info?.status ?? info?.state ?? 'without a run.json'}: see dlway/runs/${runId}/desktop.log.`);
                } else if (execution.kind === 'monitoring-score') {
                    await monitoringRepository.scoreBatch(activeRoot, execution.monitorId, execution.dataPath, execution.labelsPath, execution.predsPath);
                    ok = true;
                } else if (execution.kind === 'automl') {
                    // The AutoML panel's own path: a run, its generated script through the job runner, then its leaderboard.
                    const { config } = execution;
                    const automlRun = await automlRepository.createRun(activeRoot, config);
                    const leaderboardPath = `${activeRoot}/.dlway/modules/automl/runs/${automlRun.id}/leaderboard.json`;
                    const code = generateScriptForEngine(config.engine, {
                        datasetPath: config.datasetPath,
                        task: config.task,
                        target: config.target,
                        budgetSeconds: resolveBudgetSeconds(config.budget),
                        metric: config.metric,
                        leaderboardPath,
                    });
                    const scriptPath = await automlRepository.writeScript(activeRoot, automlRun.id, code);
                    ok = await runJobAndWait(buildRunScriptJobSpec(capabilities?.pythonExecutable ?? 'python3', activeRoot, scriptPath));
                    if (ok) await automlRepository.saveLeaderboard(activeRoot, automlRun.id, await automlRepository.readGenericLeaderboard(leaderboardPath));
                } else {
                    setError(execution.reason);
                    ok = false;
                }
            } catch (e) {
                setError(String(e));
                ok = false;
            }

            run = { ...run, nodeStates: { ...run.nodeStates, [id]: { status: ok ? 'done' : 'failed' } } };
            setActiveRun(run);
            await pipelinesRepository.saveRun(activeRoot, run).catch(() => {});
            if (!ok) blocked = true;
        }

        run = { ...run, status: blocked ? 'failed' : 'success' };
        setActiveRun(run);
        await pipelinesRepository.saveRun(activeRoot, run).catch(() => {});
        refreshRuns();
        setBusy(false);
        setView('runs');
    }, [activeRoot, pipeline, validation, capabilities, runJobAndWait, refreshRuns]);

    const selectedStep = pipeline.steps.find((s) => s.id === selectedStepId) ?? null;
    const status = `${pipeline.target} · ${pipeline.steps.length} step${pipeline.steps.length === 1 ? '' : 's'}${runs[0] ? ` · last run: ${runs[0].status}` : ''}`;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="MLOps Pipelines"
            codicon="type-hierarchy"
            status={status}
            actions={
                <>
                    {pipelines.length > 0 && (
                        <select className="settings-select" style={{ fontSize: 11 }} value={pipeline.id} onChange={(e) => loadPipeline(e.target.value)}>
                            <option value={pipeline.id}>{pipeline.name} (current)</option>
                            {pipelines.filter((p) => p.id !== pipeline.id).map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    )}
                    <select className="settings-select" style={{ fontSize: 11 }} value="" onChange={(e) => e.target.value && applyTemplate(e.target.value)}>
                        <option value="">Template…</option>
                        <option value="train-evaluate-deploy">train → evaluate → deploy</option>
                        <option value="dvc-train-monitor">DVC pull → train → monitor</option>
                        <option value="dvc-automl">DVC pull → AutoML search</option>
                    </select>
                    <select className="settings-select" style={{ fontSize: 11 }} value={pipeline.target} onChange={(e) => savePipeline({ ...pipeline, target: e.target.value as Pipeline['target'] })}>
                        <option value="native">Native</option>
                        <option value="kfp">KFP</option>
                        <option value="tfx">TFX</option>
                    </select>
                    <PythonNote path={capabilities?.pythonExecutable} style={{ maxWidth: 260 }} />
                    <button
                        type="button"
                        className="settings-button success"
                        disabled={busy || pipeline.target !== 'native' || validation.errors.length > 0}
                        title={pipeline.target !== 'native' ? 'Only the Native target runs from this panel — see Generated Code.' : undefined}
                        onClick={runPipeline}
                    >
                        {busy ? 'Running…' : 'Run'}
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'editor', label: 'Editor' },
                            { id: 'code', label: 'Generated Code' },
                            { id: 'runs', label: 'Runs' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="type-hierarchy" message="Open a folder to use MLOps Pipelines." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                        {view === 'editor' && (
                            <div style={{ height: '100%', display: 'flex' }}>
                                <StepPalette onAdd={addStep} />
                                <div style={{ flex: 1, minHeight: 0 }}>
                                    <PipelineDag steps={pipeline.steps} edges={pipeline.edges} selectedId={selectedStepId} onSelect={setSelectedStepId} onConnect={connectSteps} />
                                </div>
                                <StepInspector step={selectedStep} onChange={updateStep} onRemove={removeStep} />
                            </div>
                        )}
                        {view === 'code' && <GeneratedCodeView target={pipeline.target} code={generatedCode} validationErrors={validation.errors} onWrite={writeGeneratedCode} writing={writing} />}
                        {view === 'runs' && <RunsView pipeline={pipeline} runs={runs} activeRun={activeRun} />}
                    </div>
                    {job.state && (
                        <div style={{ height: 140, flexShrink: 0, borderTop: '1px solid var(--color-border)' }}>
                            <JobConsole state={job.state} lines={job.lines} busy={job.busy} onCancel={job.cancel} />
                        </div>
                    )}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default MlopsPipelinesPanel;
