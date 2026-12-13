// Where PrepFlow runs a flow on the desktop (docs/native-port/04 step 3). The web's rule is "on Jupyter whenever a
// kernel is attached", and the desktop attaches "This computer" (the project's Python) at start-up, so every flow went
// to Python. The code PrepFlow writes for Python needs numpy, pandas, scikit-learn, scipy, nltk and
// rapidfuzz (imbalanced-learn was dropped when the resamplers' Python came to follow the steps, D-63), whatever the flow's steps (`CORE_REQUIREMENTS` in the web's pythonCodeGenerator.ts), and installs what is
// missing; the desktop does not install into a person's own environment without asking (kernel.py refuses), so in an
// environment without all six every run stopped with that refusal. Now Python is the default only when the
// project's Python has all of them, else the browser; the person can still choose "Jupyter · Python" in the menu.
//
// When some are missing, PrepFlow asks once per environment (PrepFlowInstallOffer.tsx): install them there, which makes
// Python the default (faster on large tables), or keep the browser. The answer is remembered for that environment; the
// question comes back when the person chooses Python in the menu while packages are still missing.
import { useEffect, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { currentFolder } from '../../../host/project';

/** What the generated PrepFlow code needs (pythonCodeGenerator.ts `CORE_REQUIREMENTS`, by pip name). */
export const PREPFLOW_PACKAGES = ['numpy', 'pandas', 'scikit-learn', 'scipy', 'nltk', 'rapidfuzz'];

const normal = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');

/** The packages PrepFlow's Python needs that are not among `installed` (pip names, in any spelling). */
export function missingPackages(installed: readonly string[]): string[] {
    const have = new Set(installed.map(normal));
    return PREPFLOW_PACKAGES.filter((name) => !have.has(normal(name)));
}

type Target = 'browser' | 'remote';

/** What PrepFlow knows about the project's Python. */
export interface PythonCheck {
    root: string;
    target: Target;
    /** The project's environment; null when it has none, or the folder is not trusted (nothing to offer then). */
    env: { name: string; python: string } | null;
    missing: string[];
}

/** An install PrepFlow started, while it runs and after it failed. */
export interface Installing {
    root: string;
    jobId: string;
    /** The last line pip printed. */
    line: string;
    error: string | null;
}

const listeners = new Set<() => void>();
let checked: PythonCheck | null = null;
let checking: string | null = null;
let installing: Installing | null = null;
/** Changes whenever anything here does (the offer also reads the remembered answers, which are not in a snapshot). */
let revision = 0;
const notify = () => {
    revision += 1;
    listeners.forEach((listener) => listener());
};

const declinedKey = (python: string) => `dlway:prepflow:keep-browser:${python}`;

/** True when the person chose the browser over installing into this environment. */
export function declinedInstall(python: string): boolean {
    try {
        return window.localStorage.getItem(declinedKey(python)) === '1';
    } catch {
        return false;
    }
}

/** Remembers that the person keeps the browser for this environment. */
export function declineInstall(python: string): void {
    try {
        window.localStorage.setItem(declinedKey(python), '1');
    } catch {
        // Not remembered this time: asked again next time PrepFlow opens.
    }
    notify();
}

/** Asks the project's Python which packages it has (on opening PrepFlow, after a change of Python, after an install). */
export async function check(root: string): Promise<void> {
    if (checking === root) return;
    checking = root;
    let target: Target = 'browser';
    let env: PythonCheck['env'] = null;
    let missing: string[] = [];
    try {
        const current = await invoke<{ name: string; python: string } | null>('pyenv_env_current', { root });
        const packages = await invoke<{ name: string }[]>('pyenv_packages', { root, python: null });
        missing = missingPackages(packages.map((p) => p.name));
        if (missing.length === 0) target = 'remote';
        if (current) env = { name: current.name || current.python, python: current.python };
    } catch {
        // No Python for this project, or an untrusted folder: the browser.
    }
    checking = null;
    if (currentFolder() !== root) return;
    checked = { root, target, env, missing };
    notify();
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** "remote" when the project's Python can run PrepFlow's code as it is, else "browser" (also until that is known). */
export function usePrepFlowDefaultTarget(): Target {
    const root = currentFolder();
    const target = useSyncExternalStore(subscribe, () => (checked && checked.root === root ? checked.target : 'browser'));
    useEffect(() => {
        if (root && checked?.root !== root) void check(root);
        const again = () => {
            const now = currentFolder();
            checked = null;
            if (now) void check(now);
        };
        window.addEventListener('dlway:python-changed', again);
        return () => window.removeEventListener('dlway:python-changed', again);
    }, [root]);
    return target;
}

/** The last check of the project's Python, and the install under way (for tests and the offer). */
export const prepFlowPython = () => ({ check: checked, installing });

/** What the install offer shows: the project's check and the install under way, if any. */
export function usePrepFlowPython(): { check: PythonCheck | null; installing: Installing | null } {
    useSyncExternalStore(subscribe, () => revision);
    const root = currentFolder();
    return { check: checked && checked.root === root ? checked : null, installing: installing && installing.root === root ? installing : null };
}

/** Installs what PrepFlow's Python lacks into the project's environment, then checks again (Python becomes the default). */
export async function installPrepFlowPackages(): Promise<boolean> {
    const root = currentFolder();
    const known = checked;
    if (!root || !known || known.root !== root || known.missing.length === 0 || installing?.error === null) return false;
    const jobId = `prepflow-install-${Date.now().toString(36)}`;
    installing = { root, jobId, line: `Installing ${known.missing.join(', ')}…`, error: null };
    notify();
    const stop = await listen<{ jobId: string; stream: string; text: string }>('pyenv-job', (event) => {
        if (event.payload.jobId !== jobId || !installing || installing.jobId !== jobId) return;
        const text = event.payload.text.trim();
        if (text) {
            installing = { ...installing, line: text.length > 160 ? `${text.slice(0, 157)}…` : text };
            notify();
        }
    });
    try {
        await invoke('pyenv_install', { jobId, root, python: null, specs: known.missing, indexUrl: null });
        installing = null;
        checked = null;
        await check(root);
        window.dispatchEvent(new CustomEvent('dlway:python-packages-changed'));
        return true;
    } catch (error) {
        installing = { root, jobId, line: '', error: String(error) };
        notify();
        return false;
    } finally {
        stop();
    }
}

/** Stops the install under way (pip is ended; what it finished stays installed). */
export function cancelPrepFlowInstall(): void {
    if (installing && installing.error === null) void invoke('pyenv_cancel', { jobId: installing.jobId }).catch(() => undefined);
}

/** Forgets a failed install, so the offer shows again. */
export function clearPrepFlowInstallError(): void {
    if (installing && installing.error !== null) {
        installing = null;
        notify();
    }
}
