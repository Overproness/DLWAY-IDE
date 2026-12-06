// Adapter for the Model Serving module — the only place that talks to
// Tauri for serve_* commands. Launching/stopping the actual server process
// goes through the shared module job runner (`moduleJobsRepository`), not
// here — see `application/modules/serving/service.ts`'s JobSpec builders
// used by the panel.

import { invoke } from '../../tauri_bridge';
import type { IServingRepository, LoadResult, ServeTestResult, ServingCapabilities, ServingSetup } from '../../domain/modules/serving';

export const servingRepository: IServingRepository = {
    detect(root?: string | null): Promise<ServingCapabilities> {
        return invoke<ServingCapabilities>('serve_detect', { root: root ?? null });
    },
    packageFiles(root: string, name: string, files: Record<string, string>): Promise<{ dir: string; files: string[] }> {
        return invoke<{ dir: string; files: string[] }>('serve_package', { root, name, files });
    },
    health(url: string): Promise<{ statusCode: number; latencyMs: number }> {
        return invoke<{ statusCode: number; latencyMs: number }>('serve_health', { url });
    },
    test(url: string, input: unknown): Promise<ServeTestResult> {
        return invoke<ServeTestResult>('serve_test', { url, input });
    },
    load(url: string, input: unknown, n: number, concurrency: number): Promise<LoadResult> {
        return invoke<LoadResult>('serve_load', { url, input, n, concurrency });
    },
    writeDeploy(root: string, files: Array<{ path: string; content: string }>): Promise<{ written: string[] }> {
        const pairs = files.map((f) => [f.path, f.content] as [string, string]);
        return invoke<{ written: string[] }>('serve_write_deploy', { root, files: pairs });
    },
    setupSave(root: string, setup: ServingSetup): Promise<void> {
        return invoke<void>('serve_setup_save', { root, setup });
    },
    setupList(root: string): Promise<ServingSetup[]> {
        return invoke<ServingSetup[]>('serve_setup_list', { root });
    },
    setupDelete(root: string, name: string): Promise<void> {
        return invoke<void>('serve_setup_delete', { root, name });
    },
};
