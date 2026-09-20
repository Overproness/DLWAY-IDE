// Adapter for the Model Monitoring module — the only place that talks to
// Tauri for mon_* commands. Everything here is native Rust computation
// (no job runner, no external tool).

import { invoke } from '../../tauri_bridge';
import type { Baseline, DriftReport, IMonitoringRepository, Monitor, Thresholds } from '../../domain/modules/monitoring';

export const monitoringRepository: IMonitoringRepository = {
    create(root: string, name: string, baselineSource: string, targetColumn?: string, thresholds?: Thresholds): Promise<Monitor> {
        return invoke<Monitor>('mon_create', { root, name, baselineSource, targetColumn, thresholds });
    },
    list(root: string): Promise<Monitor[]> {
        return invoke<Monitor[]>('mon_list', { root });
    },
    buildBaseline(root: string, monitorId: string, dataPath: string, targetCol?: string): Promise<Baseline> {
        return invoke<Baseline>('mon_build_baseline', { root, monitorId, dataPath, targetCol });
    },
    getBaseline(root: string, monitorId: string): Promise<Baseline> {
        return invoke<Baseline>('mon_get_baseline', { root, monitorId });
    },
    scoreBatch(root: string, monitorId: string, dataPath: string, labelsPath?: string, predsPath?: string): Promise<DriftReport> {
        return invoke<DriftReport>('mon_score_batch', { root, monitorId, dataPath, labelsPath, predsPath });
    },
    batches(root: string, monitorId: string): Promise<DriftReport[]> {
        return invoke<DriftReport[]>('mon_batches', { root, monitorId });
    },
};
