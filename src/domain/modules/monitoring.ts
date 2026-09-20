// Model Monitoring domain types — see catalog/plans/29-model-monitoring.md.
// camelCase fields to match the Rust structs' `#[serde(rename_all =
// "camelCase")]` (same convention as the other Track E ai-ml modules).
//
// Everything here is computed fully natively in Rust — no external
// monitoring service, no network. Only summary statistics are ever
// persisted for a baseline (histograms/quantiles/category proportions),
// never raw rows.

export interface Thresholds {
    psiWarn: number;
    psiAlert: number;
    decayPct: number;
}

export interface Monitor {
    id: string;
    name: string;
    baselineSource: string;
    targetColumn?: string;
    thresholds: Thresholds;
    createdAt: string;
}

export type Dtype = 'num' | 'cat';

export interface FeatureBaseline {
    name: string;
    dtype: Dtype;
    quantiles: number[];
    histogram: number[];
    binEdges: number[];
    mean?: number;
    variance?: number;
    categories: Record<string, number>;
    missingRate: number;
}

export interface Baseline {
    features: FeatureBaseline[];
    schema: string[];
    perf: Record<string, number>;
    rowCount: number;
}

export interface FeatureDrift {
    name: string;
    psi?: number;
    ks?: number;
    wasserstein?: number;
    /** Categorical-only, alongside PSI (the plan's own §1 lists both). */
    chiSquare?: number;
    newCategories: string[];
    /** Same bin order as the baseline's own `histogram` (numeric only, empty for categorical) — for a baseline▸current overlay. */
    currentHistogram: number[];
    status: 'ok' | 'warn' | 'alert';
}

export interface Alert {
    metric: string;
    value: number;
    threshold: number;
    severity: 'warn' | 'alert';
    feature?: string;
}

export interface DriftReport {
    batchId: string;
    at: string;
    datasetDrift: number;
    features: FeatureDrift[];
    dataQuality: number;
    performance: Record<string, number>;
    alerts: Alert[];
    schemaAdded: string[];
    schemaDropped: string[];
}

export interface IMonitoringRepository {
    create(root: string, name: string, baselineSource: string, targetColumn?: string, thresholds?: Thresholds): Promise<Monitor>;
    list(root: string): Promise<Monitor[]>;
    buildBaseline(root: string, monitorId: string, dataPath: string, targetCol?: string): Promise<Baseline>;
    getBaseline(root: string, monitorId: string): Promise<Baseline>;
    scoreBatch(root: string, monitorId: string, dataPath: string, labelsPath?: string, predsPath?: string): Promise<DriftReport>;
    batches(root: string, monitorId: string): Promise<DriftReport[]>;
}
