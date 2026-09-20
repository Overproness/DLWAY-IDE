// Dependency Scanner (SCA) panel — native OSV.dev lockfile scanning by
// default (npm/yarn/Cargo/pip), with an optional OWASP Dependency-Check
// import path for users who already have the real Java tool. See
// catalog/plans/21-dependency-check-sca.md.

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { findingsRepository } from '../../../infrastructure/modules/findings';
import { scaRepository } from '../../../infrastructure/modules/sca';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import { buildDcJobSpec } from '../../../application/modules/sca/service';
import type { DcStatus, LicenseInventory, ScaDetection, ScaSummary } from '../../../domain/modules/sca';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs, PanelSpinner } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import FindingsFilterBar, { DEFAULT_FINDINGS_FILTER, type FindingsFilterState } from '../findings/FindingsFilterBar';
import FindingsTable from '../findings/FindingsTable';
import ByPackageView from './ByPackageView';
import LicensesView from './LicensesView';
import VulnDrawer from './VulnDrawer';
import OwaspDcSetup from './OwaspDcSetup';

const MODULE_ID = 'dependency-check-sca';
type ViewId = 'vulnerabilities' | 'byPackage' | 'licenses';

const ScaPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [detection, setDetection] = useState<ScaDetection | null>(null);
    const [summary, setSummary] = useState<ScaSummary | null>(null);
    const [findings, setFindings] = useState<Finding[]>([]);
    const [licenseInventory, setLicenseInventory] = useState<LicenseInventory | null>(null);
    const [dcStatus, setDcStatus] = useState<DcStatus | null>(null);
    const [filter, setFilter] = useState<FindingsFilterState>(DEFAULT_FINDINGS_FILTER);
    const [view, setView] = useState<ViewId>('vulnerabilities');
    const [scanning, setScanning] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null);

    const job = useModuleJob(MODULE_ID);

    const loadFindings = useCallback(() => {
        if (!activeRoot) return;
        findingsRepository
            .query(activeRoot, { modules: [MODULE_ID], severities: filter.severities.length ? filter.severities : undefined, statuses: filter.statuses, text: filter.text || undefined })
            .then(setFindings)
            .catch((e) => setError(String(e)));
    }, [activeRoot, filter]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        scaRepository.detect(activeRoot).then(setDetection).catch((e) => setError(String(e)));
        scaRepository.licenses(activeRoot).then(setLicenseInventory).catch(() => {});
        scaRepository.dcStatus().then(setDcStatus).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    useEffect(() => {
        if (!open) return;
        loadFindings();
    }, [open, loadFindings]);

    const runScan = useCallback(async () => {
        if (!activeRoot) return;
        setScanning(true);
        setError(null);
        try {
            const result = await scaRepository.scan(activeRoot);
            setSummary(result);
            loadFindings();
        } catch (e) {
            setError(String(e));
        } finally {
            setScanning(false);
        }
    }, [activeRoot, loadFindings]);

    const runDc = useCallback(() => {
        if (!activeRoot) return;
        const outputDir = `${activeRoot}/.dlway/modules/dependency-check-sca/dc-out`;
        void job.start(buildDcJobSpec({ root: activeRoot, outputDir }));
    }, [activeRoot, job]);

    useEffect(() => {
        if (job.state !== 'succeeded' || !activeRoot) return;
        const outputDir = `${activeRoot}/.dlway/modules/dependency-check-sca/dc-out`;
        scaRepository
            .dcParse(activeRoot, `${outputDir}/dependency-check-report.json`)
            .then(loadFindings)
            .catch((e) => setError(String(e)));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job.state]);

    const onStatusChange = useCallback(
        (finding: Finding, status: FindingStatus) => {
            if (!activeRoot) return;
            findingsRepository.setStatus(activeRoot, [finding.id], status).then(loadFindings).catch((e) => setError(String(e)));
        },
        [activeRoot, loadFindings],
    );

    const critical = (summary?.by_severity.critical ?? 0) + (summary?.by_severity.high ?? 0);
    const status = summary
        ? `${summary.total_deps} deps · ${summary.vulnerable} vulns · ${critical} critical · ${summary.fixable} fixable`
        : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Dependency Scanner"
            codicon="package"
            status={status}
            actions={
                <>
                    <button type="button" className="settings-button success" disabled={scanning} onClick={runScan}>
                        {scanning ? 'Scanning…' : 'Scan'}
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'vulnerabilities', label: 'Vulnerabilities' },
                            { id: 'byPackage', label: 'By Package' },
                            { id: 'licenses', label: 'Licenses' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="package" message="Open a folder to use the Dependency Scanner." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <OwaspDcSetup status={dcStatus} onRunDc={runDc} busy={job.busy} />
                    {detection && detection.lockfiles.length === 0 && (
                        <PanelErrorBanner message="No lockfile found (package-lock.json, yarn.lock, Cargo.lock, requirements.txt, poetry.lock) — install/lock your dependencies first for accurate results." />
                    )}
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative' }}>
                        {scanning && <PanelSpinner />}
                        {!scanning && !summary && findings.length === 0 && (
                            <PanelEmptyState codicon="package" message="No scan yet — click Scan to check your dependencies against OSV.dev." action={{ label: 'Scan now', onClick: runScan }} />
                        )}
                        {(summary || findings.length > 0) && (
                            <>
                                {view === 'vulnerabilities' && (
                                    <>
                                        <FindingsFilterBar value={filter} onChange={setFilter} />
                                        <FindingsTable findings={findings} onStatusChange={onStatusChange} onInfoClick={setSelectedFinding} height={460} />
                                    </>
                                )}
                                {view === 'byPackage' && <ByPackageView findings={findings} onStatusChange={onStatusChange} onSelectFinding={setSelectedFinding} />}
                                {view === 'licenses' && <LicensesView inventory={licenseInventory} />}
                            </>
                        )}
                    </div>
                    {job.busy && (
                        <div style={{ height: 160, borderTop: '1px solid var(--color-border)' }}>
                            <JobConsole state={job.state} lines={job.lines} busy={job.busy} onCancel={job.cancel} />
                        </div>
                    )}
                </div>
            )}
            {selectedFinding && <VulnDrawer finding={selectedFinding} onClose={() => setSelectedFinding(null)} />}
        </ModulePanelShell>
    );
};

export default ScaPanel;
