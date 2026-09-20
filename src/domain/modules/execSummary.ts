// Executive Summary Builder domain types — mirror exec_summary.rs's wire
// format.

export type RiskLevel = 'critical' | 'high' | 'medium' | 'low';
export type Audience = 'board' | 'ciso' | 'engineering-leadership';

export interface FindingCluster {
    module: string;
    rule_id: string;
    count: number;
    max_severity: string;
    sample_finding_ids: string[];
}

export interface Metrics {
    open_critical: number;
    open_high: number;
    coverage_pct?: number | null;
    delta_critical?: number | null;
}

export interface TrendPoint {
    at: string;
    risk_score: number;
    criticals: number;
}

export interface ScorecardEntry {
    framework: string;
    status: string;
    installed: boolean;
}

export interface ExecSummaryModel {
    generated_at: string;
    period: string;
    audience: string;
    risk_level: RiskLevel;
    risk_score: number;
    score_delta?: number | null;
    verdict: string;
    metrics: Metrics;
    clusters: FindingCluster[];
    trend: TrendPoint[];
    scorecard: ScorecardEntry[];
    unscanned: boolean;
}

export interface ExecSummaryConfig {
    audience: string;
    period: string;
    sections: string[];
}

export const DEFAULT_EXEC_SUMMARY_CONFIG: ExecSummaryConfig = {
    audience: 'board',
    period: 'vs-last-snapshot',
    sections: ['top-risks', 'trend', 'scorecard', 'actions'],
};

export interface IExecSummaryRepository {
    build(root: string, config: ExecSummaryConfig): Promise<ExecSummaryModel>;
    snapshot(root: string, riskScore: number, criticals: number): Promise<void>;
    configGet(root: string): Promise<ExecSummaryConfig>;
    configSave(root: string, config: ExecSummaryConfig): Promise<void>;
    write(root: string, path: string, content: string): Promise<string>;
}
