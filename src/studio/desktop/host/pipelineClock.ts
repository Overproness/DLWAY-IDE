// The pipeline scheduler on the desktop (docs/native-port/07 step 3): Rust owns when it looks. The decision stays the
// web's (`schedulerTick` in lib/pipelines/runtime/scheduler.ts, with its real dependencies), but the passes come from
// Rust (src-tauri commands/pipelines.rs): every 30 seconds, at the next schedule's due time, and when a file appears
// or changes in the project folder. Page timers are slowed down by the WebView while the window is hidden; Rust's are
// not, so schedules fire on time and file-arrival pipelines start within a second or two.
//
// Until this scheduler runs (no Studio module opened since DLWAY started), Rust runs the pipelines that have a native
// plan on their schedule itself (docs/mvs/decisions.md D-26). Each pass first tells Rust it runs (`pipelines_frame`),
// waits for a plan Rust is running, and adopts what Rust ran (nativeSchedule.ts), so a time is never run twice.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { subscribeProject } from '@/lib/project-store';
import { currentFolder, onFolderChange } from './project';

export async function startNativePipelineScheduler(): Promise<() => void> {
    const scheduler = await import('@/lib/pipelines/runtime/scheduler');
    const { listDefinitionsByProject } = await import('@/lib/pipelines/definitions/revisionStore');
    const { getActiveProjectId } = await import('@/lib/project-store');
    void import('@/lib/pipelines/settings').then((m) => m.loadPipelineSettings()).catch(() => {});
    const deps = scheduler.realDeps();
    let running = false;
    let again = false;
    let stopped = false;

    /** Asks Rust to wake the scheduler at the earliest time a timed trigger comes due. */
    const wakeForNext = async () => {
        const projectId = getActiveProjectId();
        if (!projectId) return;
        const definitions = await listDefinitionsByProject(projectId);
        let next = 0;
        for (const d of definitions) {
            const t = d.trigger;
            if (d.archived || !t?.enabled || !('nextDueAt' in t) || typeof t.nextDueAt !== 'number') continue;
            if (next === 0 || t.nextDueAt < next) next = t.nextDueAt;
        }
        await invoke('pipelines_wake_at', { at: next });
        // A schedule that moved gets its native plan lowered again.
        void import('./nativePlans').then((m) => m.noteTriggers(definitions)).catch(() => {});
    };

    const tick = async () => {
        if (stopped) return;
        if (running) {
            again = true;
            return;
        }
        running = true;
        try {
            // Rust leaves schedules to this scheduler from here; when it is running a plan, the pass waits for it
            // (`pipelines-native-run` comes when it is done).
            if (await invoke<boolean>('pipelines_frame', { active: true }).catch(() => false)) return;
            const folder = currentFolder();
            const projectId = getActiveProjectId();
            if (folder && projectId) {
                const adoption = await import('./nativeSchedule');
                const adopted = await adoption.adoptNativeRuns(folder, projectId).catch((error) => {
                    console.warn('[pipelines] what ran without the Studio was not taken over:', error);
                    return 0;
                });
                if (adopted > 0) console.info(`[pipelines] took over ${adopted} schedule(s) run without the Studio.`);
                const files = await adoption.adoptNativeFiles(folder, projectId).catch((error) => {
                    console.warn('[pipelines] the files seen without the Studio were not taken over:', error);
                    return 0;
                });
                if (files > 0) console.info(`[pipelines] took over what ${files} file trigger(s) saw without the Studio.`);
            }
            await import('@/lib/pipelines/adapters');
            const result = await scheduler.schedulerTick(deps);
            // The last passes, for diagnostics (and the real-window checks).
            const log = ((window as unknown as { __dlwayPipelinePasses?: unknown[] }).__dlwayPipelinePasses ??= []);
            log.push({ at: Date.now(), ...result });
            if (log.length > 20) log.shift();
            await wakeForNext();
        } catch (error) {
            console.warn('Pipeline scheduler pass failed:', error);
        } finally {
            running = false;
            if (again && !stopped) {
                again = false;
                void tick();
            }
        }
    };

    const watch = () => void invoke('pipelines_watch', { root: currentFolder() }).catch((error) => console.warn('[pipelines] the project folder is not watched:', error));
    const offTick = await listen('pipelines-tick', () => void tick());
    const offFiles = await listen('pipelines-files', () => void tick());
    const offNative = await listen('pipelines-native-run', () => void tick());
    await invoke('pipelines_clock_start');
    // From now on Rust leaves schedules to this scheduler (its first pass comes in a few seconds).
    void invoke('pipelines_frame', { active: true }).catch(() => {});
    watch();
    const offFolder = onFolderChange(watch);
    // A change to the project (a new dataset version, a trigger set) is looked at shortly after.
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const offProject = subscribeProject(() => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => void tick(), 2_000);
    });
    // So does a pipeline published or changed.
    const { subscribePipelineEvents } = await import('@/lib/pipelines/events');
    const offPipelines = subscribePipelineEvents((event) => {
        if (event.kind === 'run') return;
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => void tick(), 2_000);
    });
    // The first pass waits a little so the project store and datasets have loaded.
    const first = setTimeout(() => void tick(), 5_000);
    return () => {
        stopped = true;
        offTick();
        offFiles();
        offNative();
        offFolder();
        offProject();
        offPipelines();
        clearTimeout(first);
        if (debounce) clearTimeout(debounce);
        void invoke('pipelines_watch', { root: null }).catch(() => {});
        void invoke('pipelines_wake_at', { at: 0 }).catch(() => {});
        void invoke('pipelines_frame', { active: false }).catch(() => {});
    };
}
