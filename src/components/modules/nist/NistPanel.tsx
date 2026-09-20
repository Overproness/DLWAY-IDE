// NIST Compliance Tool panel — maps evidence already collected by the
// other compliance modules (OWASP, GDPR, PCI) plus a few native
// repo-hygiene checks onto NIST CSF 2.0 and SP 800-53 Rev.5. See
// catalog/plans/20-nist-compliance.md.
//
// This is a mapper/aggregator, not a detector — the disclaimer banner
// below is permanent, not dismissible.

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { findingsRepository } from '../../../infrastructure/modules/findings';
import { nistRepository } from '../../../infrastructure/modules/nist';
import { DEFAULT_NIST_PROFILE, type NistAssessment, type NistBaseline, type NistFramework, type NistProfile, type PoamRow } from '../../../domain/modules/nist';
import type { Finding } from '../../../domain/modules/findings';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs, PanelSpinner } from '../ModulePanelShell';
import CoverageView from './CoverageView';
import CrosswalkView from './CrosswalkView';
import PoamView from './PoamView';
import EvidenceView from './EvidenceView';

const MODULE_ID = 'nist-compliance';
const EVIDENCE_SOURCE_MODULES = ['owasp-top10', 'gdpr-checker', 'pci-dss-auditor'];
type ViewId = 'coverage' | 'crosswalk' | 'poam' | 'evidence';

const NistPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [profile, setProfile] = useState<NistProfile>(DEFAULT_NIST_PROFILE);
    const [assessment, setAssessment] = useState<NistAssessment | null>(null);
    const [allFindings, setAllFindings] = useState<Finding[]>([]);
    const [poamRows, setPoamRows] = useState<PoamRow[]>([]);
    const [view, setView] = useState<ViewId>('coverage');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const loadAssessment = useCallback(
        (p: NistProfile) => {
            if (!activeRoot) return;
            setLoading(true);
            nistRepository
                .assess(activeRoot, p.framework, p.baseline)
                .then(setAssessment)
                .catch((e) => setError(String(e)))
                .finally(() => setLoading(false));
        },
        [activeRoot],
    );

    useEffect(() => {
        if (!open || !activeRoot) return;
        nistRepository.profileGet(activeRoot).then((p) => {
            setProfile(p);
            loadAssessment(p);
        }).catch((e) => setError(String(e)));
        nistRepository.poamGet(activeRoot).then(setPoamRows).catch(() => {});
        findingsRepository.query(activeRoot, { modules: EVIDENCE_SOURCE_MODULES }).then(setAllFindings).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const changeProfile = useCallback(
        (patch: Partial<NistProfile>) => {
            const next = { ...profile, ...patch };
            setProfile(next);
            if (activeRoot) nistRepository.profileSave(activeRoot, next).catch((e) => setError(String(e)));
            loadAssessment(next);
        },
        [profile, activeRoot, loadAssessment],
    );

    const onPoamChange = useCallback(
        (rows: PoamRow[]) => {
            setPoamRows(rows);
            if (!activeRoot) return;
            nistRepository.poamSave(activeRoot, rows).catch((e) => setError(String(e)));
        },
        [activeRoot],
    );

    const refresh = useCallback(() => loadAssessment(profile), [loadAssessment, profile]);

    const gaps = assessment ? assessment.nist.filter((c) => c.state === 'gap' && c.baseline.includes(profile.baseline)) : [];
    const status = assessment ? `${profile.framework === 'csf' ? 'CSF 2.0' : 'SP 800-53'} · ${profile.baseline} · ${Math.round(assessment.coverage.overall)}% coverage · ${gaps.length} gaps` : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="NIST Compliance"
            codicon="shield"
            status={status}
            actions={
                <>
                    <select className="settings-select" style={{ fontSize: 11 }} value={profile.framework} onChange={(e) => changeProfile({ framework: e.target.value as NistFramework })}>
                        <option value="csf">CSF 2.0</option>
                        <option value="800-53">SP 800-53</option>
                    </select>
                    <select className="settings-select" style={{ fontSize: 11 }} value={profile.baseline} onChange={(e) => changeProfile({ baseline: e.target.value as NistBaseline })}>
                        <option value="low">Low</option>
                        <option value="moderate">Moderate</option>
                        <option value="high">High</option>
                    </select>
                    <button type="button" className="settings-button" disabled={loading} onClick={refresh}>
                        {loading ? 'Refreshing…' : 'Refresh'}
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'coverage', label: 'Coverage' },
                            { id: 'crosswalk', label: 'Crosswalk' },
                            { id: 'poam', label: 'Gaps / POA&M' },
                            { id: 'evidence', label: 'Evidence' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="shield" message="Open a folder to use the NIST Compliance Tool." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ fontSize: 10, opacity: 0.7, padding: '4px 10px', textAlign: 'center', borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}>
                        Mapping aid, not an authorization decision — run OWASP/GDPR/PCI scans to populate real evidence.
                    </div>
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative' }}>
                        {loading && <PanelSpinner />}
                        {!assessment && !loading && <PanelEmptyState codicon="shield" message="Loading…" />}
                        {assessment && (
                            <>
                                {view === 'coverage' && <CoverageView assessment={assessment} onViewEvidence={() => setView('evidence')} />}
                                {view === 'crosswalk' && (
                                    <CrosswalkView knownCsfIds={assessment.csf.map((s) => s.id)} knownControlIds={assessment.nist.map((c) => c.id)} />
                                )}
                                {view === 'poam' && activeRoot && <PoamView root={activeRoot} gaps={gaps} rows={poamRows} onChange={onPoamChange} />}
                                {view === 'evidence' && <EvidenceView assessment={assessment} allFindings={allFindings} />}
                            </>
                        )}
                    </div>
                </div>
            )}
        </ModulePanelShell>
    );
};

export default NistPanel;
