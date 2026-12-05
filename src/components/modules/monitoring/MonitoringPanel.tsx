// Model Monitoring panel — native drift detection, data quality, and
// performance decay, fully offline. See catalog/plans/29-model-monitoring.md.

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { monitoringRepository } from '../../../infrastructure/modules/monitoring';
import type { Baseline, DriftReport, Monitor } from '../../../domain/modules/monitoring';
import { latestReport } from '../../../application/modules/monitoring/service';
import { openStudioModule } from '../../../application/studio/studioViews';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import NewMonitorDialog from './NewMonitorDialog';
import ScoreBatchDialog from './ScoreBatchDialog';
import OverviewView from './OverviewView';
import FeatureDriftTable from './FeatureDriftTable';
import PerformanceView from './PerformanceView';
import AlertsView from './AlertsView';

const MODULE_ID = 'model-monitoring';
type ViewId = 'overview' | 'featureDrift' | 'performance' | 'alerts';

const MonitoringPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [monitors, setMonitors] = useState<Monitor[]>([]);
    const [activeMonitorId, setActiveMonitorId] = useState<string | null>(null);
    const [baseline, setBaseline] = useState<Baseline | null>(null);
    const [batches, setBatches] = useState<DriftReport[]>([]);
    const [view, setView] = useState<ViewId>('overview');
    const [error, setError] = useState<string | null>(null);
    const [newMonitorOpen, setNewMonitorOpen] = useState(false);
    const [scoreBatchOpen, setScoreBatchOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    const refreshMonitors = useCallback(() => {
        if (!activeRoot) return;
        monitoringRepository
            .list(activeRoot)
            .then((list) => {
                setMonitors(list);
                setActiveMonitorId((prev) => prev ?? list[0]?.id ?? null);
            })
            .catch((e) => setError(String(e)));
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        refreshMonitors();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const refreshMonitorData = useCallback(() => {
        if (!activeRoot || !activeMonitorId) return;
        monitoringRepository.getBaseline(activeRoot, activeMonitorId).then(setBaseline).catch(() => setBaseline(null));
        monitoringRepository.batches(activeRoot, activeMonitorId).then(setBatches).catch((e) => setError(String(e)));
    }, [activeRoot, activeMonitorId]);

    useEffect(() => {
        refreshMonitorData();
    }, [refreshMonitorData]);

    const monitor = monitors.find((m) => m.id === activeMonitorId) ?? null;

    const createMonitor = useCallback(
        (name: string, dataPath: string, targetColumn: string, thresholds: Monitor['thresholds']) => {
            if (!activeRoot) return;
            setBusy(true);
            setError(null);
            monitoringRepository
                .create(activeRoot, name, dataPath, targetColumn || undefined, thresholds)
                .then((created) => monitoringRepository.buildBaseline(activeRoot, created.id, dataPath, targetColumn || undefined).then(() => created))
                .then((created) => {
                    setNewMonitorOpen(false);
                    setActiveMonitorId(created.id);
                    refreshMonitors();
                })
                .catch((e) => setError(String(e)))
                .finally(() => setBusy(false));
        },
        [activeRoot, refreshMonitors],
    );

    const scoreBatch = useCallback(
        (dataPath: string, labelsPath?: string, predsPath?: string) => {
            if (!activeRoot || !activeMonitorId) return;
            setBusy(true);
            setError(null);
            monitoringRepository
                .scoreBatch(activeRoot, activeMonitorId, dataPath, labelsPath, predsPath)
                .then(() => {
                    setScoreBatchOpen(false);
                    refreshMonitorData();
                })
                .catch((e) => setError(String(e)))
                .finally(() => setBusy(false));
        },
        [activeRoot, activeMonitorId, refreshMonitorData],
    );

    const retrain = useCallback(() => openStudioModule('model'), []);

    const latest = latestReport(batches);
    const status = monitor
        ? `${monitors.length} monitor${monitors.length === 1 ? '' : 's'}${latest ? ` · drift ${latest.datasetDrift.toFixed(2)}${latest.datasetDrift > monitor.thresholds.psiAlert ? ' ⚠' : ''} on ${monitor.name}` : ''}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Model Monitoring"
            codicon="pulse"
            status={status}
            actions={
                <>
                    {monitors.length > 1 && (
                        <select className="settings-select" style={{ fontSize: 11 }} value={activeMonitorId ?? ''} onChange={(e) => setActiveMonitorId(e.target.value)}>
                            {monitors.map((m) => (
                                <option key={m.id} value={m.id}>
                                    {m.name}
                                </option>
                            ))}
                        </select>
                    )}
                    <div style={{ position: 'relative' }}>
                        <button type="button" className="settings-button" onClick={() => setNewMonitorOpen((v) => !v)}>
                            + Monitor
                        </button>
                        {newMonitorOpen && <NewMonitorDialog busy={busy} onCreate={createMonitor} onClose={() => setNewMonitorOpen(false)} />}
                    </div>
                    <div style={{ position: 'relative' }}>
                        <button type="button" className="settings-button success" disabled={!activeMonitorId} onClick={() => setScoreBatchOpen((v) => !v)}>
                            Score batch ▾
                        </button>
                        {scoreBatchOpen && <ScoreBatchDialog busy={busy} onScore={scoreBatch} onClose={() => setScoreBatchOpen(false)} />}
                    </div>
                    <PanelTabs
                        tabs={[
                            { id: 'overview', label: 'Overview' },
                            { id: 'featureDrift', label: 'Feature Drift' },
                            { id: 'performance', label: 'Performance' },
                            { id: 'alerts', label: 'Alerts' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="pulse" message="Open a folder to use Model Monitoring." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && monitors.length === 0 && <PanelEmptyState codicon="pulse" message="No monitors yet — click + Monitor to register a baseline." />}
            {activeRoot && monitor && (
                <div style={{ height: '100%', overflow: 'hidden' }}>
                    {view === 'overview' && <OverviewView monitor={monitor} latest={latest} batches={batches} />}
                    {view === 'featureDrift' && <FeatureDriftTable features={latest?.features ?? []} baseline={baseline} />}
                    {view === 'performance' && <PerformanceView batches={batches} />}
                    {view === 'alerts' && <AlertsView batches={batches} onRetrain={retrain} />}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default MonitoringPanel;
