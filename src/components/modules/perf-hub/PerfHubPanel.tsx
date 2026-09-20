// Performance Hub panel — the composite frontend-performance dashboard
// over Lighthouse, Bundle Analyzer, Image Optimizer, and CDN Configurator,
// plus a prioritized action list. See
// catalog/plans/15-performance-profiler.md. Built strictly last in
// Track C since it depends on all four sibling modules' domain functions.

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { perfHubRepository } from '../../../infrastructure/modules/perfHub';
import type { PerfHubReport } from '../../../domain/modules/perfHub';
import { installModule, launchInstalledModule } from '../../../application/modules/moduleLauncher';
import { scoreColor, formatBytes, moduleLabel } from '../../../application/modules/perfHub/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from '../ModulePanelShell';
import { Donut } from '../charts';
import SourceTile from './SourceTile';
import ActionList from './ActionList';
import RuntimeTile from './RuntimeTile';

const PerfHubPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const catalog = useStore((s) => s.moduleCatalog);
    const open = activeModulePanel === 'performance-profiler';

    const [report, setReport] = useState<PerfHubReport | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [installingModule, setInstallingModule] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        if (!activeRoot) return;
        setLoading(true);
        setError(null);
        try {
            setReport(await perfHubRepository.report(activeRoot));
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }, [activeRoot]);

    useEffect(() => {
        if (open && activeRoot) void refresh();
    }, [open, activeRoot, refresh]);

    const isInstalled = useCallback((moduleId: string) => catalog?.modules.find((m) => m.id === moduleId)?.installed ?? false, [catalog]);

    const openModule = useCallback(async (moduleId: string) => {
        try {
            await launchInstalledModule(moduleId);
        } catch (e) {
            setError(String(e));
        }
    }, []);

    const install = useCallback(
        async (moduleId: string) => {
            setInstallingModule(moduleId);
            try {
                await installModule(moduleId);
                await refresh();
            } catch (e) {
                setError(String(e));
            } finally {
                setInstallingModule(null);
            }
        },
        [refresh],
    );

    const score = report?.score ?? null;
    const status = score != null ? `perf score ${Math.round(score)}/100` : report ? 'perf score n/a (no data yet)' : undefined;

    return (
        <ModulePanelShell
            moduleId="performance-profiler"
            title="Performance Hub"
            codicon="dashboard"
            status={status}
            actions={
                <>
                    <button type="button" className="settings-button" onClick={refresh} disabled={loading}>
                        Refresh all
                    </button>
                    <button
                        type="button"
                        className="settings-button success"
                        onClick={() => (isInstalled('lighthouse-ci') ? openModule('lighthouse-ci') : install('lighthouse-ci'))}
                    >
                        Run Lighthouse
                    </button>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="dashboard" message="Open a folder to use Performance Hub." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}
            {activeRoot && !error && !loading && report && (
                <div style={{ padding: 16, overflowY: 'auto', height: '100%', display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start' }}>
                        {score != null ? (
                            <Donut
                                slices={[
                                    { label: 'Score', value: score, color: scoreColor(score) },
                                    { label: 'Gap', value: 100 - score, color: 'var(--color-border)' },
                                ]}
                                centerValue={`${Math.round(score)}`}
                                centerLabel="/ 100"
                                size={110}
                            />
                        ) : (
                            <div style={{ width: 110, height: 110, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, opacity: 0.5, border: '1px dashed var(--color-border)', borderRadius: '50%' }}>
                                n/a
                            </div>
                        )}
                        <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Deductions</div>
                            {report.deductions.length === 0 && <div style={{ fontSize: 11, opacity: 0.6 }}>No deductions — nicely done.</div>}
                            {report.deductions.map((d, i) => (
                                <div
                                    key={i}
                                    style={{ fontSize: 11, padding: '3px 0', cursor: 'pointer', color: 'var(--color-accent-blue)' }}
                                    onClick={() => (isInstalled(d.module) ? openModule(d.module) : install(d.module))}
                                >
                                    −{d.points.toFixed(0)} {d.reason} → {moduleLabel(d.module)}
                                </div>
                            ))}
                        </div>
                    </div>

                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <SourceTile
                            title="Lighthouse"
                            installed={isInstalled('lighthouse-ci')}
                            installing={installingModule === 'lighthouse-ci'}
                            headline={
                                report.lighthouse.latest_perf != null ? (
                                    <>
                                        perf {Math.round(report.lighthouse.latest_perf)} · LCP {((report.lighthouse.latest_lcp ?? 0) / 1000).toFixed(1)}s
                                    </>
                                ) : (
                                    'no runs yet'
                                )
                            }
                            trend={report.lighthouse.trend_perf}
                            onOpen={() => openModule('lighthouse-ci')}
                            onInstall={() => install('lighthouse-ci')}
                        />
                        <SourceTile
                            title="Bundle"
                            installed={isInstalled('bundle-analyzer')}
                            installing={installingModule === 'bundle-analyzer'}
                            headline={
                                report.bundle.latest_gzip != null ? (
                                    <>
                                        {formatBytes(report.bundle.latest_gzip)} gz
                                        {report.bundle.budgets_failing ? ` · ⚠${report.bundle.budgets_failing} budget${report.bundle.budgets_failing === 1 ? '' : 's'}` : ''}
                                    </>
                                ) : (
                                    'no snapshots yet'
                                )
                            }
                            trend={report.bundle.trend_gzip}
                            onOpen={() => openModule('bundle-analyzer')}
                            onInstall={() => install('bundle-analyzer')}
                        />
                        <SourceTile
                            title="Images"
                            installed={isInstalled('image-optimizer')}
                            installing={installingModule === 'image-optimizer'}
                            headline={
                                report.images.unoptimized_count != null ? (
                                    <>
                                        {report.images.unoptimized_count} unoptimized
                                        {report.images.potential_savings_bytes ? ` · ~${formatBytes(report.images.potential_savings_bytes)} possible` : ''}
                                    </>
                                ) : (
                                    'no scan yet'
                                )
                            }
                            onOpen={() => openModule('image-optimizer')}
                            onInstall={() => install('image-optimizer')}
                        />
                        <SourceTile
                            title="Caching/CDN"
                            installed={isInstalled('cdn-configurator')}
                            installing={installingModule === 'cdn-configurator'}
                            headline={
                                <>
                                    policy: {report.cdn.rule_count} rule{report.cdn.rule_count === 1 ? '' : 's'} {report.cdn.rule_count > 0 ? '✓' : ''}
                                    <br />
                                    static immutable {report.cdn.has_immutable_rule ? '✓' : '✗'}
                                </>
                            }
                            onOpen={() => openModule('cdn-configurator')}
                            onInstall={() => install('cdn-configurator')}
                        />
                        {report.runtime && <RuntimeTile runtime={report.runtime} />}
                    </div>

                    <div>
                        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Action list</div>
                        <ActionList actions={report.actions} onOpenModule={(moduleId) => (isInstalled(moduleId) ? openModule(moduleId) : install(moduleId))} />
                    </div>
                </div>
            )}
        </ModulePanelShell>
    );
};

export default PerfHubPanel;
