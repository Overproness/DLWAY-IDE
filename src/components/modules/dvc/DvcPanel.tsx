// DVC (Data Version Control) integration panel. Native fallback parsing
// (.dvc/dvc.yaml/dvc.lock/.dvc/config) always renders; everything that
// mutates state or needs the live CLI's JSON runs through the shared
// module job runner. See catalog/plans/25-dvc-integration.md.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { dvcRepository } from '../../../infrastructure/modules/dvc';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import {
    buildAddJobSpec,
    buildDagJobSpec,
    buildFetchJobSpec,
    buildInitJobSpec,
    buildMetricsJobSpec,
    buildPullJobSpec,
    buildPushJobSpec,
    buildRemoteAddJobSpec,
    buildRemoteDefaultJobSpec,
    buildStatusJobSpec,
} from '../../../application/modules/dvc/service';
import type { DvcDag, DvcLocalModel, DvcMetric, DvcStageStatus, DvcStatus } from '../../../domain/modules/dvc';
import ModulePanelShell, { PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import { PanelEmptyState } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import SetupView from './SetupView';
import DatasetsView from './DatasetsView';
import PipelineView from './PipelineView';
import RemotesView from './RemotesView';
import MetricsView from './MetricsView';

const MODULE_ID = 'dvc-integration';
type ViewId = 'datasets' | 'pipeline' | 'remotes' | 'metrics';
type JobKind = 'init' | 'add' | 'push' | 'pull' | 'fetch' | 'status' | 'dag' | 'metrics' | 'remoteAdd' | 'remoteDefault';

const DvcPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [dvcStatus, setDvcStatus] = useState<DvcStatus | null>(null);
    const [localModel, setLocalModel] = useState<DvcLocalModel>({ tracked: [], stages: [], remotes: [] });
    const [statusList, setStatusList] = useState<DvcStageStatus[]>([]);
    const [dag, setDag] = useState<DvcDag | null>(null);
    const [metrics, setMetrics] = useState<DvcMetric[]>([]);
    const [view, setView] = useState<ViewId>('datasets');
    const [error, setError] = useState<string | null>(null);

    const job = useModuleJob(MODULE_ID);
    const pendingKindRef = useRef<JobKind | null>(null);

    const refreshLocal = useCallback(() => {
        if (!activeRoot) return;
        dvcRepository.parseLocal(activeRoot).then(setLocalModel).catch((e) => setError(String(e)));
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        dvcRepository.detect(activeRoot).then(setDvcStatus).catch((e) => setError(String(e)));
        refreshLocal();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const runJob = useCallback(
        (kind: JobKind, spec: Parameters<typeof job.start>[0]) => {
            pendingKindRef.current = kind;
            setError(null);
            void job.start(spec);
        },
        [job],
    );

    useEffect(() => {
        if (job.state !== 'succeeded' || !activeRoot) return;
        const kind = pendingKindRef.current;
        pendingKindRef.current = null;
        const stdout = job.lines.filter((l) => l.stream === 'out').map((l) => l.text).join('\n');

        switch (kind) {
            case 'init':
                dvcRepository.detect(activeRoot).then(setDvcStatus).catch(() => {});
                refreshLocal();
                break;
            case 'add':
            case 'push':
            case 'pull':
            case 'fetch':
            case 'remoteAdd':
            case 'remoteDefault':
                refreshLocal();
                break;
            case 'status':
                dvcRepository
                    .parseJson('status', stdout)
                    .then((v) => setStatusList(v as DvcStageStatus[]))
                    .catch((e) => setError(String(e)));
                break;
            case 'dag':
                dvcRepository
                    .parseJson('dag', stdout)
                    .then((v) => setDag(v as DvcDag))
                    .catch((e) => setError(String(e)));
                break;
            case 'metrics':
                dvcRepository
                    .parseJson('metrics', stdout)
                    .then((v) => setMetrics(v as DvcMetric[]))
                    .catch((e) => setError(String(e)));
                break;
            default:
                break;
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job.state]);

    const defaultRemote = localModel.remotes.find((r) => r.default);
    const status = dvcStatus
        ? `${dvcStatus.initialized ? 'initialized' : 'not initialized'} · ${localModel.tracked.length} tracked · remote: ${defaultRemote?.name ?? 'none'}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="DVC"
            codicon="versions"
            status={status}
            actions={
                <>
                    <button type="button" className="settings-button" disabled={job.busy || !activeRoot} onClick={() => activeRoot && runJob('status', buildStatusJobSpec(activeRoot))}>
                        Status
                    </button>
                    <button type="button" className="settings-button" disabled={job.busy || !activeRoot} onClick={() => activeRoot && runJob('push', buildPushJobSpec(activeRoot))}>
                        Push
                    </button>
                    <button type="button" className="settings-button" disabled={job.busy || !activeRoot} onClick={() => activeRoot && runJob('pull', buildPullJobSpec(activeRoot))}>
                        Pull
                    </button>
                    <button type="button" className="settings-button" disabled={job.busy || !activeRoot} onClick={() => activeRoot && runJob('fetch', buildFetchJobSpec(activeRoot))}>
                        Fetch
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'datasets', label: 'Datasets' },
                            { id: 'pipeline', label: 'Pipeline' },
                            { id: 'remotes', label: 'Remotes' },
                            { id: 'metrics', label: 'Metrics' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="versions" message="Open a folder to use the DVC integration." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && dvcStatus && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <SetupView status={dvcStatus} onInit={() => runJob('init', buildInitJobSpec(activeRoot))} busy={job.busy} />
                    {statusList.length > 0 && view === 'datasets' && (
                        <div style={{ padding: '4px 12px', fontSize: 11, opacity: 0.7, borderBottom: '1px solid var(--color-border)' }}>
                            {statusList.map((s) => (
                                <div key={s.stage}>
                                    <strong>{s.stage}</strong>: {s.changes.length > 0 ? s.changes.join(', ') : 'no changes'}
                                </div>
                            ))}
                        </div>
                    )}
                    <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                        {view === 'datasets' && (
                            <DatasetsView
                                tracked={localModel.tracked}
                                busy={job.busy}
                                onTrack={(path) => activeRoot && runJob('add', buildAddJobSpec(activeRoot, path))}
                                onPush={(path) => activeRoot && runJob('push', buildPushJobSpec(activeRoot, undefined, path))}
                            />
                        )}
                        {view === 'pipeline' && (
                            <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                                <div style={{ padding: '4px 12px', borderBottom: '1px solid var(--color-border)' }}>
                                    <button type="button" className="settings-button" disabled={job.busy} onClick={() => activeRoot && runJob('dag', buildDagJobSpec(activeRoot))}>
                                        Refresh DAG from dvc
                                    </button>
                                </div>
                                <div style={{ flex: 1, minHeight: 0 }}>
                                    <PipelineView dag={dag} stages={localModel.stages} />
                                </div>
                            </div>
                        )}
                        {view === 'remotes' && (
                            <RemotesView
                                remotes={localModel.remotes}
                                busy={job.busy}
                                onAdd={(name, url, asDefault) => activeRoot && runJob('remoteAdd', buildRemoteAddJobSpec(activeRoot, name, url, asDefault))}
                                onSetDefault={(name) => activeRoot && runJob('remoteDefault', buildRemoteDefaultJobSpec(activeRoot, name))}
                            />
                        )}
                        {view === 'metrics' && (
                            <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                                <div style={{ padding: '4px 12px', borderBottom: '1px solid var(--color-border)' }}>
                                    <button type="button" className="settings-button" disabled={job.busy} onClick={() => activeRoot && runJob('metrics', buildMetricsJobSpec(activeRoot))}>
                                        Load metrics
                                    </button>
                                </div>
                                <div style={{ flex: 1, minHeight: 0 }}>
                                    <MetricsView metrics={metrics} />
                                </div>
                            </div>
                        )}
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

export default DvcPanel;
