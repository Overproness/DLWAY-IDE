// Adapter for the Executive Summary Builder — the only place that talks
// to Tauri for execsum_* commands.

import { invoke } from '../../tauri_bridge';
import type { ExecSummaryConfig, ExecSummaryModel, IExecSummaryRepository } from '../../domain/modules/execSummary';

export const execSummaryRepository: IExecSummaryRepository = {
    build(root: string, config: ExecSummaryConfig): Promise<ExecSummaryModel> {
        return invoke<ExecSummaryModel>('execsum_build', { root, config });
    },
    snapshot(root: string, riskScore: number, criticals: number): Promise<void> {
        return invoke<void>('execsum_snapshot', { root, riskScore, criticals });
    },
    configGet(root: string): Promise<ExecSummaryConfig> {
        return invoke<ExecSummaryConfig>('execsum_config_get', { root });
    },
    configSave(root: string, config: ExecSummaryConfig): Promise<void> {
        return invoke<void>('execsum_config_save', { root, config });
    },
    write(root: string, path: string, content: string): Promise<string> {
        return invoke<string>('execsum_write', { root, path, content });
    },
};
