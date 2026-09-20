// PCI-DSS Auditor panel — a SAQ-scoped self-assessment checklist with
// automated evidence collection (PAN/Luhn detection, sensitive auth data,
// reused OWASP TLS/creds/JWT rules). See catalog/plans/19-pci-dss-auditor.md.
//
// This is a self-assessment aid, not a QSA/ASV audit or a certification —
// the disclaimer banner is permanent, not dismissible.

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { findingsRepository } from '../../../infrastructure/modules/findings';
import { pciRepository } from '../../../infrastructure/modules/pci';
import { SAQ_TYPES, type PciAssessment, type PciControl } from '../../../domain/modules/pci';
import { overallProgress } from '../../../application/modules/pci/service';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs, PanelSpinner } from '../ModulePanelShell';
import ChecklistView from './ChecklistView';
import GapsView from './GapsView';
import EvidenceView from './EvidenceView';
import ReportView from './ReportView';

const MODULE_ID = 'pci-dss-auditor';
type ViewId = 'checklist' | 'gaps' | 'evidence' | 'report';

const PciPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [assessment, setAssessment] = useState<PciAssessment | null>(null);
    const [findings, setFindings] = useState<Finding[]>([]);
    const [view, setView] = useState<ViewId>('checklist');
    const [scanning, setScanning] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [focusControlId, setFocusControlId] = useState<string | null>(null);

    const loadAssessment = useCallback(() => {
        if (!activeRoot) return;
        pciRepository.assessmentGet(activeRoot).then(setAssessment).catch((e) => setError(String(e)));
    }, [activeRoot]);

    const loadFindings = useCallback(() => {
        if (!activeRoot) return;
        findingsRepository.query(activeRoot, { modules: [MODULE_ID] }).then(setFindings).catch((e) => setError(String(e)));
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        loadAssessment();
        loadFindings();
    }, [open, activeRoot, loadAssessment, loadFindings]);

    const runScanAndApply = useCallback(async () => {
        if (!activeRoot) return;
        setScanning(true);
        setError(null);
        try {
            await pciRepository.scanEvidence(activeRoot);
            await pciRepository.applyEvidence(activeRoot);
            loadAssessment();
            loadFindings();
        } catch (e) {
            setError(String(e));
        } finally {
            setScanning(false);
        }
    }, [activeRoot, loadAssessment, loadFindings]);

    const saveAssessment = useCallback(
        (next: PciAssessment) => {
            setAssessment(next);
            if (!activeRoot) return;
            pciRepository.assessmentSave(activeRoot, next).catch((e) => setError(String(e)));
        },
        [activeRoot],
    );

    const onControlChange = useCallback(
        (id: string, patch: Partial<Pick<PciControl, 'status' | 'owner' | 'notes'>>) => {
            if (!assessment) return;
            const controls = assessment.controls.map((c) => (c.id === id ? { ...c, ...patch } : c));
            saveAssessment({ ...assessment, controls });
        },
        [assessment, saveAssessment],
    );

    const onSaqChange = useCallback(
        (saqType: string) => {
            if (!assessment) return;
            saveAssessment({ ...assessment, saq_type: saqType });
        },
        [assessment, saveAssessment],
    );

    const onViewEvidence = useCallback((control: PciControl) => {
        setFocusControlId(control.id);
        setView('evidence');
    }, []);

    const onFindingStatusChange = useCallback(
        (finding: Finding, status: FindingStatus) => {
            if (!activeRoot) return;
            findingsRepository.setStatus(activeRoot, [finding.id], status).then(loadFindings).catch((e) => setError(String(e)));
        },
        [activeRoot, loadFindings],
    );

    const progress = assessment ? overallProgress(assessment.controls) : null;
    const criticalGaps = assessment ? assessment.controls.filter((c) => c.status === 'non-compliant' && (c.requirement === 3 || c.requirement === 4)).length : 0;
    const status = assessment && progress ? `SAQ ${assessment.saq_type} · ${progress.percent}% controls addressed · ${criticalGaps} critical gap${criticalGaps === 1 ? '' : 's'}` : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="PCI-DSS Auditor"
            codicon="credit-card"
            status={status}
            actions={
                <>
                    <select className="settings-select" style={{ fontSize: 11 }} value={assessment?.saq_type ?? 'D'} onChange={(e) => onSaqChange(e.target.value)} title="SAQ type">
                        {SAQ_TYPES.map((s) => (
                            <option key={s} value={s}>
                                SAQ {s}
                            </option>
                        ))}
                    </select>
                    <button type="button" className="settings-button success" disabled={scanning} onClick={runScanAndApply}>
                        {scanning ? 'Scanning…' : 'Scan evidence'}
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'checklist', label: 'Checklist' },
                            { id: 'gaps', label: 'Gaps' },
                            { id: 'evidence', label: 'Evidence' },
                            { id: 'report', label: 'Report' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="credit-card" message="Open a folder to use the PCI-DSS Auditor." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ fontSize: 10, opacity: 0.7, padding: '4px 10px', textAlign: 'center', borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}>
                        Self-assessment aid — not a QSA/ASV audit or a certification. Automated evidence can only flag gaps, never certify compliance.
                    </div>
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative' }}>
                        {scanning && <PanelSpinner />}
                        {!assessment && !scanning && <PanelEmptyState codicon="credit-card" message="Loading checklist…" />}
                        {assessment && (
                            <>
                                {view === 'checklist' && <ChecklistView controls={assessment.controls} onControlChange={onControlChange} onViewEvidence={onViewEvidence} />}
                                {view === 'gaps' && <GapsView controls={assessment.controls} onViewEvidence={onViewEvidence} />}
                                {view === 'evidence' && (
                                    <EvidenceView findings={findings} focusControlId={focusControlId} onClearFocus={() => setFocusControlId(null)} onStatusChange={onFindingStatusChange} />
                                )}
                                {view === 'report' && <ReportView root={activeRoot} saqType={assessment.saq_type} />}
                            </>
                        )}
                    </div>
                </div>
            )}
        </ModulePanelShell>
    );
};

export default PciPanel;
