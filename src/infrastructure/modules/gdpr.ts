// Adapter for the GDPR Checker — the only place that talks to Tauri for
// gdpr_* commands. Shared findings commands go through findings.ts instead.

import { invoke } from '../../tauri_bridge';
import type { GdprConfig, GdprSummary, IGdprRepository, PiiCategoryLocations, PiiLocation, RopaRow } from '../../domain/modules/gdpr';

export const gdprRepository: IGdprRepository = {
    scan(root: string): Promise<GdprSummary> {
        return invoke<GdprSummary>('gdpr_scan', { root });
    },
    piiMap(root: string): Promise<PiiCategoryLocations[]> {
        return invoke<PiiCategoryLocations[]>('gdpr_pii_map', { root });
    },
    where(root: string, category: string): Promise<PiiLocation[]> {
        return invoke<PiiLocation[]>('gdpr_where', { root, category });
    },
    ropaGet(root: string): Promise<RopaRow[]> {
        return invoke<RopaRow[]>('gdpr_ropa_get', { root });
    },
    ropaSave(root: string, rows: RopaRow[]): Promise<void> {
        return invoke<void>('gdpr_ropa_save', { root, rows });
    },
    configGet(root: string): Promise<GdprConfig> {
        return invoke<GdprConfig>('gdpr_config_get', { root });
    },
    configSave(root: string, config: GdprConfig): Promise<void> {
        return invoke<void>('gdpr_config_save', { root, config });
    },
};
