// Evidence tab: all collected automated evidence (PAN scan, sensitive
// auth data, TLS, hardcoded creds — everything `pci_scan_evidence` wrote
// to the shared findings store), optionally focused on one control's
// evidence (see plan §3 "EVIDENCE: all collected evidence ... ; export
// appendix").

import React from 'react';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import FindingsTable from '../findings/FindingsTable';

export interface EvidenceViewProps {
    findings: Finding[];
    focusControlId: string | null;
    onClearFocus: () => void;
    onStatusChange: (finding: Finding, status: FindingStatus) => void;
}

const EvidenceView: React.FC<EvidenceViewProps> = ({ findings, focusControlId, onClearFocus, onStatusChange }) => {
    const shown = focusControlId ? findings.filter((f) => f.rule_id === `PCI-${focusControlId}`) : findings;

    return (
        <div style={{ padding: 8 }}>
            {focusControlId && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, fontSize: 11 }}>
                    <span>
                        Showing evidence for control <strong>{focusControlId}</strong>
                    </span>
                    <button type="button" className="settings-button" onClick={onClearFocus}>
                        Show all evidence
                    </button>
                </div>
            )}
            {shown.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>
                    {focusControlId
                        ? 'No local evidence for this control — it may be linked from another module (e.g. the OWASP Top 10 Checker for control 6.2).'
                        : 'No evidence yet — click "Scan evidence" to run the automated checks.'}
                </div>
            ) : (
                <FindingsTable findings={shown} onStatusChange={onStatusChange} height={460} />
            )}
        </div>
    );
};

export default EvidenceView;
