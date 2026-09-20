// Bundle Analyzer domain types — mirror bundle_analyzer.rs's wire format.

export interface SourceCandidate {
    path: string;
    kind: 'webpack-stats' | 'visualizer' | 'dist-scan';
    label: string;
}

export interface BundleModule {
    path: string;
    pkg?: string | null;
    version?: string | null;
    raw: number;
    gzip?: number | null;
    chunk_id: string;
    first_party: boolean;
    estimated: boolean;
}

export interface BundleChunk {
    id: string;
    name: string;
    raw: number;
    gzip: number;
    modules: BundleModule[];
    initial: boolean;
}

export interface DuplicateInstance {
    version?: string | null;
    path: string;
    raw: number;
}

export interface DuplicateGroup {
    pkg: string;
    instances: DuplicateInstance[];
    wasted: number;
}

export interface SourceInfo {
    kind: string;
    path: string;
    generated_at?: string | null;
}

export interface Totals {
    raw: number;
    gzip: number;
    files: number;
}

export interface BundleAnalysis {
    source: SourceInfo;
    totals: Totals;
    chunks: BundleChunk[];
    duplicates: DuplicateGroup[];
}

export interface BudgetRule {
    pattern: string;
    metric: 'raw' | 'gzip';
    limit_kb: number;
}

export interface BundleSnapshotChunk {
    name: string;
    raw: number;
    gzip: number;
}

export interface BundleSnapshotTopModule {
    path: string;
    gzip: number;
}

export interface BundleSnapshot {
    at: string;
    label?: string | null;
    totals: Totals;
    chunks: BundleSnapshotChunk[];
    top_modules: BundleSnapshotTopModule[];
}

export interface IBundleAnalyzerRepository {
    detect(root: string): Promise<SourceCandidate[]>;
    parseStats(root: string, path: string): Promise<BundleAnalysis>;
    parseVisualizer(root: string, path: string): Promise<BundleAnalysis>;
    scanDist(root: string, dir: string): Promise<BundleAnalysis>;
    budgetsGet(root: string): Promise<BudgetRule[]>;
    budgetsSave(root: string, rules: BudgetRule[]): Promise<void>;
    buildSnapshot(analysis: BundleAnalysis, label?: string): Promise<BundleSnapshot>;
    snapshotAdd(root: string, snapshot: BundleSnapshot): Promise<void>;
    snapshots(root: string): Promise<BundleSnapshot[]>;
}
