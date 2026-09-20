// OWASP Top 10 Checker domain types — mirror owasp.rs's wire format.
// Findings themselves reuse the shared findings.ts types.

export type OwaspConfidence = 'high' | 'medium' | 'low';

export interface OwaspScanSummary {
    total: number;
    by_category: Record<string, number>;
    by_severity: Record<string, number>;
    secrets: number;
    files_scanned: number;
    truncated: boolean;
}

export interface OwaspConfig {
    min_confidence: OwaspConfidence;
    ignore_globs: string[];
    disabled_rules: string[];
    /** sha256 hex digests of allowlisted secrets — never the secret values. */
    allowlist: string[];
}

export const DEFAULT_OWASP_CONFIG: OwaspConfig = {
    min_confidence: 'medium',
    ignore_globs: [],
    disabled_rules: [],
    allowlist: [],
};

export interface IOwaspRepository {
    scan(root: string): Promise<OwaspScanSummary>;
    secretsOnly(root: string): Promise<number>;
    suppress(root: string, findingId?: string, secretHash?: string): Promise<void>;
    a06Available(): Promise<boolean>;
    configGet(root: string): Promise<OwaspConfig>;
    configSave(root: string, config: OwaspConfig): Promise<void>;
}
