import { invoke } from '../../tauri_bridge';
import type {
    BudgetRule,
    BundleAnalysis,
    BundleSnapshot,
    IBundleAnalyzerRepository,
    SourceCandidate,
} from '../../domain/modules/bundleAnalyzer';

export const bundleAnalyzerRepository: IBundleAnalyzerRepository = {
    detect(root: string) {
        return invoke<SourceCandidate[]>('bundle_detect', { root });
    },
    parseStats(root: string, path: string) {
        return invoke<BundleAnalysis>('bundle_parse_stats', { root, path });
    },
    parseVisualizer(root: string, path: string) {
        return invoke<BundleAnalysis>('bundle_parse_visualizer', { root, path });
    },
    scanDist(root: string, dir: string) {
        return invoke<BundleAnalysis>('bundle_scan_dist', { root, dir });
    },
    budgetsGet(root: string) {
        return invoke<BudgetRule[]>('bundle_budgets_get', { root });
    },
    budgetsSave(root: string, rules: BudgetRule[]) {
        return invoke<void>('bundle_budgets_save', { root, rules });
    },
    buildSnapshot(analysis: BundleAnalysis, label?: string) {
        return invoke<BundleSnapshot>('bundle_build_snapshot', { analysis, label });
    },
    snapshotAdd(root: string, snapshot: BundleSnapshot) {
        return invoke<void>('bundle_snapshot_add', { root, snapshot });
    },
    snapshots(root: string) {
        return invoke<BundleSnapshot[]>('bundle_snapshots', { root });
    },
};
