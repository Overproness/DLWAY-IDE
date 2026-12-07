// The one-time background services the web shell starts (StudioShell.tsx): job handlers and the job
// runner, pipeline adapters, scheduler and mirror, research recovery, notifications.
import { registerGcJobHandler } from '@/lib/jobs/handlers/gc';
import { registerProfileJobHandler } from '@/lib/jobs/handlers/profile';
import { registerBundleExportJobHandler } from '@/lib/jobs/handlers/bundleExport';
import { registerArchiveJobHandler } from '@/lib/jobs/handlers/archive';
import { registerPipelineStepJobHandler } from '@/lib/jobs/handlers/pipelineStep';
import { registerLiveJobHandlers } from '@/lib/jobs/liveWork';
import { registerJobHandler, startScheduler } from '@/lib/jobs/runner';
import { startJobNotifier } from '@/lib/jobs/notify';
import { warmEngineInBackground } from '@/lib/dataHub/engine';
import { watchForModelsToCompare } from '@/lib/ml/compareModelsAuto';
import { onTrustChanged, trustStatus } from '../../../infrastructure/workspace/trust';
import { currentFolder, onFolderChange } from './project';
import { whileTrusted } from './trustGate';

let stop: (() => void) | null = null;

export function startStudioServices(): () => void {
    if (stop) return stop;
    const cleanups: Array<() => void> = [];
    let stopped = false;
    const later = (load: () => Promise<(() => void) | undefined>) => {
        void load()
            .then((cleanup) => {
                if (!cleanup) return;
                if (stopped) cleanup();
                else cleanups.push(cleanup);
            })
            .catch((error) => console.warn('[studio] service did not start', error));
    };

    registerGcJobHandler();
    registerProfileJobHandler();
    registerBundleExportJobHandler();
    registerArchiveJobHandler();
    registerPipelineStepJobHandler();
    registerLiveJobHandlers();
    registerJobHandler('extract', async (context) => (await import('@/lib/research/workflow')).researchExtractionJob(context));
    registerJobHandler('researchStage', async (context) => (await import('@/lib/research/workflow')).researchFigureJob(context));
    registerJobHandler('ocr', async (context) => (await import('@/lib/research/workflow')).researchOcrJob(context));
    registerJobHandler('integrity', async (context) => (await import('@/lib/dataHub/integrity/background')).integrityJob(context));
    later(async () => (await import('@/lib/research/workflow')).installResearchRecovery());
    later(async () => {
        await import('@/lib/pipelines/adapters');
        return undefined;
    });
    cleanups.push(startScheduler());
    // Schedules start a project's own work: only in a trusted folder (docs/mvs/decisions.md D-15). Rust drives the
    // passes and watches the folder (docs/native-port/07 step 3); the web's own timer-driven scheduler is not started.
    cleanups.push(whileTrusted(async () => (await import('./pipelineClock')).startNativePipelineScheduler(), { currentFolder, onFolderChange, trustStatus, onTrustChanged }));
    later(async () => (await import('@/lib/pipelines/portability/folderMirror')).startPipelineMirror());
    // Published pipelines lowered to plans Rust runs without this frame (docs/mvs/decisions.md D-26).
    later(async () => (await import('./nativePlans')).startNativePlans());
    // A pipeline is run by one at a time: this frame's runs wait for one running without it, and are marked for those that would start (docs/mvs/decisions.md D-30).
    later(async () => (await import('./nativeRunGate')).startNativeRunGate());
    later(async () => (await import('@/lib/pipelines/runtime/runNotify')).startRunNotifier());
    cleanups.push(startJobNotifier());
    // Dropped and chosen files are read by path where the window can tell it (docs/native-port/03 step 2b).
    later(async () => (await import('../platform/fs/pickedPaths')).watchPickedFiles());
    // The TF.js worker reads image datasets from the project's store (src/public/studio-tfjs-worker.js).
    later(async () => (await import('./workerStore')).answerWorkersAboutTheStore());
    // PrepFlow's worker has its picture steps run natively through this frame (docs/mvs/decisions.md D-27).
    later(async () => (await import('./workerNative')).answerWorkersNatively());
    warmEngineInBackground();
    watchForModelsToCompare();

    stop = () => {
        stopped = true;
        cleanups.forEach((cleanup) => cleanup());
        stop = null;
    };
    return stop;
}
