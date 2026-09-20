// Accessibility Checker domain types — mirror a11y.rs's wire format.
// Findings themselves reuse the shared findings.ts types; this file only
// covers what's specific to this module (scan summary, contrast pairs,
// config).

export type WcagLevel = 'A' | 'AA' | 'AAA';
export type WcagVersion = '2.1' | '2.2';

export interface A11yScanSummary {
    total: number;
    by_severity: Record<string, number>;
    by_rule: Record<string, number>;
    files_scanned: number;
    truncated: boolean;
}

export interface ContrastPair {
    fg: string;
    bg: string;
    ratio: number;
    required_aa: number;
    required_aaa: number;
    file: string;
    line: number;
    pass_aa: boolean;
}

export interface A11yConfig {
    level: WcagLevel;
    wcag_version: WcagVersion;
    ignore_globs: string[];
    disabled_rules: string[];
}

export const DEFAULT_A11Y_CONFIG: A11yConfig = {
    level: 'AA',
    wcag_version: '2.2',
    ignore_globs: [],
    disabled_rules: [],
};

export interface IA11yRepository {
    scan(root: string): Promise<A11yScanSummary>;
    contrastPairs(root: string): Promise<ContrastPair[]>;
    contrastCheck(fg: string, bg: string): Promise<number>;
    parseAxe(root: string, url: string, reportJson: string): Promise<number>;
    configGet(root: string): Promise<A11yConfig>;
    configSave(root: string, config: A11yConfig): Promise<void>;
}
