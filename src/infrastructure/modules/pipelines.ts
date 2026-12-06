// Adapter for the MLOps Pipelines module — the only place that talks to
// Tauri for pipe_* commands. Native-run execution reuses the shared
// module job runner + sibling modules' own repositories directly from the
// panel — not through this repository.

import { invoke } from '../../tauri_bridge';
import type { IPipelinesRepository, Pipeline, PipelineRun, PipelinesCapabilities } from '../../domain/modules/pipelines';

export const pipelinesRepository: IPipelinesRepository = {
    detect(root?: string | null): Promise<PipelinesCapabilities> {
        return invoke<PipelinesCapabilities>('pipe_detect', { root: root ?? null });
    },
    save(root: string, pipeline: Pipeline): Promise<void> {
        return invoke<void>('pipe_save', { root, pipeline });
    },
    get(root: string, pipelineId: string): Promise<Pipeline> {
        return invoke<Pipeline>('pipe_get', { root, pipelineId });
    },
    list(root: string): Promise<Pipeline[]> {
        return invoke<Pipeline[]>('pipe_list', { root });
    },
    delete(root: string, pipelineId: string): Promise<void> {
        return invoke<void>('pipe_delete', { root, pipelineId });
    },
    writeGeneratedCode(root: string, pipelineId: string, filename: string, code: string): Promise<string> {
        return invoke<string>('pipe_write_generated_code', { root, pipelineId, filename, code });
    },
    saveRun(root: string, run: PipelineRun): Promise<void> {
        return invoke<void>('pipe_save_run', { root, run });
    },
    runs(root: string, pipelineId: string): Promise<PipelineRun[]> {
        return invoke<PipelineRun[]>('pipe_runs', { root, pipelineId });
    },
    run(root: string, pipelineId: string, runId: string): Promise<PipelineRun> {
        return invoke<PipelineRun>('pipe_run', { root, pipelineId, runId });
    },
};
