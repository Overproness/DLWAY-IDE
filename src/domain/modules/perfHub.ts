// Performance Hub domain types — mirror perf_hub.rs's wire format.

export interface PerfDeduction {
    points: number;
    reason: string;
    module: string;
}

export interface LighthouseSummary {
    latest_perf?: number | null;
    latest_lcp?: number | null;
    latest_cls?: number | null;
    latest_tbt?: number | null;
    trend_perf: number[];
}

export interface BundleSummary {
    latest_gzip?: number | null;
    budgets_failing?: number | null;
    trend_gzip: number[];
}

export interface ImagesSummary {
    unoptimized_count?: number | null;
    potential_savings_bytes?: number | null;
}

export interface CdnSummary {
    rule_count: number;
    has_immutable_rule: boolean;
}

export interface RuntimeSummary {
    cpu_pct: number;
    mem_used_gb: number;
    mem_total_gb: number;
    ide_rss_mb: number;
}

export interface PerfAction {
    priority: number;
    title: string;
    impact: string;
    module: string;
}

export interface PerfHubReport {
    score?: number | null;
    deductions: PerfDeduction[];
    lighthouse: LighthouseSummary;
    bundle: BundleSummary;
    images: ImagesSummary;
    cdn: CdnSummary;
    runtime?: RuntimeSummary | null;
    actions: PerfAction[];
    generated_at: string;
}

export interface IPerfHubRepository {
    report(root: string): Promise<PerfHubReport>;
}
