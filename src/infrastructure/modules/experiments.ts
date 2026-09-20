// Adapter for the Experiment Tracker module — the only place that talks to
// Tauri for exp_* commands.

import { invoke } from '../../tauri_bridge';
import type { ArtifactEntry, Experiment, IExperimentTrackerRepository, MetricHistory, Run, TrackerBackend } from '../../domain/modules/experiments';

export const experimentTrackerRepository: IExperimentTrackerRepository = {
    detect(root: string): Promise<TrackerBackend[]> {
        return invoke<TrackerBackend[]>('exp_detect', { root });
    },
    defaultSqlitePath(root: string): Promise<string | null> {
        return invoke<string | null>('exp_default_sqlite_path', { root });
    },
    listExperiments(root: string, backend: TrackerBackend, sqlitePath?: string): Promise<Experiment[]> {
        return invoke<Experiment[]>('exp_list_experiments', { root, backend, sqlitePath });
    },
    listRuns(root: string, backend: TrackerBackend, experimentId: string, sqlitePath?: string): Promise<Run[]> {
        return invoke<Run[]>('exp_list_runs', { root, backend, experimentId, sqlitePath });
    },
    runDetail(root: string, backend: TrackerBackend, runId: string, sqlitePath?: string): Promise<Run | null> {
        return invoke<Run | null>('exp_run_detail', { root, backend, runId, sqlitePath });
    },
    metricHistory(root: string, backend: TrackerBackend, runId: string, key: string, sqlitePath?: string): Promise<MetricHistory> {
        return invoke<MetricHistory>('exp_metric_history', { root, backend, runId, key, sqlitePath });
    },
    artifacts(root: string, backend: TrackerBackend, runId: string, sqlitePath?: string): Promise<ArtifactEntry[]> {
        return invoke<ArtifactEntry[]>('exp_artifacts', { root, backend, runId, sqlitePath });
    },
};
