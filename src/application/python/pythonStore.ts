// What the IDE knows about the project's Python, and the one job (create environment, install packages...) that
// may be running. The Python view, the status bar and the Studio's "Python is needed" prompt all read this.
import { create } from 'zustand';
import {
    pyenv,
    withJob,
    type CreateEnvironmentSpec,
    type Gpu,
    type JobLine,
    type PyEnvironment,
    type PyPackage,
    type PyStatus,
    type PythonBuild,
} from '../../infrastructure/pyenv/api';

export interface PythonJob {
    id: string | null;
    label: string;
    running: boolean;
    lines: JobLine[];
    error: string | null;
    finishedAt: number | null;
}

const idleJob: PythonJob = { id: null, label: '', running: false, lines: [], error: null, finishedAt: null };
const MAX_LINES = 600;

interface PythonState {
    root: string | null;
    /** The environment the project uses, or null. */
    current: PyEnvironment | null;
    environments: PyEnvironment[];
    status: PyStatus | null;
    gpu: Gpu | null;
    packages: PyPackage[] | null;
    outdated: Record<string, string> | null;
    builds: PythonBuild[] | null;
    job: PythonJob;
    /** Set when something asks for Python and there is none; the view opens its "new environment" form. */
    needed: boolean;

    bind: (root: string | null) => Promise<void>;
    refreshEnvironments: () => Promise<void>;
    refreshPackages: () => Promise<void>;
    refreshGpu: () => Promise<void>;
    select: (python: string) => Promise<void>;
    create: (spec: Omit<CreateEnvironmentSpec, 'root'>) => Promise<PyEnvironment | null>;
    remove: (env: PyEnvironment) => Promise<void>;
    install: (specs: string[], indexUrl?: string) => Promise<boolean>;
    uninstall: (names: string[]) => Promise<boolean>;
    installRequirements: (file: string) => Promise<boolean>;
    installTorch: (mode: 'auto' | 'cuda' | 'cpu' | 'rocm') => Promise<boolean>;
    checkUpdates: () => Promise<void>;
    loadBuilds: () => Promise<void>;
    cancel: () => void;
    clearJob: () => void;
    requestPython: () => void;
}

const message = (error: unknown) => (typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));

export const usePythonStore = create<PythonState>((set, get) => {
    /** Runs one job at a time; its lines and its outcome go to `job`. */
    async function job<T>(label: string, kind: string, run: (jobId: string) => Promise<T>): Promise<T | null> {
        if (get().job.running) {
            set({ job: { ...get().job, error: 'Another Python task is still running. Wait for it or cancel it first.' } });
            return null;
        }
        set({ job: { ...idleJob, label, running: true } });
        try {
            const result = await withJob(
                kind,
                run,
                (line) => set((s) => ({ job: { ...s.job, lines: [...s.job.lines.slice(-(MAX_LINES - 1)), line] } })),
                (id) => set((s) => ({ job: { ...s.job, id } })),
            );
            set((s) => ({ job: { ...s.job, running: false, finishedAt: Date.now() } }));
            return result;
        } catch (error) {
            const text = message(error);
            set((s) => ({ job: { ...s.job, running: false, error: text === 'Cancelled.' ? 'Cancelled.' : text, finishedAt: Date.now() } }));
            return null;
        }
    }

    return {
        root: null,
        current: null,
        environments: [],
        status: null,
        gpu: null,
        packages: null,
        outdated: null,
        builds: null,
        job: idleJob,
        needed: false,

        bind: async (root) => {
            if (get().root === root && get().status) return;
            set({ root, current: null, environments: [], packages: null, outdated: null, needed: false });
            pyenv.status().then((status) => set({ status, gpu: status.gpu })).catch(() => {});
            if (!root) return;
            await get().refreshEnvironments();
            // A folder that already has a .venv uses it, as editors usually do.
            if (!get().current) {
                const own = get().environments.find((e) => e.inProject && e.kind === 'venv');
                if (own) await get().select(own.python);
            }
        },

        refreshEnvironments: async () => {
            const { root } = get();
            if (!root) return;
            try {
                const [current, environments] = await Promise.all([pyenv.current(root), pyenv.environments(root)]);
                if (get().root === root) set({ current, environments });
            } catch (error) {
                console.warn('[python] could not list environments', error);
            }
        },

        refreshPackages: async () => {
            const { root, current } = get();
            if (!root || !current) return set({ packages: null });
            try {
                const packages = await pyenv.packages({ root });
                if (get().current?.python === current.python) set({ packages });
            } catch (error) {
                set((s) => ({ packages: [], job: { ...s.job, error: message(error) } }));
            }
        },

        refreshGpu: async () => {
            try {
                set({ gpu: await pyenv.gpu() });
            } catch {
                /* keep what was shown */
            }
        },

        select: async (python) => {
            const { root } = get();
            if (!root) return;
            try {
                const current = await pyenv.select(root, python);
                set({ current, packages: null, outdated: null, needed: false });
                await get().refreshEnvironments();
            } catch (error) {
                set((s) => ({ job: { ...s.job, error: message(error) } }));
            }
        },

        create: async (spec) => {
            const { root } = get();
            if (!root) return null;
            const created = await job('Creating the Python environment', 'create-env', (jobId) => pyenv.create(jobId, { ...spec, root }));
            if (created) {
                set({ current: created, packages: null, outdated: null, needed: false });
                await get().refreshEnvironments();
            }
            return created;
        },

        remove: async (env) => {
            const { root } = get();
            try {
                if (get().current?.python === env.python && root) await pyenv.clear(root);
                await pyenv.remove(root, env.prefix);
                await get().refreshEnvironments();
            } catch (error) {
                set((s) => ({ job: { ...s.job, error: message(error) } }));
            }
        },

        install: async (specs, indexUrl) => {
            const { root } = get();
            const ok = await job(`Installing ${specs.join(', ')}`, 'install', (jobId) => pyenv.install(jobId, { root }, specs, indexUrl).then(() => true));
            if (ok) await get().refreshPackages();
            return !!ok;
        },

        uninstall: async (names) => {
            const { root } = get();
            const ok = await job(`Removing ${names.join(', ')}`, 'uninstall', (jobId) => pyenv.uninstall(jobId, { root }, names).then(() => true));
            if (ok) await get().refreshPackages();
            return !!ok;
        },

        installRequirements: async (file) => {
            const { root } = get();
            const ok = await job('Installing the requirements file', 'install', (jobId) => pyenv.installRequirements(jobId, { root }, file).then(() => true));
            if (ok) await get().refreshPackages();
            return !!ok;
        },

        installTorch: async (mode) => {
            const { root } = get();
            const ok = await job(mode === 'rocm' ? 'Installing PyTorch for AMD (ROCm)' : 'Installing PyTorch', 'torch', (jobId) => pyenv.installTorch(jobId, { root }, mode).then(() => true));
            if (ok) await get().refreshPackages();
            return !!ok;
        },

        checkUpdates: async () => {
            const { root } = get();
            const found = await job('Checking for newer versions', 'outdated', (jobId) => pyenv.outdated(jobId, { root }));
            if (found) set({ outdated: Object.fromEntries(found.filter((p) => p.latestVersion).map((p) => [p.name.toLowerCase(), p.latestVersion as string])) });
        },

        loadBuilds: async () => {
            if (get().builds) return;
            const builds = await job('Looking up the Python versions', 'versions', (jobId) => pyenv.pythonVersions(jobId));
            if (builds) set({ builds });
        },

        cancel: () => {
            const id = get().job.id;
            if (id) void pyenv.cancel(id);
        },

        clearJob: () => set({ job: idleJob }),

        requestPython: () => set({ needed: true }),
    };
});

/** The newest minor versions to offer ("3.13", "3.12", ...), from uv's list. */
export function offeredVersions(builds: PythonBuild[] | null): string[] {
    const fallback = ['3.12', '3.11', '3.13', '3.10'];
    if (!builds?.length) return fallback;
    const minors = Array.from(new Set(builds.map((b) => b.version.split('.').slice(0, 2).join('.')))).filter((v) => {
        const minor = Number(v.split('.')[1]);
        return minor >= 9;
    });
    return minors.slice(0, 5);
}
