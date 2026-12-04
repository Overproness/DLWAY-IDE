// Runs a background service only while the Studio's folder may run its own work (docs/native-port/13 step 2):
// the pipeline scheduler starts a project's schedules and code steps, so an untrusted folder gets none. With no
// folder open, the records are the app's own and the service runs.
type Stop = (() => void) | undefined;

export interface TrustSources {
    currentFolder(): string | null;
    onFolderChange(listener: () => void): () => void;
    trustStatus(root: string): Promise<boolean>;
    onTrustChanged(listener: () => void): Promise<() => void> | (() => void);
}

/** Starts `start` while the current folder is trusted and stops it when it is not; returns the cleanup. */
export function whileTrusted(start: () => Promise<Stop>, deps: TrustSources): () => void {
    let running: Promise<Stop> | null = null;
    let disposed = false;
    let check = 0;

    const stop = () => {
        const was = running;
        running = null;
        void was?.then((cleanup) => cleanup?.());
    };

    const update = async () => {
        const mine = ++check;
        const root = deps.currentFolder();
        const allowed = root ? await deps.trustStatus(root).catch(() => false) : true;
        if (disposed || mine !== check) return;
        if (allowed && !running) running = start().catch((error) => {
            console.warn('[studio] service did not start', error);
            return undefined;
        });
        else if (!allowed && running) stop();
    };

    const offFolder = deps.onFolderChange(() => void update());
    const offTrust = deps.onTrustChanged(() => void update());
    void update();
    return () => {
        disposed = true;
        offFolder();
        void Promise.resolve(offTrust).then((off) => off()).catch(() => {});
        stop();
    };
}
