// GDPR Checker domain types — mirror gdpr.rs's wire format. Findings
// themselves (including tracker findings, rule_id "GDPR-tracker") reuse
// the shared findings.ts types.

export interface GdprSummary {
    pii_sites: number;
    special_category: number;
    trackers: number;
    transfers: number;
    by_article: Record<string, number>;
    files_scanned: number;
    truncated: boolean;
}

export interface PiiLocation {
    file: string;
    line: number;
    context: string;
}

export interface PiiCategoryLocations {
    category: string;
    special: boolean;
    locations: PiiLocation[];
}

export interface RopaRow {
    data_category: string;
    special: boolean;
    purpose: string;
    storage: string;
    recipients: string[];
    retention: string;
    lawful_basis?: string | null;
}

export interface GdprConfig {
    custom_pii_terms: string[];
    ignore_globs: string[];
    ropa_overrides: RopaRow[];
}

export const DEFAULT_GDPR_CONFIG: GdprConfig = {
    custom_pii_terms: [],
    ignore_globs: [],
    ropa_overrides: [],
};

export interface IGdprRepository {
    scan(root: string): Promise<GdprSummary>;
    piiMap(root: string): Promise<PiiCategoryLocations[]>;
    where(root: string, category: string): Promise<PiiLocation[]>;
    ropaGet(root: string): Promise<RopaRow[]>;
    ropaSave(root: string, rows: RopaRow[]): Promise<void>;
    configGet(root: string): Promise<GdprConfig>;
    configSave(root: string, config: GdprConfig): Promise<void>;
}
