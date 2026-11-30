// Adapter for portable projects: the only place that talks to Tauri for portable_* commands.

import { invoke, listen } from '../../tauri_bridge';
import type { EventsChunk, RunExit, IPortableRepository, PortableEnv, PortableProject, PortableRun, RememberedProject, StartedRun, DeepLink } from '../../domain/modules/portable';

export const portableRepository: IPortableRepository = {
    open: (path) => invoke<PortableProject>('portable_open', { path }),
    pickFolder: () => invoke<string | null>('portable_pick_folder'),
    pickZip: () => invoke<string | null>('portable_pick_zip'),
    openZip: (path) => invoke<PortableProject>('portable_open_zip', { path }),
    registryList: async () => (await invoke<RememberedProject[]>('portable_registry_list')) ?? [],
    resolve: (projectId) => invoke<string | null>('portable_resolve', { projectId }),
    forget: async (projectId) => {
        await invoke('portable_forget', { projectId });
    },
    takeLink: () => invoke<string | null>('portable_take_link'),
    parseLink: (url) => invoke<DeepLink>('portable_parse_link', { url }),
    webUrl: (projectId, base) => invoke<string>('portable_web_url', { projectId, base: base ?? null }),
    runs: async (path) => (await invoke<PortableRun[]>('portable_runs', { path })) ?? [],
    events: (path, runId, offset) => invoke<EventsChunk>('portable_events', { path, runId, offset }),
    envCheck: (path, python) => invoke<PortableEnv>('portable_env_check', { path, python: python ?? null }),
    envInstall: (path, designId, python) => invoke('portable_env_install', { path, designId: designId ?? null, python: python ?? null }),
    start: ({ path, designId, runId, device, resume, python }) =>
        invoke<StartedRun>('portable_run_start', { path, designId: designId ?? null, runId: runId ?? null, device, resume: !!resume, python: python ?? null }),
    stop: async (path, runId) => {
        await invoke('portable_run_stop', { path, runId });
    },
    kill: (path, runId) => invoke<boolean>('portable_run_kill', { path, runId }),
    running: async () => (await invoke<string[]>('portable_running')) ?? [],
    onLink: (handler) => listen('portable-link', () => handler()),
    onRunExit: (handler) => listen<RunExit>('portable-run-exit', (event) => handler(event.payload)),
};
