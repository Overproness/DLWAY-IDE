// Lighthouse CI domain types — mirror lighthouse.rs's wire format.

export type LhFormFactor = 'mobile' | 'desktop';

export interface LhRunConfig {
    urls: string[];
    formFactor: LhFormFactor;
    categories: string[];
    numberOfRuns: number;
    throttling: 'simulate' | 'none';
}

export interface LhScores {
    performance: number;
    accessibility: number;
    best_practices: number;
    seo: number;
    pwa?: number | null;
}

export interface LhVitals {
    lcp: number;
    cls: number;
    tbt: number;
    fcp: number;
    si: number;
    tti: number;
}

export interface LhOpportunity {
    id: string;
    title: string;
    description: string;
    savings_ms?: number | null;
    savings_bytes?: number | null;
}

export interface ResourceSummaryItem {
    resource_type: string;
    transfer_size: number;
    request_count: number;
}

export interface LhRun {
    id: string;
    url: string;
    form_factor: string;
    at: string;
    tool_version?: string | null;
    scores: LhScores;
    vitals: LhVitals;
    opportunities: LhOpportunity[];
    diagnostics: Record<string, number>;
    resource_summary: ResourceSummaryItem[];
    report_path: string;
}

export interface LhCapabilities {
    tool?: 'lighthouse' | 'lhci' | 'npx-lighthouse' | null;
    tool_version?: string | null;
    chrome_path?: string | null;
    dev_servers: number[];
    hint?: string | null;
}

export interface CiFile {
    path: string;
    content: string;
}

export interface ILighthouseRepository {
    detect(root: string): Promise<LhCapabilities>;
    parseReport(path: string, formFactor: LhFormFactor): Promise<LhRun>;
    runs(root: string): Promise<LhRun[]>;
    runSave(root: string, run: LhRun): Promise<void>;
    writeCi(root: string, files: CiFile[]): Promise<string[]>;
}
