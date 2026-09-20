// OWASP Top 10 Checker panel — native SAST-lite + secrets engine mapping
// findings to the OWASP Top 10 (2021) categories. Defensive-only: every
// rule detects a weakness in the user's own code so it can be fixed.
// See catalog/plans/17-owasp-top10.md.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { findingsRepository } from '../../../infrastructure/modules/findings';
import { owaspRepository } from '../../../infrastructure/modules/owasp';
import { installModule } from '../../../application/modules/moduleLauncher';
import { DEFAULT_OWASP_CONFIG, type OwaspConfig, type OwaspConfidence, type OwaspScanSummary } from '../../../domain/modules/owasp';
import { filterByConfidence, isSecretFinding, findingExtra, findingsToMarkersByFile } from '../../../application/modules/owasp/service';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs, PanelSpinner } from '../ModulePanelShell';
import FindingsFilterBar, { DEFAULT_FINDINGS_FILTER, type FindingsFilterState } from '../findings/FindingsFilterBar';
import FindingsTable from '../findings/FindingsTable';
import CoverageBoard from './CoverageBoard';
import CategoryView from './CategoryView';
import SecretsView from './SecretsView';
import FixDrawer from './FixDrawer';

const MODULE_ID = 'owasp-top10';
type ViewId = 'findings' | 'byCategory' | 'secrets';

const OwaspPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [config, setConfig] = useState<OwaspConfig>(DEFAULT_OWASP_CONFIG);
    const [summary, setSummary] = useState<OwaspScanSummary | null>(null);
    const [findings, setFindings] = useState<Finding[]>([]);
    const [filter, setFilter] = useState<FindingsFilterState>(DEFAULT_FINDINGS_FILTER);
    const [confidenceMin, setConfidenceMin] = useState<OwaspConfidence>('medium');
    const [activeCategory, setActiveCategory] = useState<string | null>(null);
    const [view, setView] = useState<ViewId>('findings');
    const [scanning, setScanning] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [statusMsg, setStatusMsg] = useState<string | null>(null);
    const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null);
    const [a06Available, setA06Available] = useState(false);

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

    useEffect(() => {
        if (!open || !activeRoot) return;
        owaspRepository.configGet(activeRoot).then((c) => {
            setConfig(c);
            setConfidenceMin(c.min_confidence);
        }).catch(() => {});
        owaspRepository.a06Available().then(setA06Available).catch(() => {});
    }, [open, activeRoot]);

    useEffect(() => {
        if (!open) return;
        loadFindings();
    }, [open, loadFindings]);

    const displayedFindings = useMemo(() => {
        let list = filterByConfidence(findings, confidenceMin);
        if (activeCategory) {
            list = list.filter((f) => findingExtra(f).owasp_category === activeCategory);
        }
        return list;
    }, [findings, confidenceMin, activeCategory]);

    const secretsOnly = useMemo(() => displayedFindings.filter(isSecretFinding), [displayedFindings]);

    // While the panel is open, mirror findings into Monaco markers (owner
    // "owasp") in whichever open files they belong to; clear them on close.
    useEffect(() => {
        if (!open) return;
        const byFile = findingsToMarkersByFile(displayedFindings);
        window.dispatchEvent(new CustomEvent('owasp:set-markers', { detail: { markersByFile: byFile } }));
        return () => {
            window.dispatchEvent(new CustomEvent('owasp:set-markers', { detail: { markersByFile: {} } }));
        };
    }, [open, displayedFindings]);

    const runScan = useCallback(async () => {
        if (!activeRoot) return;
        setScanning(true);
        setError(null);
        try {
            const result = await owaspRepository.scan(activeRoot);
            setSummary(result);
            loadFindings();
        } catch (e) {
            setError(String(e));
        } finally {
            setScanning(false);
        }
    }, [activeRoot, loadFindings]);

    const runSecretsOnly = useCallback(async () => {
        if (!activeRoot) return;
        setScanning(true);
        setError(null);
        try {
            await owaspRepository.secretsOnly(activeRoot);
            loadFindings();
        } catch (e) {
            setError(String(e));
        } finally {
            setScanning(false);
        }
    }, [activeRoot, loadFindings]);

    const changeConfidence = useCallback(
        (c: OwaspConfidence) => {
            setConfidenceMin(c);
            if (!activeRoot) return;
            const next = { ...config, min_confidence: c };
            setConfig(next);
            owaspRepository.configSave(activeRoot, next).catch((e) => setError(String(e)));
        },
        [activeRoot, config],
    );

    const onStatusChange = useCallback(
        (finding: Finding, status: FindingStatus) => {
            if (!activeRoot) return;
            findingsRepository.setStatus(activeRoot, [finding.id], status).then(loadFindings).catch((e) => setError(String(e)));
        },
        [activeRoot, loadFindings],
    );

    const onSuppressSecret = useCallback(
        (finding: Finding) => {
            if (!activeRoot) return;
            const hash = findingExtra(finding).secret_hash;
            owaspRepository
                .suppress(activeRoot, undefined, hash)
                .then(loadFindings)
                .catch((e) => setError(String(e)));
        },
        [activeRoot, loadFindings],
    );

    const onInstallDependencyCheck = useCallback(() => {
        installModule('dependency-check-sca')
            .then(() => setStatusMsg('Installing OWASP Dependency-Check…'))
            .catch((e) => setError(String(e)));
    }, []);

    const serious = (summary?.by_severity.critical ?? 0) + (summary?.by_severity.high ?? 0);
    const status = summary
        ? `${summary.total} finding${summary.total === 1 ? '' : 's'} · ${serious} serious · ${summary.secrets} secret${summary.secrets === 1 ? '' : 's'}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="OWASP Top 10"
            codicon="shield"
            status={status}
            actions={
                <>
                    <select className="settings-select" style={{ fontSize: 11 }} value={confidenceMin} onChange={(e) => changeConfidence(e.target.value as OwaspConfidence)} title="Minimum confidence">
                        <option value="high">high only</option>
                        <option value="medium">medium+</option>
                        <option value="low">low+ (noisy)</option>
                    </select>
                    <button type="button" className="settings-button" disabled={scanning} onClick={runSecretsOnly}>
                        Secrets only
                    </button>
                    <button type="button" className="settings-button success" disabled={scanning} onClick={runScan}>
                        {scanning ? 'Scanning…' : 'Scan'}
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'findings', label: 'Findings' },
                            { id: 'byCategory', label: 'By Category' },
                            { id: 'secrets', label: `Secrets (${secretsOnly.length})` },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="shield" message="Open a folder to use the OWASP Top 10 Checker." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && statusMsg && !error && <PanelErrorBanner message={statusMsg} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <CoverageBoard findings={findings} activeCategory={activeCategory} onSelectCategory={setActiveCategory} a06Available={a06Available} onInstallDependencyCheck={onInstallDependencyCheck} />
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative' }}>
                        {scanning && <PanelSpinner />}
                        {!scanning && !summary && findings.length === 0 && (
                            <PanelEmptyState codicon="shield" message="No scan yet — click Scan to check this workspace against the OWASP Top 10." action={{ label: 'Scan now', onClick: runScan }} />
                        )}
                        {(summary || findings.length > 0) && (
                            <>
                                {view === 'findings' && (
                                    <>
                                        <FindingsFilterBar value={filter} onChange={setFilter} />
                                        <FindingsTable findings={displayedFindings} onStatusChange={onStatusChange} onInfoClick={setSelectedFinding} height={460} />
                                    </>
                                )}
                                {view === 'byCategory' && <CategoryView findings={displayedFindings} onStatusChange={onStatusChange} onInfoClick={setSelectedFinding} />}
                                {view === 'secrets' && <SecretsView secrets={secretsOnly} onSuppress={onSuppressSecret} onOpen={setSelectedFinding} />}
                            </>
                        )}
                    </div>
                </div>
            )}
            {selectedFinding && <FixDrawer finding={selectedFinding} onClose={() => setSelectedFinding(null)} onSuppress={onSuppressSecret} />}
        </ModulePanelShell>
    );
};

export default OwaspPanel;
