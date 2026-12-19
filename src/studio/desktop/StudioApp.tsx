// The Studio frame: the web Studio's module views, mounted as the web shell mounts them (a view is
// created when first opened and then stays mounted, hidden), with the desktop's project binding.
import React, { Component, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ThemeProvider, useTheme } from '@/hooks/use-theme';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/sonner';
import { AppDialogHost } from '@/components/ui/app-dialogs';
import { tell } from '@/lib/askDialogs';
import { Button } from '@/components/ui/button';
import { JobToasts } from '@/components/studio/jobs/JobToasts';
import { useFolderWatch } from '@/components/studio/useFolderWatch';
import { useJobLeaveGuard } from '@/components/studio/useJobLeaveGuard';
import { AiFeatureGate } from '@/components/studio/ai/AiFeatureGate';
import { flushPendingProjectWrites, getActiveProject, getActiveProjectId, initProjectStore, subscribeProject, upsertAsset, type StudioProject } from '@/lib/project-store';
import { legacyDataRegistryFromProject } from '@/lib/dataHub/model/legacyDataRegistry';
import { mergeDataRegistry } from '@/lib/dataHub/model/mergeDataRegistry';
import { storeBlob } from '@/lib/dataHub/storage';
import { useAccountStore } from '@/lib/account-store';
import type { DataHubCell, DataRegistry, DataSource, ParsedDataset } from '@/lib/dataHub/types';
import { STUDIO_VIEW_TITLES, hostIde, isStudioViewName, type StudioViewName, type ThemeKind } from './bridge';
import { startStudioServices } from './host/services';
import { bindProject, loadProjectRecords } from './host/project';
import { installEditorRole } from './host/editorRole';
import { installAiSwitchSync, useEdaMode } from './host/sharedSettings';
import { installKeyForwarding } from './host/keys';
import { applyIdeColours } from './host/theme';
import { Runner, PYTHON_CHANGED_EVENT } from './host/Runner';
import { preloadable, preloadAll } from './host/preload';

// An alert in this frame is the operating system's dialog (GTK, WebView2, Cocoa); the Studio's own is drawn instead (AppDialogHost below).
if (typeof window !== 'undefined') window.alert = (message?: unknown) => void tell(String(message ?? ''));

const DataHubView = preloadable(() => import('@/components/studio/DataHub').then((m) => m.DataHubView));
const PrepFlowPanel = preloadable(() => import('@/components/studio/PrepFlowPanel').then((m) => m.PrepFlowPanel));
const ModelBuilderView = preloadable(() => import('@/components/studio/ModelBuilder').then((m) => m.ModelBuilderView));
const ExperimentsView = preloadable(() => import('@/components/studio/experiments/ExperimentsView').then((m) => m.ExperimentsView));
const PipelinesView = preloadable(() => import('@/components/studio/Pipelines').then((m) => m.PipelinesView));
const ResearchView = preloadable(() => import('@/components/studio/Research').then((m) => m.ResearchView));
const DashboardView = preloadable(() => import('@/components/studio/Dashboard').then((m) => m.DashboardView));
const DeploymentView = preloadable(() => import('@/components/studio/Deployment').then((m) => m.DeploymentView));
const FineTuneView = preloadable(() => import('@/components/studio/FineTune').then((m) => m.FineTuneView));

/** The order they are fetched in ahead of use: the modules most work starts from first. */
const VIEWS = [DataHubView, ModelBuilderView, PrepFlowPanel, DashboardView, ExperimentsView, PipelinesView, DeploymentView, FineTuneView, ResearchView] as unknown as Parameters<typeof preloadAll>[0];

/** The desktop has one local user: no sign-in, nothing locked behind a plan. */
function signInLocalUser() {
    useAccountStore.setState({
        user: { id: 'local', name: 'You', email: '' },
        accessToken: 'desktop',
        expiresAt: Number.MAX_SAFE_INTEGER,
        loading: false,
        rehydrated: true,
        sessionStatus: 'authenticated',
        error: null,
    });
}

class ViewBoundary extends Component<{ title: string; children: React.ReactNode }, { error: Error | null }> {
    state: { error: Error | null } = { error: null };
    static getDerivedStateFromError(error: Error) {
        return { error };
    }
    componentDidCatch(error: Error) {
        console.error(`[studio] ${this.props.title} failed`, error);
    }
    render() {
        if (!this.state.error) return this.props.children;
        return (
            <div className="flex h-full flex-col items-start justify-center gap-3 p-8" data-studio-error={this.props.title}>
                <h2 className="text-lg font-semibold">{this.props.title} stopped working</h2>
                <pre className="max-w-full overflow-auto text-xs text-muted-foreground">{this.state.error.message}</pre>
                <button type="button" className="rounded-md border px-3 py-1 text-sm" onClick={() => this.setState({ error: null })}>
                    Try again
                </button>
            </div>
        );
    }
}

const Loading = () => <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading…</div>;

function ThemeSync({ kind, version }: { kind: ThemeKind; version: number }) {
    const { setTheme } = useTheme();
    useEffect(() => {
        setTheme(kind);
        // After the provider has set the class, lay the IDE's colours over the web's.
        const frame = requestAnimationFrame(() => applyIdeColours(kind));
        return () => cancelAnimationFrame(frame);
    }, [kind, version, setTheme]);
    return null;
}

/** Asks the Shell to open a module on a dataset that an import from the IDE is about to add. */
const OPEN_AFTER_IMPORT_EVENT = 'dlway:open-after-import';
interface OpenAfterImport {
    names: string[];
    view: StudioViewName;
}

function Shell({ view, workspaceRoot, navigate }: { view: StudioViewName; workspaceRoot: string | null; navigate: (v: StudioViewName) => void }) {
    const [ready, setReady] = useState(false);
    const firstRoot = useRef(workspaceRoot);
    const [projectId, setProjectId] = useState<string | null>(null);
    const [visited, setVisited] = useState<Set<StudioViewName>>(() => new Set([view]));
    const [dataRegistry, setDataRegistry] = useState<DataRegistry>({ sources: [], activeId: null });
    const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
    const edaMode = useEdaMode();
    const registryNow = useRef(dataRegistry);
    registryNow.current = dataRegistry;
    // "Prepare with PrepFlow" and the like from the IDE's Explorer: once the imported file is a dataset of the project,
    // it becomes the active one and the module opens on it.
    const openAfterImport = useRef<{ names: Set<string>; before: Set<string>; view: StudioViewName; until: number } | null>(null);
    useEffect(() => {
        const onRequest = (event: Event) => {
            const { names, view: next } = (event as CustomEvent<OpenAfterImport>).detail;
            openAfterImport.current = { names: new Set(names), before: new Set(registryNow.current.sources.map((s) => s.id)), view: next, until: Date.now() + 10 * 60_000 };
        };
        window.addEventListener(OPEN_AFTER_IMPORT_EVENT, onRequest);
        return () => window.removeEventListener(OPEN_AFTER_IMPORT_EVENT, onRequest);
    }, []);
    useEffect(() => {
        const pending = openAfterImport.current;
        if (!pending) return;
        if (Date.now() > pending.until) {
            openAfterImport.current = null;
            return;
        }
        const added = dataRegistry.sources.find((s) => !pending.before.has(s.id) && pending.names.has(s.name));
        if (!added) return;
        openAfterImport.current = null;
        setDataRegistry((previous) => ({ ...previous, activeId: added.id }));
        navigate(pending.view);
    }, [dataRegistry, navigate]);

    useEffect(() => {
        signInLocalUser();
        // The folder's records first: the project store reads the database once, at start.
        void (async () => {
            if (firstRoot.current) await loadProjectRecords(firstRoot.current);
            await initProjectStore();
        })().finally(() => setReady(true));
    }, []);

    useEffect(() => {
        if (!ready) return;
        const stopServices = startStudioServices();
        const stopEditorRole = installEditorRole();
        // A notice about the folder's records said just before the page reloaded with them (platform/records).
        void import('./platform/records').then(({ repeatRecordsNotice }) => setTimeout(repeatRecordsNotice, 500));
        return () => {
            stopServices();
            stopEditorRole();
        };
    }, [ready]);

    useEffect(() => {
        if (!ready) return;
        let stale = false;
        void (async () => {
            if (workspaceRoot && (await loadProjectRecords(workspaceRoot))) {
                // The folder brought records the page has already read past: start again with them.
                await flushPendingProjectWrites().catch(() => {});
                window.location.reload();
                return;
            }
            if (!stale) bindProject(workspaceRoot);
        })();
        return () => {
            stale = true;
        };
    }, [ready, workspaceRoot]);

    // "This computer": the project's Python answers the Studio's Jupyter client (docs/native-port/06). Again when the
    // Python environment changes or the folder becomes trusted.
    useEffect(() => {
        if (!ready) return;
        const connect = () => void import('./platform/python/localJupyter').then(({ connectThisComputer }) => connectThisComputer(workspaceRoot));
        connect();
        window.addEventListener(PYTHON_CHANGED_EVENT, connect);
        let stopTrust: (() => void) | undefined;
        let stopped = false;
        void import('../../infrastructure/workspace/trust')
            .then(({ onTrustChanged }) => onTrustChanged(connect))
            .then((stop) => (stopped ? stop() : (stopTrust = stop)))
            .catch(() => {});
        return () => {
            stopped = true;
            window.removeEventListener(PYTHON_CHANGED_EVENT, connect);
            stopTrust?.();
        };
    }, [ready, workspaceRoot]);

    useEffect(() => {
        if (!ready) return;
        let cancelled = false;
        let generation = 0;
        let current: string | null = null;
        const sync = async (project: StudioProject | null) => {
            const request = ++generation;
            if (current !== (project?.id ?? null)) {
                current = project?.id ?? null;
                setDataRegistry({ sources: [], activeId: null });
            }
            setProjectId(project?.id ?? null);
            const next = await legacyDataRegistryFromProject(project);
            if (!cancelled && request === generation && getActiveProjectId() === (project?.id ?? null)) {
                setDataRegistry((previous) => mergeDataRegistry(previous, next));
            }
        };
        void sync(getActiveProject());
        const unsubscribe = subscribeProject((project) => void sync(project));
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [ready]);

    useEffect(() => {
        setVisited((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
    }, [view]);

    useEffect(() => {
        if (!projectId) return;
        let stop: (() => void) | undefined;
        let cancelled = false;
        const keep = (cleanup: () => void) => {
            if (cancelled) cleanup();
            else stop = cleanup;
        };
        void import('@/lib/dataHub/integrity/background').then((m) => keep(m.watchIntegrity(projectId))).catch(() => {});
        void import('@/lib/jobs/persist').then((m) => m.initJobPersistence(projectId)).catch(() => {});
        return () => {
            cancelled = true;
            stop?.();
        };
    }, [projectId]);

    useFolderWatch({ projectId, activeView: view, enabled: ready && !!projectId });
    useJobLeaveGuard();

    const activeDataset = useMemo<DataSource | null>(
        () => dataRegistry.sources.find((s) => s.id === dataRegistry.activeId) ?? null,
        [dataRegistry],
    );

    // Same as the web shell: a sample loaded inside PrepFlow becomes a dataset of the project.
    const handlePrepFlowSample = useCallback((datasetId: string, parsed: ParsedDataset) => {
        const records = parsed.rows.map((row) => {
            const record: Record<string, DataHubCell> = {};
            parsed.headers.forEach((header, index) => (record[header] = row[index]));
            return record;
        });
        setDataRegistry((previous) => {
            const source = previous.sources.find((item) => item.id === datasetId);
            if (!source || source.access !== 'inline') return previous;
            const blobKey = source.blobKey || `dataset-${datasetId}`;
            if (!source.blobKey) {
                void storeBlob(blobKey, new Blob([JSON.stringify({ headers: parsed.headers, rows: parsed.rows })], { type: 'application/json' }));
            }
            const updated: DataSource = { ...source, headers: parsed.headers, rows: parsed.rows, records, parsed, blobKey };
            upsertAsset({
                id: updated.id,
                type: 'dataSource',
                name: updated.name,
                status: 'ready',
                module: 'dataHub',
                metadata: { format: updated.format, rowCount: updated.rows.length, columnCount: updated.headers.length, blobKey, schema: { headers: updated.headers } },
            });
            return { ...previous, sources: previous.sources.map((item) => (item.id === datasetId ? updated : item)), activeId: datasetId };
        });
    }, []);

    // The builder hands its code over after every edit of the design and again on Train. It is written to the
    // folder, as on the web, and not opened: opening it covered the Model Builder with the editor each time.
    // The builder's Code tab shows it, and the file is in the Explorer.
    const handleGenerateCode = useCallback((code: string, filename = 'generated_model.js') => {
        void hostIde()?.writeFiles({ [filename]: code }, []);
    }, []);

    if (!ready) return <Loading />;
    if (!projectId) {
        return (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center" data-studio-view="no-project">
                <h2 className="text-lg font-semibold">Open a folder to use {STUDIO_VIEW_TITLES[view]}</h2>
                <p className="max-w-md text-sm text-muted-foreground">DLWAY keeps a project's datasets, models and dashboards with its folder.</p>
                {hostIde() && (
                    <Button className="mt-2" onClick={() => hostIde()?.openFolder()}>
                        Open Folder…
                    </Button>
                )}
            </div>
        );
    }

    const dataVisited = visited.has('data') || visited.has('connections');
    const page = (names: StudioViewName[], title: string, children: React.ReactNode) => (
        <div
            key={names[0]}
            data-studio-view={names[0]}
            style={{ display: names.includes(view) ? 'flex' : 'none' }}
            className="absolute inset-0 flex-col overflow-hidden"
        >
            <ViewBoundary title={title}>
                <Suspense fallback={<Loading />}>{children}</Suspense>
            </ViewBoundary>
        </div>
    );

    return (
        <div className="relative h-full w-full overflow-hidden">
            {dataVisited &&
                page(
                    ['data', 'connections'],
                    'Data Hub',
                    <DataHubView
                        dataRegistry={dataRegistry}
                        onDataRegistryChange={setDataRegistry}
                        edaMode={edaMode}
                        commandPaletteOpen={commandPaletteOpen}
                        onCommandPaletteOpenChange={setCommandPaletteOpen}
                        connectionsView={view === 'connections'}
                        onExitConnections={() => navigate('data')}
                        onNavigateToView={(next: string | ((previous: never) => unknown)) => {
                            if (typeof next === 'string' && isStudioViewName(next)) navigate(next);
                        }}
                    />,
                )}
            {visited.has('prepflow') &&
                page(
                    ['prepflow'],
                    'PrepFlow',
                    <PrepFlowPanel
                        key={projectId}
                        projectId={projectId}
                        activeDataset={activeDataset}
                        availableDatasets={dataRegistry.sources}
                        onOpenDataHub={() => navigate('data')}
                        onSampleLoaded={handlePrepFlowSample}
                    />,
                )}
            {visited.has('model') &&
                page(
                    ['model'],
                    'Model Builder',
                    <ModelBuilderView onGenerateCode={handleGenerateCode} dataRegistry={dataRegistry} onDataRegistryChange={setDataRegistry} sharedDataset={activeDataset} />,
                )}
            {visited.has('experiments') && page(['experiments'], 'Experiments', <ExperimentsView key={projectId} />)}
            {visited.has('pipelines') && page(['pipelines'], 'Pipelines', <PipelinesView projectId={projectId} />)}
            {visited.has('research') &&
                page(
                    ['research'],
                    'Research',
                    <AiFeatureGate feature="research" projectId={projectId}>
                        <ResearchView key={projectId} projectId={projectId} />
                    </AiFeatureGate>,
                )}
            {visited.has('dashboard') &&
                page(['dashboard'], 'Dashboard', <DashboardView key={projectId} active={view === 'dashboard'} dataRegistry={dataRegistry} />)}
            {visited.has('deploy') && page(['deploy'], 'Deployment', <DeploymentView />)}
            {visited.has('finetune') && page(['finetune'], 'Fine-Tune', <FineTuneView dataRegistry={dataRegistry} />)}
            <JobToasts projectId={projectId} />
            <Runner activeDataset={activeDataset} root={workspaceRoot} />
        </div>
    );
}

function initialView(): StudioViewName {
    const fromHash = window.location.hash.replace(/^#\/?/, '');
    if (isStudioViewName(fromHash)) return fromHash;
    return hostIde()?.getView() ?? 'data';
}

function initialRoot(): string | null {
    // Opened on its own (tests in a plain browser): ?root=<name> stands in for a folder.
    return hostIde()?.getWorkspaceRoot() ?? new URLSearchParams(window.location.search).get('root');
}

export function StudioApp() {
    const [view, setView] = useState<StudioViewName>(initialView);
    const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(initialRoot);
    const [theme, setTheme] = useState<{ kind: ThemeKind; version: number }>(() => ({ kind: hostIde()?.getThemeKind() ?? 'dark', version: 0 }));
    // False while the IDE has only loaded the frame ahead of use; nothing touches the project until then.
    const [active, setActive] = useState(() => hostIde()?.isStudioOpen() ?? true);
    // A module that sends you to another (PrepFlow's "Open Data Hub") goes through the IDE, so its tab or
    // page and the activity bar follow; the IDE then navigates this frame.
    const navigate = useCallback((next: StudioViewName) => {
        const ide = hostIde();
        if (ide) ide.openView(next);
        else setView(next);
    }, []);

    useEffect(() => {
        let cancelled = false;
        // Once a module is on screen, give it a moment before fetching the others.
        const timer = window.setTimeout(
            () =>
                void preloadAll(VIEWS, () => cancelled).then(() => {
                    // Read by the real-window checks.
                    if (!cancelled) document.documentElement.dataset.studioPreloaded = 'true';
                }),
            active ? 1500 : 0,
        );
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [active]);

    useEffect(() => {
        window.__dlwayStudio = {
            navigate: setView,
            activate: () => {
                setView(hostIde()?.getView() ?? 'data');
                setWorkspaceRoot(initialRoot());
                setActive(true);
            },
            setWorkspaceRoot,
            setThemeKind: (kind) => setTheme((previous) => ({ kind, version: previous.version + 1 })),
            pythonChanged: () => window.dispatchEvent(new Event(PYTHON_CHANGED_EVENT)),
            aiChanged: () => void import('./host/aiSettings').then(({ syncAiFromIde }) => syncAiFromIde()),
            importFiles: async (paths, then) => {
                setView('data');
                setActive(true);
                const { dataHubInput, importPathsIntoDataHub } = await import('./platform/fs/importPaths');
                if (then && then !== 'data') {
                    // Once the Data Hub is there, the project's datasets are known, so the new one can be told apart.
                    await dataHubInput();
                    const names = paths.map((p) => p.split(/[\\/]/).pop() ?? p);
                    window.dispatchEvent(new CustomEvent<OpenAfterImport>(OPEN_AFTER_IMPORT_EVENT, { detail: { names, view: then } }));
                }
                await importPathsIntoDataHub(paths);
            },
            jobs: async () => {
                const { useJobStore } = await import('@/lib/jobs/jobStore');
                const { jobs, jobOrder } = useJobStore.getState();
                return jobOrder
                    .map((id) => jobs[id])
                    .filter((job) => job && (job.state === 'queued' || job.state === 'running'))
                    .map((job) => ({ id: job.id, title: job.title, state: job.state as 'queued' | 'running', percent: typeof job.progress.pct === 'number' ? Math.round(job.progress.pct) : null, stage: job.progress.stage ?? null }));
            },
            cancelJob: async (id) => {
                const { cancelJob } = await import('@/lib/jobs/runner');
                cancelJob(id);
            },
            agentCapabilities: async () => (await import('./host/agentCapabilities')).describeAgentCapabilities(),
            runAgentCapability: async (id, input) => (await import('./host/agentCapabilities')).runAgentCapability(id, input),
            lastRun: async () => {
                const { getRunConsole } = await import('@/lib/studio/runConsole');
                const run = getRunConsole();
                return {
                    runId: run.runId,
                    running: run.running,
                    runner: run.runner,
                    command: run.command,
                    startedAt: run.startedAt,
                    finishedAt: run.finishedAt,
                    epochs: run.epochs.map((e) => ({ ...e })),
                    runInfo: run.runInfo ? { ...run.runInfo } : null,
                    tail: run.lines.slice(-8),
                };
            },
        };
        const onHash = () => setView(initialView());
        window.addEventListener('hashchange', onHash);
        // A module may have been opened between the first render and now.
        if (hostIde()?.isStudioOpen()) setActive(true);
        const stopKeys = installKeyForwarding();
        const stopAiSync = installAiSwitchSync();
        return () => {
            window.removeEventListener('hashchange', onHash);
            stopKeys();
            stopAiSync();
            delete window.__dlwayStudio;
        };
    }, []);

    return (
        <ThemeProvider>
            <ThemeSync kind={theme.kind} version={theme.version} />
            <TooltipProvider>
                {active ? <Shell view={view} workspaceRoot={workspaceRoot} navigate={navigate} /> : <Loading />}
            </TooltipProvider>
            <Toaster />
            <AppDialogHost />
        </ThemeProvider>
    );
}
