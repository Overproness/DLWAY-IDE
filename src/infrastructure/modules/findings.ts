// Adapter for the shared findings store (Phase 0 §4.5) — the only place
// that talks to Tauri for findings query/status/stats/export.

import { invoke } from '../../tauri_bridge';
import type {
    Finding,
    FindingsFilter,
    FindingsStats,
    FindingStatus,
    IFindingsRepository,
} from '../../domain/modules/findings';

export const findingsRepository: IFindingsRepository = {
    query(root: string, filter: FindingsFilter): Promise<Finding[]> {
        return invoke<Finding[]>('findings_query', { root, filter });
    },
    setStatus(root: string, ids: string[], status: FindingStatus): Promise<number> {
        return invoke<number>('findings_set_status', { root, ids, status });
    },
    stats(root: string): Promise<FindingsStats> {
        return invoke<FindingsStats>('findings_stats', { root });
    },
    exportJson(root: string, filter: FindingsFilter): Promise<string> {
        return invoke<string>('findings_export', { root, filter });
    },
};
