// Bundle Analyzer panel — webpack/Vite/Rollup bundle size analysis: source
// picker (webpack stats, visualizer JSON, or a zero-config dist/ scan),
// treemap + tables, duplicate-package detection, size budgets, and
// snapshots over time. See catalog/plans/09-bundle-analyzer.md.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { bundleAnalyzerRepository } from '../../../infrastructure/modules/bundleAnalyzer';
import type { BudgetRule, BundleAnalysis, BundleSnapshot, SourceCandidate } from '../../../domain/modules/bundleAnalyzer';
import { evaluateBudgets, formatBytes } from '../../../application/modules/bundleAnalyzer/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner, PanelTabs } from '../ModulePanelShell';
import TreemapView from './TreemapView';
import ModulesTable from './ModulesTable';
import DuplicatesView from './DuplicatesView';
import BudgetsView from './BudgetsView';
import SnapshotsView from './SnapshotsView';
import GenerateStatsBar from './GenerateStatsBar';

type ViewId = 'treemap' | 'modules' | 'duplicates' | 'budgets' | 'snapshots';

const BundleAnalyzerPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'bundle-analyzer';

    const [candidates, setCandidates] = useState<SourceCandidate[]>([]);
    const [selected, setSelected] = useState<SourceCandidate | null>(null);
    const [analysis, setAnalysis] = useState<BundleAnalysis | null>(null);
    const [rules, setRules] = useState<BudgetRule[]>([]);
    const [snapshots, setSnapshots] = useState<BundleSnapshot[]>([]);
    const [view, setView] = useState<ViewId>('treemap');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [savingBudgets, setSavingBudgets] = useState(false);
    const [savingSnapshot, setSavingSnapshot] = useState(false);
    const [showGenerate, setShowGenerate] = useState(false);

    const loadCandidate = useCallback(
        async (root: string, candidate: SourceCandidate) => {
            setLoading(true);
            setError(null);
            try {
                const result =
                    candidate.kind === 'webpack-stats'
                        ? await bundleAnalyzerRepository.parseStats(root, candidate.path)
                        : candidate.kind === 'visualizer'
                          ? await bundleAnalyzerRepository.parseVisualizer(root, candidate.path)
                          : await bundleAnalyzerRepository.scanDist(root, candidate.path);
                setAnalysis(result);
                setSelected(candidate);
            } catch (e) {
                setError(String(e));
            } finally {
                setLoading(false);
            }
        },
        [],
    );

    const refresh = useCallback(async () => {
        if (!activeRoot) return;
        setLoading(true);
        setError(null);
        try {
            const [found, budgetRules, snaps] = await Promise.all([
                bundleAnalyzerRepository.detect(activeRoot),
                bundleAnalyzerRepository.budgetsGet(activeRoot),
                bundleAnalyzerRepository.snapshots(activeRoot),
            ]);
            setCandidates(found);
            setRules(budgetRules);
            setSnapshots(snaps);
            if (found.length > 0) {
                await loadCandidate(activeRoot, found[0]);
            } else {
                setAnalysis(null);
                setSelected(null);
                setLoading(false);
            }
        } catch (e) {
            setError(String(e));
            setLoading(false);
        }
    }, [activeRoot, loadCandidate]);

    useEffect(() => {
        if (open && activeRoot) void refresh();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const onSelectCandidate = useCallback(
        (path: string) => {
            if (!activeRoot) return;
            const candidate = candidates.find((c) => c.path === path);
            if (candidate) void loadCandidate(activeRoot, candidate);
        },
        [activeRoot, candidates, loadCandidate],
    );

    const onSaveBudgets = useCallback(
        async (next: BudgetRule[]) => {
            if (!activeRoot) return;
            setSavingBudgets(true);
            try {
                await bundleAnalyzerRepository.budgetsSave(activeRoot, next);
                setRules(next);
            } catch (e) {
                setError(String(e));
            } finally {
                setSavingBudgets(false);
            }
        },
        [activeRoot],
    );

    const onAddSnapshot = useCallback(async () => {
        if (!activeRoot || !analysis) return;
        setSavingSnapshot(true);
        try {
            const snap = await bundleAnalyzerRepository.buildSnapshot(analysis);
            await bundleAnalyzerRepository.snapshotAdd(activeRoot, snap);
            const snaps = await bundleAnalyzerRepository.snapshots(activeRoot);
            setSnapshots(snaps);
        } catch (e) {
            setError(String(e));
        } finally {
            setSavingSnapshot(false);
        }
    }, [activeRoot, analysis]);

    const onStatsReady = useCallback(() => {
        setShowGenerate(false);
        void refresh();
    }, [refresh]);

    const budgetResults = useMemo(() => (analysis ? evaluateBudgets(analysis, rules) : []), [analysis, rules]);
    const failingCount = budgetResults.filter((r) => !r.passed).length;

    const status = analysis
        ? `${selected?.label ?? analysis.source.kind} · ${formatBytes(analysis.totals.raw)} raw · ${formatBytes(analysis.totals.gzip)} gzip${failingCount > 0 ? ` · ⚠ ${failingCount} budget${failingCount === 1 ? '' : 's'} failing` : ''}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId="bundle-analyzer"
            title="Bundle Analyzer"
            codicon="package"
            status={status}
            actions={
                <>
                    {candidates.length > 0 && (
                        <select className="settings-select" value={selected?.path ?? ''} onChange={(e) => onSelectCandidate(e.target.value)}>
                            {candidates.map((c) => (
                                <option key={c.path} value={c.path}>
                                    {c.label}
                                </option>
                            ))}
                        </select>
                    )}
                    <button type="button" className="settings-button" onClick={() => setShowGenerate((s) => !s)}>
                        Generate stats
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'treemap', label: 'Treemap' },
                            { id: 'modules', label: 'Modules' },
                            { id: 'duplicates', label: `Duplicates${analysis && analysis.duplicates.length > 0 ? ` (${analysis.duplicates.length})` : ''}` },
                            { id: 'budgets', label: `Budgets${failingCount > 0 ? ` (${failingCount})` : ''}` },
                            { id: 'snapshots', label: `Snapshots${snapshots.length > 0 ? ` (${snapshots.length})` : ''}` },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                    <button type="button" className="settings-button" onClick={refresh}>
                        Refresh
                    </button>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="package" message="Open a folder to use Bundle Analyzer." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}
            {activeRoot && !error && !loading && candidates.length === 0 && (
                <div style={{ padding: 16 }}>
                    <PanelEmptyState codicon="package" message="No webpack stats, visualizer JSON, or build output found." />
                    <div style={{ marginTop: 8 }}>
                        <GenerateStatsBar root={activeRoot} onStatsReady={onStatsReady} />
                    </div>
                </div>
            )}
            {activeRoot && !error && !loading && analysis && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                    {showGenerate && (
                        <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
                            <GenerateStatsBar root={activeRoot} onStatsReady={onStatsReady} />
                        </div>
                    )}
                    <div style={{ flex: 1, minHeight: 0 }}>
                        {view === 'treemap' && <TreemapView analysis={analysis} />}
                        {view === 'modules' && <ModulesTable analysis={analysis} />}
                        {view === 'duplicates' && <DuplicatesView analysis={analysis} />}
                        {view === 'budgets' && <BudgetsView rules={rules} analysis={analysis} onSave={onSaveBudgets} saving={savingBudgets} />}
                        {view === 'snapshots' && <SnapshotsView snapshots={snapshots} onAddSnapshot={onAddSnapshot} saving={savingSnapshot} />}
                    </div>
                </div>
            )}
        </ModulePanelShell>
    );
};

export default BundleAnalyzerPanel;
