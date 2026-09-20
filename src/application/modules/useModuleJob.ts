import { useCallback, useEffect, useRef, useState } from 'react';
import { moduleJobsRepository } from '../../infrastructure/modules/moduleJobs';
import type { JobSpec, JobState } from '../../domain/modules/jobs';
import { appendCapped } from './moduleJobUtils';

const MAX_LINES = 2000;

export interface ModuleJobLine {
    stream: 'out' | 'err';
    text: string;
}

export interface UseModuleJobResult {
    jobId: string | null;
    state: JobState | null;
    lines: ModuleJobLine[];
    exitCode: number | null;
    busy: boolean;
    error: string | null;
    start: (spec: Omit<JobSpec, 'module_id'>) => Promise<void>;
    cancel: () => Promise<void>;
    clear: () => void;
}

/**
 * Drives one module job at a time for the given moduleId — starts it,
 * streams its stdout/stderr into a capped ring buffer, and tracks terminal
 * state. Every CLI-orchestrating module panel (Lighthouse, DVC, MLflow, …)
 * uses this instead of talking to the job runner directly.
 */
export function useModuleJob(moduleId: string): UseModuleJobResult {
    const [jobId, setJobId] = useState<string | null>(null);
    const [state, setState] = useState<JobState | null>(null);
    const [lines, setLines] = useState<ModuleJobLine[]>([]);
    const [exitCode, setExitCode] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const jobIdRef = useRef<string | null>(null);

    useEffect(() => {
        let unsubOutput: (() => void) | undefined;
        let unsubDone: (() => void) | undefined;
        let disposed = false;

        moduleJobsRepository
            .onOutput((e) => {
                if (e.job_id !== jobIdRef.current || e.module_id !== moduleId) return;
                setLines((prev) =>
                    appendCapped(prev, e.lines.map((text) => ({ stream: e.stream, text })), MAX_LINES),
                );
            })
            .then((u) => {
                if (disposed) u();
                else unsubOutput = u;
            });

        moduleJobsRepository
            .onDone((e) => {
                if (e.job_id !== jobIdRef.current || e.module_id !== moduleId) return;
                setState(e.state);
                setExitCode(e.exit_code ?? null);
            })
            .then((u) => {
                if (disposed) u();
                else unsubDone = u;
            });

        return () => {
            disposed = true;
            unsubOutput?.();
            unsubDone?.();
        };
    }, [moduleId]);

    const start = useCallback(
        async (spec: Omit<JobSpec, 'module_id'>) => {
            setLines([]);
            setExitCode(null);
            setError(null);
            setState('running');
            try {
                const handle = await moduleJobsRepository.start({ ...spec, module_id: moduleId });
                jobIdRef.current = handle.job_id;
                setJobId(handle.job_id);
            } catch (e) {
                setState('failed');
                setError(String(e));
            }
        },
        [moduleId],
    );

    const cancel = useCallback(async () => {
        if (jobIdRef.current) await moduleJobsRepository.cancel(jobIdRef.current);
    }, []);

    const clear = useCallback(() => {
        setLines([]);
        setExitCode(null);
        setState(null);
        setError(null);
        setJobId(null);
        jobIdRef.current = null;
    }, []);

    return {
        jobId,
        state,
        lines,
        exitCode,
        busy: state === 'running',
        error,
        start,
        cancel,
        clear,
    };
}
