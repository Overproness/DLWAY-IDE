// Adapter for the shared module job runner (Phase 0 §4.4) — the only place
// that talks to Tauri for job start/cancel/status/tail and job events.

import { invoke, listen } from '../../tauri_bridge';
import type {
    IModuleJobsRepository,
    JobDoneEvent,
    JobHandle,
    JobOutputEvent,
    JobRecord,
    JobSpec,
} from '../../domain/modules/jobs';

export const moduleJobsRepository: IModuleJobsRepository = {
    start(spec: JobSpec): Promise<JobHandle> {
        return invoke<JobHandle>('module_job_start', { spec });
    },
    cancel(jobId: string): Promise<void> {
        return invoke<void>('module_job_cancel', { jobId });
    },
    status(jobId: string): Promise<JobRecord> {
        return invoke<JobRecord>('module_job_status', { jobId });
    },
    list(moduleId: string): Promise<JobRecord[]> {
        return invoke<JobRecord[]>('module_job_list', { moduleId });
    },
    tail(jobId: string, lines: number): Promise<string[]> {
        return invoke<string[]>('module_job_tail', { jobId, lines });
    },
    async onOutput(handler: (event: JobOutputEvent) => void): Promise<() => void> {
        return listen<JobOutputEvent>('module-job-output', (e) => handler(e.payload));
    },
    async onDone(handler: (event: JobDoneEvent) => void): Promise<() => void> {
        return listen<JobDoneEvent>('module-job-done', (e) => handler(e.payload));
    },
};
