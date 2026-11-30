// Branded loading splash for long-running work (opening a workspace, etc.).
//
// The native app starts too fast for a launch splash to be seen, so the splash
// is shown around heavy operations instead. To avoid flicker it only appears
// when a task is still running after SHOW_DELAY_MS, and once shown it stays at
// least MIN_VISIBLE_MS.

import { create } from 'zustand';

const SHOW_DELAY_MS = 300;
const MIN_VISIBLE_MS = 600;
/** Safety net: a task whose promise never settles must not lock the UI. */
const MAX_TASK_MS = 30_000;

interface SplashTask {
    id: number;
    label: string;
    /** 0..1 for a determinate bar; undefined for an indeterminate one. */
    progress?: number;
}

interface SplashState {
    tasks: SplashTask[];
    visible: boolean;
}

export const useLoadingSplash = create<SplashState>(() => ({ tasks: [], visible: false }));

let nextId = 1;
let showTimer: ReturnType<typeof setTimeout> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let shownAt = 0;

function scheduleVisibility(): void {
    const { tasks, visible } = useLoadingSplash.getState();

    if (tasks.length > 0) {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        if (!visible && !showTimer) {
            showTimer = setTimeout(() => {
                showTimer = null;
                if (useLoadingSplash.getState().tasks.length > 0) {
                    shownAt = Date.now();
                    useLoadingSplash.setState({ visible: true });
                }
            }, SHOW_DELAY_MS);
        }
        return;
    }

    // No tasks left.
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
    if (visible && !hideTimer) {
        const remaining = Math.max(0, MIN_VISIBLE_MS - (Date.now() - shownAt));
        hideTimer = setTimeout(() => {
            hideTimer = null;
            if (useLoadingSplash.getState().tasks.length === 0) {
                useLoadingSplash.setState({ visible: false });
            }
        }, remaining);
    }
}

export interface SplashHandle {
    update: (patch: { label?: string; progress?: number }) => void;
    end: () => void;
}

/** Start a splash-worthy task. Call `end()` when it finishes (success or failure). */
export function beginLoadingSplash(label: string, progress?: number): SplashHandle {
    const id = nextId++;
    let ended = false;

    useLoadingSplash.setState(s => ({ tasks: [...s.tasks, { id, label, progress }] }));
    scheduleVisibility();

    const end = () => {
        if (ended) return;
        ended = true;
        clearTimeout(safety);
        useLoadingSplash.setState(s => ({ tasks: s.tasks.filter(t => t.id !== id) }));
        scheduleVisibility();
    };
    const safety = setTimeout(end, MAX_TASK_MS);

    return {
        update: (patch) => {
            if (ended) return;
            useLoadingSplash.setState(s => ({
                tasks: s.tasks.map(t => (t.id === id ? { ...t, ...patch } : t)),
            }));
        },
        end,
    };
}

/** Run `task` with the splash shown while it is pending (if it takes long enough). */
export async function withLoadingSplash<T>(label: string, task: () => Promise<T>): Promise<T> {
    const handle = beginLoadingSplash(label);
    try {
        return await task();
    } finally {
        handle.end();
    }
}
