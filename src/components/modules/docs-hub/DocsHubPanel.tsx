// Docs Hub panel — documentation health dashboard composing plans 03–07.
// Reads the aggregated report from the backend; "Open X" hands off to the
// owning module panel (or shows an Install CTA when it's not installed).

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { docsHubRepository } from '../../../infrastructure/modules/docsHub';
import type { DocsHubReport } from '../../../domain/modules/docsHub';
import { AREA_LABELS, AREA_MODULE_ID, scoreColor } from '../../../application/modules/docsHub/service';
import { installModule, launchInstalledModule } from '../../../application/modules/moduleLauncher';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from '../ModulePanelShell';
import { Donut } from '../charts';

const DocsHubPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const catalog = useStore((s) => s.moduleCatalog);
    const open = activeModulePanel === 'doc-generator';

    const [report, setReport] = useState<DocsHubReport | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [busyModule, setBusyModule] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        if (!activeRoot) return;
        setLoading(true);
        setError(null);
        try {
            setReport(await docsHubRepository.report(activeRoot));
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }, [activeRoot]);

    useEffect(() => {
        if (open && activeRoot) void refresh();
    }, [open, activeRoot, refresh]);

    const isInstalled = useCallback(
        (moduleId?: string) => {
            if (!moduleId) return true;
            return catalog?.modules.find((m) => m.id === moduleId)?.installed ?? false;
        },
        [catalog],
    );

    const openArea = useCallback(async (moduleId: string) => {
        try {
            await launchInstalledModule(moduleId);
        } catch (e) {
            setError(String(e));
        }
    }, []);

    const install = useCallback(
        async (moduleId: string) => {
            setBusyModule(moduleId);
            try {
                await installModule(moduleId);
                await refresh();
            } catch (e) {
                setError(String(e));
            } finally {
                setBusyModule(null);
            }
        },
        [refresh],
    );

    return (
        <ModulePanelShell
            moduleId="doc-generator"
            title="Docs Hub"
            codicon="library"
            status={report ? `score ${Math.round(report.score)}/100${report.partial ? ' (partial)' : ''}` : undefined}
            actions={
                <button type="button" className="settings-button" onClick={refresh}>
                    Refresh
                </button>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="library" message="Open a folder to use Docs Hub." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}
            {activeRoot && !error && !loading && report && (
                <div style={{ padding: 16, overflowY: 'auto', height: '100%' }}>
                    <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start', marginBottom: 20 }}>
                        <Donut
                            slices={[
                                { label: 'Score', value: report.score, color: scoreColor(report.score) },
                                { label: 'Gap', value: 100 - report.score, color: 'var(--color-border)' },
                            ]}
                            centerValue={`${Math.round(report.score)}`}
                            centerLabel="/ 100"
                            size={110}
                        />
                        <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>
                                Deductions{report.partial ? ' (partial — some areas not applicable)' : ''}
                            </div>
                            {report.deductions.length === 0 && <div style={{ fontSize: 11, opacity: 0.6 }}>No deductions — nicely done.</div>}
                            {report.deductions.map((d, i) => {
                                const moduleId = AREA_MODULE_ID[d.area];
                                return (
                                    <div
                                        key={i}
                                        style={{ fontSize: 11, padding: '3px 0', cursor: moduleId ? 'pointer' : 'default', color: moduleId ? 'var(--color-accent-blue)' : undefined }}
                                        onClick={() => moduleId && isInstalled(moduleId) && openArea(moduleId)}
                                    >
                                        −{d.points.toFixed(0)} {d.reason} {moduleId ? `→ ${AREA_LABELS[d.area]}` : ''}
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                        {Object.entries(report.areas).map(([area, status]) => {
                            const moduleId = AREA_MODULE_ID[area];
                            const installed = isInstalled(moduleId);
                            return (
                                <div key={area} className="settings-card" style={{ padding: 10 }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <span style={{ fontSize: 12, fontWeight: 600 }}>{AREA_LABELS[area] ?? area}</span>
                                        <span style={{ fontSize: 12 }}>{!status.applicable ? '–' : status.ok ? '✓' : '⚠'}</span>
                                    </div>
                                    <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>{status.headline}</div>
                                    {status.details.slice(0, 3).map((d, i) => (
                                        <div key={i} style={{ fontSize: 10, opacity: 0.5, marginTop: 2 }}>
                                            {d}
                                        </div>
                                    ))}
                                    {moduleId && (
                                        <div style={{ marginTop: 8 }}>
                                            {installed ? (
                                                <button type="button" className="settings-button" onClick={() => openArea(moduleId)}>
                                                    Open {AREA_LABELS[area]}
                                                </button>
                                            ) : (
                                                <button type="button" className="settings-button success" disabled={busyModule === moduleId} onClick={() => install(moduleId)}>
                                                    {busyModule === moduleId ? 'Installing…' : `Install ${AREA_LABELS[area]}`}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </ModulePanelShell>
    );
};

export default DocsHubPanel;
