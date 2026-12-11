// Updating DLWAY (docs/native-port/15 item 9): ask the release page for a newer version, download it, save the open
// files and restart into it. This holds what the update window shows (components/updater/UpdateDialog.tsx).
//
// Nothing is looked up unless the person asks, or has turned on the automatic check in the update window.
import { findUpdate, restartApp, type PendingUpdate } from '../../infrastructure/updater/updaterRepository';
import { useStore } from '../../store';
import { saveTab } from '../editor/saveFile';

export type UpdatePhase = 'closed' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';

export interface UpdateState {
    phase: UpdatePhase;
    /** A newer version was found by the automatic check and the window has not been opened for it. */
    announce: boolean;
    version: string;
    currentVersion: string;
    notes: string;
    date: string | null;
    received: number;
    total: number;
    message: string;
}

export const AUTO_CHECK_KEY = 'dlway.updates.auto';
const LAST_CHECK_KEY = 'dlway.updates.checkedAt';
const DAY = 24 * 60 * 60 * 1000;

const initial: UpdateState = { phase: 'closed', announce: false, version: '', currentVersion: '', notes: '', date: null, received: 0, total: 0, message: '' };
let state = initial;
let pending: PendingUpdate | null = null;
const listeners = new Set<() => void>();

const set = (change: Partial<UpdateState>) => {
    state = { ...state, ...change };
    listeners.forEach((listener) => listener());
};

export const updateState = () => state;
export const subscribeUpdate = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
const found = (update: PendingUpdate) => ({ version: update.version, currentVersion: update.currentVersion, notes: update.notes, date: update.date });

/** "Help: Check for Updates". */
export async function checkForUpdates(): Promise<void> {
    // A download or an install in progress is only shown again.
    if (state.phase === 'downloading' || state.phase === 'installing' || state.phase === 'checking') return;
    if (state.phase === 'ready') return;
    set({ phase: 'checking', announce: false, message: '' });
    try {
        pending = await findUpdate();
        // Closed while looking: stay closed.
        if (updateState().phase !== 'checking') return;
        set(pending ? { phase: 'available', ...found(pending) } : { phase: 'latest' });
    } catch (error) {
        set({ phase: 'error', message: reason(error) });
    }
}

/** At start, at most once a day, and only when the person turned it on. Says nothing unless there is something. */
export async function checkOnStart(storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage, now = Date.now()): Promise<void> {
    if (storage.getItem(AUTO_CHECK_KEY) !== '1') return;
    if (now - Number(storage.getItem(LAST_CHECK_KEY) ?? 0) < DAY) return;
    storage.setItem(LAST_CHECK_KEY, String(now));
    try {
        pending = await findUpdate();
        if (pending && state.phase === 'closed') set({ announce: true, ...found(pending) });
    } catch {
        // Offline at start is not worth a message.
    }
}

/** Shows what the automatic check found. */
export function showFoundUpdate(): void {
    if (pending) set({ phase: 'available', announce: false });
}

export function closeUpdate(): void {
    // An install cannot be left half done; a download carries on and the window can be reopened.
    if (state.phase === 'installing') return;
    set({ phase: 'closed', announce: false });
}

/** Opens the window again on a download that is running or done. */
export function reopenUpdate(): boolean {
    if (!pending || state.phase !== 'closed' || !state.total) return false;
    set({ phase: state.received >= state.total ? 'ready' : 'downloading' });
    return true;
}

export async function downloadUpdate(): Promise<void> {
    if (!pending) return;
    set({ phase: 'downloading', received: 0, total: 0, message: '' });
    try {
        await pending.download((received, total) => set({ received, total }));
        set({ phase: state.phase === 'closed' ? 'closed' : 'ready', received: state.total || state.received || 1, total: state.total || state.received || 1 });
    } catch (error) {
        set({ phase: 'error', message: reason(error), total: 0 });
    }
}

export async function installUpdate(): Promise<void> {
    if (!pending || state.phase !== 'ready') return;
    set({ phase: 'installing', message: '' });
    try {
        const blocked = await saveOpenFiles();
        if (blocked) {
            set({ phase: 'ready', message: blocked });
            return;
        }
        // On Windows the app ends inside install().
        await pending.install();
        await restartApp();
    } catch (error) {
        set({ phase: 'error', message: reason(error) });
    }
}

/** Saves every modified tab. Says why not when one has no file to be saved to, so closing the app would lose it. */
async function saveOpenFiles(): Promise<string> {
    const modified = useStore.getState().tabs.filter((t) => t.isModified);
    const withoutFile = modified.filter((t) => !t.path || t.path.startsWith('untitled:') || t.path.includes('://'));
    if (withoutFile.length > 0) return `Nothing was installed. Save or close these first: ${withoutFile.map((t) => t.filename).join(', ')}`;
    for (const tab of modified) await saveTab(tab.id);
    return '';
}
