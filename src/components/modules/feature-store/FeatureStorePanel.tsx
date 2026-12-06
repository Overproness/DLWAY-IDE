// Feature Store (Feast) panel. Registry browsing is a native fallback
// (feature_store.yaml + tree-sitter python scan) that always renders;
// apply/materialize/retrieve run through the shared module job runner
// (`feast`/`python` are already allowlisted). See
// catalog/plans/28-feature-store.md.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { featureStoreRepository } from '../../../infrastructure/modules/featureStore';
import { servingRepository } from '../../../infrastructure/modules/serving';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import { buildApplyJobSpec, buildMaterializeIncrementalJobSpec, buildMaterializeJobSpec, buildRetrieveJobSpec, generateRetrieveSnippet } from '../../../application/modules/featureStore/service';
import type { FeastRegistry, FeastStatus, RetrieveRequest } from '../../../domain/modules/featureStore';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import RegistryView from './RegistryView';
import FeastGraph from './FeastGraph';
import RetrieveView from './RetrieveView';
import DefinitionsView from './DefinitionsView';
import MaterializeDialog from './MaterializeDialog';

const MODULE_ID = 'feature-store';
type ViewId = 'registry' | 'graph' | 'retrieve' | 'definitions';
type JobKind = 'apply' | 'materialize' | 'retrieve';

const FeatureStorePanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [status, setStatus] = useState<FeastStatus | null>(null);
    const [registry, setRegistry] = useState<FeastRegistry>({ entities: [], featureViews: [], services: [], sources: [] });
    const [definitionFiles, setDefinitionFiles] = useState<string[]>([]);
    const [pythonExecutable, setPythonExecutable] = useState<string | null>(null);
    const [view, setView] = useState<ViewId>('registry');
    const [error, setError] = useState<string | null>(null);
    const [materializeOpen, setMaterializeOpen] = useState(false);
    const [retrieveResult, setRetrieveResult] = useState<string | undefined>();

    const job = useModuleJob(MODULE_ID);
    const pendingKindRef = useRef<JobKind | null>(null);

    const refresh = useCallback(() => {
        if (!activeRoot) return;
        featureStoreRepository.registry(activeRoot).then(setRegistry).catch((e) => setError(String(e)));
        featureStoreRepository.listDefinitionFiles(activeRoot).then(setDefinitionFiles).catch(() => {});
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        featureStoreRepository.detect(activeRoot).then(setStatus).catch((e) => setError(String(e)));
        servingRepository.detect(activeRoot).then((caps) => setPythonExecutable(caps.pythonExecutable ?? null)).catch(() => {});
        refresh();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    useEffect(() => {
        if (!activeRoot || job.state !== 'succeeded') return;
        const kind = pendingKindRef.current;
        pendingKindRef.current = null;
        if (kind === 'apply') {
            refresh();
        } else if (kind === 'retrieve') {
            setRetrieveResult(job.lines.filter((l) => l.stream === 'out').map((l) => l.text).join('\n'));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job.state, activeRoot]);

    const repoDir = status?.repoPath ?? activeRoot ?? '';

    const runApply = useCallback(() => {
        if (!activeRoot) return;
        pendingKindRef.current = 'apply';
        void job.start(buildApplyJobSpec(activeRoot, repoDir));
    }, [activeRoot, repoDir, job]);

    const runMaterialize = useCallback(
        (mode: 'range' | 'incremental', start: string, end: string) => {
            if (!activeRoot) return;
            pendingKindRef.current = 'materialize';
            setMaterializeOpen(false);
            if (mode === 'incremental') {
                void job.start(buildMaterializeIncrementalJobSpec(activeRoot, repoDir, end));
            } else {
                void job.start(buildMaterializeJobSpec(activeRoot, repoDir, start, end));
            }
        },
        [activeRoot, repoDir, job],
    );

    const runRetrieve = useCallback(
        (request: RetrieveRequest) => {
            if (!activeRoot) return;
            setError(null);
            setRetrieveResult(undefined);
            const code = generateRetrieveSnippet(repoDir, request);
            featureStoreRepository
                .writeSnippet(activeRoot, 'retrieve', code)
                .then((path) => {
                    pendingKindRef.current = 'retrieve';
                    void job.start(buildRetrieveJobSpec(pythonExecutable ?? 'python3', activeRoot, path));
                })
                .catch((e) => setError(String(e)));
        },
        [activeRoot, repoDir, pythonExecutable, job],
    );

    const readDefinitionFile = useCallback((relPath: string) => featureStoreRepository.readDefinitionFile(activeRoot!, relPath), [activeRoot]);
    const saveDefinitionFile = useCallback((relPath: string, content: string) => featureStoreRepository.writeDefinitionFile(activeRoot!, relPath, content), [activeRoot]);

    const status_ = status
        ? `${status.installed ? `feast ${status.version ?? ''}`.trim() : 'feast not installed'} · ${registry.featureViews.length} views · ${registry.entities.length} entities`
        : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Feature Store"
            codicon="symbol-structure"
            status={status_}
            actions={
                <>
                    <button type="button" className="settings-button success" disabled={job.busy} onClick={runApply}>
                        Apply
                    </button>
                    <div style={{ position: 'relative' }}>
                        <button type="button" className="settings-button" disabled={job.busy} onClick={() => setMaterializeOpen((v) => !v)}>
                            Materialize ▾
                        </button>
                        {materializeOpen && <MaterializeDialog busy={job.busy} onRun={runMaterialize} onClose={() => setMaterializeOpen(false)} />}
                    </div>
                    <PanelTabs
                        tabs={[
                            { id: 'registry', label: 'Registry' },
                            { id: 'graph', label: 'Graph' },
                            { id: 'retrieve', label: 'Retrieve' },
                            { id: 'definitions', label: 'Definitions' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="symbol-structure" message="Open a folder to use the Feature Store." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                        {view === 'registry' && <RegistryView registry={registry} />}
                        {view === 'graph' && <FeastGraph registry={registry} />}
                        {view === 'retrieve' && (
                            <RetrieveView registry={registry} disabled={!pythonExecutable} busy={job.busy && pendingKindRef.current === 'retrieve'} onRun={runRetrieve} resultText={retrieveResult} />
                        )}
                        {view === 'definitions' && <DefinitionsView files={definitionFiles} onRead={readDefinitionFile} onSave={saveDefinitionFile} />}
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

export default FeatureStorePanel;
