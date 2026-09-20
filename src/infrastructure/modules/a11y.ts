// Adapter for the Accessibility Checker — the only place that talks to
// Tauri for a11y_* commands. Shared findings/job-runner commands go through
// findings.ts / moduleJobs.ts instead.

import { invoke } from '../../tauri_bridge';
import type { A11yConfig, A11yScanSummary, ContrastPair, IA11yRepository } from '../../domain/modules/a11y';

export const a11yRepository: IA11yRepository = {
    scan(root: string): Promise<A11yScanSummary> {
        return invoke<A11yScanSummary>('a11y_scan', { root });
    },
    contrastPairs(root: string): Promise<ContrastPair[]> {
        return invoke<ContrastPair[]>('a11y_contrast_pairs', { root });
    },
    contrastCheck(fg: string, bg: string): Promise<number> {
        return invoke<number>('a11y_contrast_check', { fg, bg });
    },
    parseAxe(root: string, url: string, reportJson: string): Promise<number> {
        return invoke<number>('a11y_parse_axe', { root, url, reportJson });
    },
    configGet(root: string): Promise<A11yConfig> {
        return invoke<A11yConfig>('a11y_config_get', { root });
    },
    configSave(root: string, config: A11yConfig): Promise<void> {
        return invoke<void>('a11y_config_save', { root, config });
    },
};
