// Adapter for the AutoML module — the only place that talks to Tauri for
// automl_* commands. Running a search (native's `ml_studio_hpo`, or a
// generated FLAML/auto-sklearn/H2O script via the module job runner)
// happens from the panel, reusing the ML Studio adapter / `useModuleJob`
// respectively — not through this repository.

import { invoke } from '../../tauri_bridge';
import type { AutoMlCapabilities, AutoMlConfig, AutoMlRun, IAutoMlRepository, LeaderboardEntry } from '../../domain/modules/automl';

export const automlRepository: IAutoMlRepository = {
    detect(): Promise<AutoMlCapabilities> {
        return invoke<AutoMlCapabilities>('automl_detect');
    },
    createRun(root: string, config: AutoMlConfig): Promise<AutoMlRun> {
        return invoke<AutoMlRun>('automl_create_run', { root, config });
    },
    runs(root: string): Promise<AutoMlRun[]> {
        return invoke<AutoMlRun[]>('automl_runs', { root });
    },
    run(root: string, runId: string): Promise<AutoMlRun> {
        return invoke<AutoMlRun>('automl_run', { root, runId });
    },
    writeScript(root: string, runId: string, code: string): Promise<string> {
        return invoke<string>('automl_write_script', { root, runId, code });
    },
    readNativeHpoResults(root: string): Promise<LeaderboardEntry[]> {
        return invoke<LeaderboardEntry[]>('automl_read_native_hpo_results', { root });
    },
    readGenericLeaderboard(path: string): Promise<LeaderboardEntry[]> {
        return invoke<LeaderboardEntry[]>('automl_read_generic_leaderboard', { path });
    },
    saveLeaderboard(root: string, runId: string, leaderboard: LeaderboardEntry[]): Promise<AutoMlRun> {
        return invoke<AutoMlRun>('automl_save_leaderboard', { root, runId, leaderboard });
    },
    promote(root: string, runId: string, modelId: string): Promise<{ promoted: boolean; message: string }> {
        return invoke<{ promoted: boolean; message: string }>('automl_promote', { root, runId, modelId });
    },
};
