// Accessibility Checker panel — native static WCAG scan (tree-sitter JSX/
// TSX + tl HTML + a hand-rolled CSS contrast scanner) plus an optional
// axe-core runtime audit, both feeding the shared findings store. See
// catalog/plans/16-accessibility-checker.md.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { findingsRepository } from '../../../infrastructure/modules/findings';
import { a11yRepository } from '../../../infrastructure/modules/a11y';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import { buildAxeJobSpec, joinJobStdout, findingsToMarkersByFile } from '../../../application/modules/a11y/service';
import { DEFAULT_A11Y_CONFIG, type A11yConfig, type A11yScanSummary, type ContrastPair, type WcagLevel } from '../../../domain/modules/a11y';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs, PanelSpinner } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import FindingsFilterBar, { DEFAULT_FINDINGS_FILTER, type FindingsFilterState } from '../findings/FindingsFilterBar';
import FindingsTable from '../findings/FindingsTable';
import RuleGroupView from './RuleGroupView';
import FileGroupView from './FileGroupView';
import ContrastView from './ContrastView';
import FixGuidanceDrawer from './FixGuidanceDrawer';
import RuntimeAuditDialog from './RuntimeAuditDialog';

const MODULE_ID = 'accessibility-checker';
type ViewId = 'findings' | 'byRule' | 'byFile' | 'contrast';

const A11yPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [config, setConfig] = useState<A11yConfig>(DEFAULT_A11Y_CONFIG);
    const [summary, setSummary] = useState<A11yScanSummary | null>(null);
    const [findings, setFindings] = useState<Finding[]>([]);
    const [contrastPairs, setContrastPairs] = useState<ContrastPair[]>([]);
    const [filter, setFilter] = useState<FindingsFilterState>(DEFAULT_FINDINGS_FILTER);
    const [view, setView] = useState<ViewId>('findings');
    const [scanning, setScanning] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null);
    const [showRuntimeDialog, setShowRuntimeDialog] = useState(false);

    const job = useModuleJob(MODULE_ID);
    const runtimeUrlRef = useRef<string | null>(null);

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
        a11yRepository.configGet(activeRoot).then(setConfig).catch(() => {});
        a11yRepository.contrastPairs(activeRoot).then(setContrastPairs).catch(() => {});
    }, [open, activeRoot]);

    useEffect(() => {
        if (!open) return;
        loadFindings();
    }, [open, loadFindings]);

    // While the panel is open, mirror findings into Monaco markers (owner
    // "a11y") in whichever open files they belong to; clear them on close.
    useEffect(() => {
        if (!open) return;
        const byFile = findingsToMarkersByFile(findings);
        window.dispatchEvent(new CustomEvent('a11y:set-markers', { detail: { markersByFile: byFile } }));
        return () => {
            window.dispatchEvent(new CustomEvent('a11y:set-markers', { detail: { markersByFile: {} } }));
        };
    }, [open, findings]);

    const runScan = useCallback(async () => {
        if (!activeRoot) return;
        setScanning(true);
        setError(null);
        try {
            const result = await a11yRepository.scan(activeRoot);
            setSummary(result);
            loadFindings();
            a11yRepository.contrastPairs(activeRoot).then(setContrastPairs).catch(() => {});
        } catch (e) {
            setError(String(e));
        } finally {
            setScanning(false);
        }
    }, [activeRoot, loadFindings]);

    const changeLevel = useCallback(
        (level: WcagLevel) => {
            if (!activeRoot) return;
            const next = { ...config, level };
            setConfig(next);
            a11yRepository.configSave(activeRoot, next).catch((e) => setError(String(e)));
        },
        [activeRoot, config],
    );

    const onStatusChange = useCallback(
        (finding: Finding, status: FindingStatus) => {
            if (!activeRoot) return;
            findingsRepository
                .setStatus(activeRoot, [finding.id], status)
                .then(loadFindings)
                .catch((e) => setError(String(e)));
        },
        [activeRoot, loadFindings],
    );

    const startRuntimeAudit = useCallback(
        (url: string) => {
            setShowRuntimeDialog(false);
            runtimeUrlRef.current = url;
            void job.start(buildAxeJobSpec({ url }));
        },
        [job],
    );

    useEffect(() => {
        if (job.state !== 'succeeded') return;
        const url = runtimeUrlRef.current;
        if (!url || !activeRoot) return;
        runtimeUrlRef.current = null;
        const json = joinJobStdout(job.lines);
        a11yRepository
            .parseAxe(activeRoot, url, json)
            .then(loadFindings)
            .catch((e) => setError(String(e)));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job.state]);

    const serious = (summary?.by_severity.critical ?? 0) + (summary?.by_severity.high ?? 0);
    const status = summary
        ? `${summary.total} issue${summary.total === 1 ? '' : 's'} · ${serious} serious · WCAG ${config.wcag_version} ${config.level}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Accessibility"
            codicon="accessibility"
            status={status}
            actions={
                <>
                    <select
                        className="settings-select"
                        style={{ fontSize: 11 }}
                        value={config.level}
                        onChange={(e) => changeLevel(e.target.value as WcagLevel)}
                        title="WCAG conformance level"
                    >
                        <option value="A">A</option>
                        <option value="AA">AA</option>
                        <option value="AAA">AAA</option>
                    </select>
                    <button type="button" className="settings-button" onClick={() => setShowRuntimeDialog(true)} disabled={job.busy}>
                        Runtime audit…
                    </button>
                    <button type="button" className="settings-button success" disabled={scanning} onClick={runScan}>
                        {scanning ? 'Scanning…' : 'Scan'}
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'findings', label: 'Findings' },
                            { id: 'byRule', label: 'By Rule' },
                            { id: 'byFile', label: 'By File' },
                            { id: 'contrast', label: 'Contrast' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="accessibility" message="Open a folder to use the Accessibility Checker." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative' }}>
                        {scanning && <PanelSpinner />}
                        {!scanning && !summary && findings.length === 0 && (
                            <PanelEmptyState codicon="accessibility" message="No scan yet — click Scan to check this workspace against WCAG." action={{ label: 'Scan now', onClick: runScan }} />
                        )}
                        {(summary || findings.length > 0) && (
                            <>
                                {view === 'findings' && (
                                    <>
                                        <FindingsFilterBar value={filter} onChange={setFilter} />
                                        <FindingsTable findings={findings} onStatusChange={onStatusChange} onInfoClick={setSelectedFinding} height={500} />
                                    </>
                                )}
                                {view === 'byRule' && <RuleGroupView findings={findings} onStatusChange={onStatusChange} onInfoClick={setSelectedFinding} />}
                                {view === 'byFile' && <FileGroupView findings={findings} onStatusChange={onStatusChange} onInfoClick={setSelectedFinding} />}
                                {view === 'contrast' && <ContrastView pairs={contrastPairs} />}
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
            {selectedFinding && <FixGuidanceDrawer finding={selectedFinding} onClose={() => setSelectedFinding(null)} />}
            {showRuntimeDialog && <RuntimeAuditDialog onRun={startRuntimeAudit} onClose={() => setShowRuntimeDialog(false)} />}
        </ModulePanelShell>
    );
};

export default A11yPanel;
