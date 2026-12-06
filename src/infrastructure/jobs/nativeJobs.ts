// The native job queue (docs/native-port/17 step J1, src-tauri/src/domain/jobs): file conversions, large-table
// conversions and native pipeline runs, kept in <DLWAY home>/jobs.db so runs from a terminal show here too.
import { invoke } from '@tauri-apps/api/core';

export type NativeJobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface NativeJob {
    id: string;
    kind: string;
    title: string;
    project: string | null;
    state: NativeJobState;
    /** 0–100, when the job can say. */
    percent: number | null;
    stage: string | null;
    log: string[];
    error: string | null;
    createdMs: number;
    startedMs: number | null;
    finishedMs: number | null;
}

export const listNativeJobs = (limit = 30) => invoke<NativeJob[]>('jobs_list', { limit });
export const cancelNativeJob = (id: string) => invoke<boolean>('jobs_cancel', { id });
export const clearFinishedNativeJobs = () => invoke<void>('jobs_clear_finished');

const ACTIVE: NativeJobState[] = ['queued', 'running'];
export const nativeJobActive = (job: Pick<NativeJob, 'state'>) => ACTIVE.includes(job.state);

/** What the Jobs panel shows of a job: its stage while it runs, how it ended after. */
export function nativeJobStatus(job: NativeJob): string {
    if (job.state === 'running') return job.stage ?? 'running';
    if (job.state === 'queued') return 'waiting to start';
    if (job.state === 'succeeded') return 'done';
    if (job.state === 'cancelled') return 'stopped';
    return job.error ? `${job.state}: ${job.error}` : job.state;
}
