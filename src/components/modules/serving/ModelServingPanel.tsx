// Model Serving panel — package a model, launch it locally (native
// stdlib server / TorchServe), test it, and generate deploy configs. See
// catalog/plans/27-model-serving.md.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { servingRepository } from '../../../infrastructure/modules/serving';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import {
    buildArchiverArgs,
    buildArchiverJobSpec,
    buildNativeStartJobSpec,
    buildTorchserveStartJobSpec,
    generateNativeRequirements,
    generateNativeServeScript,
    generateTfServingConfig,
    generateTorchserveHandler,
    modelBuilderOnnxPath,
} from '../../../application/modules/serving/service';
import { portableRepository } from '../../../infrastructure/modules/portable';
import { pyenv } from '../../../infrastructure/pyenv/api';
import type { PortableRun } from '../../../domain/modules/portable';
import type { LoadResult, ModelSource, ServeTestResult, ServerKind, ServingCapabilities, ServingSetup } from '../../../domain/modules/serving';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import SetupView from './SetupView';
import EndpointsView, { type HealthState } from './EndpointsView';
import TestConsole from './TestConsole';
import DeployView from './DeployView';

const MODULE_ID = 'model-serving';
type ViewId = 'setup' | 'endpoints' | 'test' | 'deploy';
type JobKind = 'archive' | 'start';

const ModelServingPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [capabilities, setCapabilities] = useState<ServingCapabilities | null>(null);
    const [runs, setRuns] = useState<PortableRun[]>([]);
    /** The project's Python (DLWAY: Manage Python), which serves before the one on PATH: it is where the model's packages go. */
    const [projectPython, setProjectPython] = useState<string | null>(null);
    const [setups, setSetups] = useState<ServingSetup[]>([]);
    const [view, setView] = useState<ViewId>('setup');
    const [error, setError] = useState<string | null>(null);

    const [name, setName] = useState('model');
    const [modelSource, setModelSource] = useState<ModelSource>('model-builder');
    const [modelRef, setModelRef] = useState('');
    const [server, setServer] = useState<ServerKind>('native');
    const [port, setPort] = useState(8080);
    const [packaging, setPackaging] = useState(false);
    const [packageMessage, setPackageMessage] = useState('');

    const [runningSetup, setRunningSetup] = useState<ServingSetup | null>(null);
    const [health, setHealth] = useState<Record<string, HealthState | 'error' | undefined>>({});

    const job = useModuleJob(MODULE_ID);
    const pendingKindRef = useRef<JobKind | null>(null);
    const pendingArchiveRef = useRef<{ setup: ServingSetup } | null>(null);

    const refreshSetups = useCallback(() => {
        if (!activeRoot) return;
        servingRepository.setupList(activeRoot).then(setSetups).catch((e) => setError(String(e)));
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        servingRepository.detect(activeRoot).then(setCapabilities).catch((e) => setError(String(e)));
        // Model Builder runs that left an ONNX model (the PyTorch runner writes one when the onnx package is installed).
        portableRepository.runs(activeRoot).then((all) => setRuns(all.filter((r) => r.onnx))).catch(() => {});
        pyenv.current(activeRoot).then((env) => setProjectPython(env?.python ?? null)).catch(() => setProjectPython(null));
        refreshSetups();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const modelAbsolutePath = useMemo(() => {
        if (!activeRoot || !modelRef) return '';
        if (modelSource === 'model-builder') return modelBuilderOnnxPath(activeRoot, modelRef);
        return /^([a-zA-Z]:|\/)/.test(modelRef) ? modelRef : `${activeRoot}/${modelRef}`;
    }, [activeRoot, modelSource, modelRef]);

    const previewFiles = useMemo<Record<string, string>>(() => {
        if (!activeRoot || !modelAbsolutePath) return {};
        if (server === 'native') {
            return {
                'serve.py': generateNativeServeScript({ modelPath: modelAbsolutePath, port }),
                'requirements.txt': generateNativeRequirements(),
            };
        }
        if (server === 'torchserve') {
            return { 'handler.py': generateTorchserveHandler() };
        }
        return { 'models.config': generateTfServingConfig({ modelName: name || 'model', basePath: modelAbsolutePath }) };
    }, [activeRoot, modelAbsolutePath, server, port, name]);

    const doPackage = useCallback(async () => {
        if (!activeRoot || !modelRef || !name) return;
        setPackaging(true);
        setPackageMessage('');
        setError(null);
        try {
            const { dir } = await servingRepository.packageFiles(activeRoot, name, previewFiles);
            const setup: ServingSetup = { name, modelSource, modelRef, server, port };
            if (server === 'torchserve') {
                const exportDir = `${dir}/model-store`;
                const args = buildArchiverArgs({ modelName: name, modelPath: modelAbsolutePath, handlerPath: `${dir}/handler.py`, exportDir });
                pendingKindRef.current = 'archive';
                pendingArchiveRef.current = { setup };
                await job.start(buildArchiverJobSpec(activeRoot, args));
                return;
            }
            await servingRepository.setupSave(activeRoot, setup);
            refreshSetups();
            setPackageMessage('Packaged.');
        } catch (e) {
            setPackageMessage(String(e));
        } finally {
            if (server !== 'torchserve') setPackaging(false);
        }
    }, [activeRoot, modelRef, name, previewFiles, modelSource, server, port, modelAbsolutePath, job, refreshSetups]);

    useEffect(() => {
        if (!activeRoot) return;
        if (job.state === 'succeeded' && pendingKindRef.current === 'archive') {
            const pending = pendingArchiveRef.current;
            pendingKindRef.current = null;
            pendingArchiveRef.current = null;
            if (pending) {
                servingRepository
                    .setupSave(activeRoot, pending.setup)
                    .then(() => {
                        refreshSetups();
                        setPackageMessage('Packaged.');
                    })
                    .catch((e) => setError(String(e)))
                    .finally(() => setPackaging(false));
            }
        } else if (job.state === 'failed' && pendingKindRef.current === 'archive') {
            pendingKindRef.current = null;
            pendingArchiveRef.current = null;
            setPackaging(false);
            setPackageMessage('Archiving failed — see the console below.');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job.state, activeRoot]);

    const startSetup = useCallback(
        (setup: ServingSetup) => {
            if (!activeRoot) return;
            if (setup.server === 'tfserving') {
                setError('TF Serving launch is not implemented in this version — run the standard tensorflow/serving Docker image with the generated config yourself.');
                return;
            }
            setError(null);
            const dir = `${activeRoot}/.dlway/modules/model-serving/${setup.name}`;
            pendingKindRef.current = 'start';
            setRunningSetup(setup);
            setHealth((prev) => ({ ...prev, [setup.name]: undefined }));
            if (setup.server === 'native') {
                const pythonProgram = projectPython ?? capabilities?.pythonExecutable ?? 'python3';
                void job.start(buildNativeStartJobSpec(pythonProgram, activeRoot, setup.name, `${dir}/serve.py`, setup.port));
            } else {
                void job.start(buildTorchserveStartJobSpec(activeRoot, `${dir}/model-store`, `${setup.name}.mar`));
            }
        },
        [activeRoot, capabilities, projectPython, job],
    );

    const stopServer = useCallback(() => {
        void job.cancel();
        setRunningSetup(null);
    }, [job]);

    useEffect(() => {
        if (!job.busy || !runningSetup) return;
        let cancelled = false;
        const tick = () => {
            servingRepository
                .health(`http://127.0.0.1:${runningSetup.port}/health`)
                .then((h) => {
                    if (!cancelled) setHealth((prev) => ({ ...prev, [runningSetup.name]: h }));
                })
                .catch(() => {
                    if (!cancelled) setHealth((prev) => ({ ...prev, [runningSetup.name]: 'error' }));
                });
        };
        tick();
        const id = setInterval(tick, 1500);
        return () => {
            cancelled = true;
            clearInterval(id);
        };
    }, [job.busy, runningSetup]);

    const deleteSetup = useCallback(
        (setupName: string) => {
            if (!activeRoot) return;
            servingRepository.setupDelete(activeRoot, setupName).then(refreshSetups).catch((e) => setError(String(e)));
        },
        [activeRoot, refreshSetups],
    );

    const predictUrl = runningSetup ? `http://127.0.0.1:${runningSetup.port}/predict` : null;
    const testSend = useCallback((input: unknown): Promise<ServeTestResult> => servingRepository.test(predictUrl!, input), [predictUrl]);
    const testLoad = useCallback((input: unknown, n: number, concurrency: number): Promise<LoadResult> => servingRepository.load(predictUrl!, input, n, concurrency), [predictUrl]);

    const writeDeploy = useCallback(
        (files: Array<{ path: string; content: string }>) => {
            if (!activeRoot) return Promise.reject(new Error('no workspace open'));
            return servingRepository.writeDeploy(activeRoot, files).then(() => undefined);
        },
        [activeRoot],
    );

    const runningLabel = job.busy && runningSetup ? `running :${runningSetup.port}` : 'stopped';
    const status = capabilities ? `${server} · ${runningLabel}` : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Model Serving"
            codicon="server-process"
            status={status}
            actions={
                <PanelTabs
                    tabs={[
                        { id: 'setup', label: 'Setup' },
                        { id: 'endpoints', label: 'Endpoints' },
                        { id: 'test', label: 'Test' },
                        { id: 'deploy', label: 'Deploy' },
                    ]}
                    active={view}
                    onChange={(id) => setView(id as ViewId)}
                />
            }
        >
            {!activeRoot && <PanelEmptyState codicon="server-process" message="Open a folder to use Model Serving." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                        {view === 'setup' && (
                            <SetupView
                                capabilities={capabilities}
                                runs={runs}
                                name={name}
                                onNameChange={setName}
                                modelSource={modelSource}
                                onModelSourceChange={setModelSource}
                                modelRef={modelRef}
                                onModelRefChange={setModelRef}
                                server={server}
                                onServerChange={setServer}
                                port={port}
                                onPortChange={setPort}
                                previewFiles={previewFiles}
                                onPackage={doPackage}
                                packaging={packaging}
                                packageMessage={packageMessage}
                            />
                        )}
                        {view === 'endpoints' && (
                            <EndpointsView
                                setups={setups}
                                health={health}
                                runningName={job.busy ? runningSetup?.name ?? null : null}
                                busy={job.busy}
                                onStart={startSetup}
                                onStop={stopServer}
                                onDelete={deleteSetup}
                            />
                        )}
                        {view === 'test' && <TestConsole disabled={!predictUrl || !job.busy} onSend={testSend} onLoad={testLoad} />}
                        {view === 'deploy' && <DeployView server={server} port={port} serviceName={name} onWrite={writeDeploy} />}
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

export default ModelServingPanel;
