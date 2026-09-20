// GDPR Checker panel — PII discovery (schema/form/model/log/transfer),
// cookie/tracker + consent-gating detection, and a draftable RoPA. See
// catalog/plans/18-gdpr-checker.md.
//
// This is a heuristic assistant, not legal advice or a compliance
// guarantee — the disclaimer banner below is permanent, not dismissible.

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { findingsRepository } from '../../../infrastructure/modules/findings';
import { gdprRepository } from '../../../infrastructure/modules/gdpr';
import { isTrackerFinding, findingsToMarkersByFile } from '../../../application/modules/gdpr/service';
import type { GdprSummary, PiiCategoryLocations, RopaRow } from '../../../domain/modules/gdpr';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs, PanelSpinner } from '../ModulePanelShell';
import FindingsFilterBar, { DEFAULT_FINDINGS_FILTER, type FindingsFilterState } from '../findings/FindingsFilterBar';
import FindingsTable from '../findings/FindingsTable';
import PiiMapView from './PiiMapView';
import TrackersView from './TrackersView';
import RoPAEditor from './RoPAEditor';
import DsarView from './DsarView';

const MODULE_ID = 'gdpr-checker';
type ViewId = 'findings' | 'piiMap' | 'trackers' | 'ropa' | 'dsar';

const GdprPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [summary, setSummary] = useState<GdprSummary | null>(null);
    const [findings, setFindings] = useState<Finding[]>([]);
    const [piiCategories, setPiiCategories] = useState<PiiCategoryLocations[]>([]);
    const [ropaRows, setRopaRows] = useState<RopaRow[]>([]);
    const [filter, setFilter] = useState<FindingsFilterState>(DEFAULT_FINDINGS_FILTER);
    const [view, setView] = useState<ViewId>('findings');
    const [scanning, setScanning] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const loadFindings = useCallback(() => {
        if (!activeRoot) return;
        findingsRepository
            .query(activeRoot, {
                modules: [MODULE_ID],
                severities: filter.severities.length ? filter.severities : undefined,
                statuses: filter.statuses,
                text: filter.text || undefined,
            })
            .then(setFindings)
            .catch((e) => setError(String(e)));
    }, [activeRoot, filter]);

    const loadDerived = useCallback(() => {
        if (!activeRoot) return;
        gdprRepository.piiMap(activeRoot).then(setPiiCategories).catch(() => {});
        gdprRepository.ropaGet(activeRoot).then(setRopaRows).catch(() => {});
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        loadDerived();
    }, [open, activeRoot, loadDerived]);

    useEffect(() => {
        if (!open) return;
        loadFindings();
    }, [open, loadFindings]);

    useEffect(() => {
        if (!open) return;
        const byFile = findingsToMarkersByFile(findings);
        window.dispatchEvent(new CustomEvent('gdpr:set-markers', { detail: { markersByFile: byFile } }));
        return () => {
            window.dispatchEvent(new CustomEvent('gdpr:set-markers', { detail: { markersByFile: {} } }));
        };
    }, [open, findings]);

    const runScan = useCallback(async () => {
        if (!activeRoot) return;
        setScanning(true);
        setError(null);
        try {
            const result = await gdprRepository.scan(activeRoot);
            setSummary(result);
            loadFindings();
            loadDerived();
        } catch (e) {
            setError(String(e));
        } finally {
            setScanning(false);
        }
    }, [activeRoot, loadFindings, loadDerived]);

    const onStatusChange = useCallback(
        (finding: Finding, status: FindingStatus) => {
            if (!activeRoot) return;
            findingsRepository.setStatus(activeRoot, [finding.id], status).then(loadFindings).catch((e) => setError(String(e)));
        },
        [activeRoot, loadFindings],
    );

    const onRopaChange = useCallback(
        (rows: RopaRow[]) => {
            setRopaRows(rows);
            if (!activeRoot) return;
            gdprRepository.ropaSave(activeRoot, rows).catch((e) => setError(String(e)));
        },
        [activeRoot],
    );

    const trackers = findings.filter(isTrackerFinding);
    const status = summary
        ? `${summary.pii_sites} PII · ${summary.special_category} special · ${summary.trackers} tracker${summary.trackers === 1 ? '' : 's'}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="GDPR Checker"
            codicon="law"
            status={status}
            actions={
                <>
                    <button type="button" className="settings-button success" disabled={scanning} onClick={runScan}>
                        {scanning ? 'Scanning…' : 'Scan'}
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'findings', label: 'Findings' },
                            { id: 'piiMap', label: 'PII Map' },
                            { id: 'trackers', label: `Cookies & Trackers (${trackers.length})` },
                            { id: 'ropa', label: 'RoPA' },
                            { id: 'dsar', label: 'DSAR' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="law" message="Open a folder to use the GDPR Checker." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div
                        style={{
                            fontSize: 10,
                            opacity: 0.7,
                            padding: '4px 10px',
                            textAlign: 'center',
                            borderBottom: '1px solid var(--color-border)',
                            flexShrink: 0,
                        }}
                    >
                        Heuristic assistant — not legal advice or a compliance guarantee. Review every finding before acting on it.
                    </div>
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative' }}>
                        {scanning && <PanelSpinner />}
                        {!scanning && !summary && findings.length === 0 && (
                            <PanelEmptyState codicon="law" message="No scan yet — click Scan to discover personal data in this workspace." action={{ label: 'Scan now', onClick: runScan }} />
                        )}
                        {(summary || findings.length > 0) && (
                            <>
                                {view === 'findings' && (
                                    <>
                                        <FindingsFilterBar value={filter} onChange={setFilter} />
                                        <FindingsTable findings={findings} onStatusChange={onStatusChange} height={460} />
                                    </>
                                )}
                                {view === 'piiMap' && <PiiMapView categories={piiCategories} />}
                                {view === 'trackers' && <TrackersView trackers={trackers} />}
                                {view === 'ropa' && activeRoot && <RoPAEditor root={activeRoot} rows={ropaRows} onChange={onRopaChange} />}
                                {view === 'dsar' && activeRoot && <DsarView root={activeRoot} categories={piiCategories.map((c) => c.category)} />}
                            </>
                        )}
                    </div>
                </div>
            )}
        </ModulePanelShell>
    );
};

export default GdprPanel;
