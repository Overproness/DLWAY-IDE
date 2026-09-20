// Adapter for the OWASP Top 10 Checker — the only place that talks to
// Tauri for owasp_* commands. Shared findings/job-runner commands go
// through findings.ts / moduleJobs.ts instead.

import { invoke } from '../../tauri_bridge';
import type { IOwaspRepository, OwaspConfig, OwaspScanSummary } from '../../domain/modules/owasp';

export const owaspRepository: IOwaspRepository = {
    scan(root: string): Promise<OwaspScanSummary> {
        return invoke<OwaspScanSummary>('owasp_scan', { root });
    },
    secretsOnly(root: string): Promise<number> {
        return invoke<number>('owasp_secrets_only', { root });
    },
    suppress(root: string, findingId?: string, secretHash?: string): Promise<void> {
        return invoke<void>('owasp_suppress', { root, findingId, secretHash });
    },
    a06Available(): Promise<boolean> {
        return invoke<boolean>('owasp_a06_available', {});
    },
    configGet(root: string): Promise<OwaspConfig> {
        return invoke<OwaspConfig>('owasp_config_get', { root });
    },
    configSave(root: string, config: OwaspConfig): Promise<void> {
        return invoke<void>('owasp_config_save', { root, config });
    },
};
