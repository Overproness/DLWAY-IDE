// Evidence tab: findings from the shared store grouped by the 800-53
// control they were mapped to (install-aware: a control whose only
// possible evidence source hasn't run shows a CTA instead of a blank
// row) — see plan §3 "EVIDENCE: findings grouped by mapped control".

import React from 'react';
import type { Finding } from '../../../domain/modules/findings';
import type { NistAssessment } from '../../../domain/modules/nist';
import { missingEvidenceSources } from '../../../application/modules/nist/service';
import FindingsTable from '../findings/FindingsTable';

export interface EvidenceViewProps {
    assessment: NistAssessment;
    allFindings: Finding[];
}

const EvidenceView: React.FC<EvidenceViewProps> = ({ assessment, allFindings }) => {
    const findingsById = new Map(allFindings.map((f) => [f.id, f]));
    const withEvidence = assessment.nist.filter((c) => c.finding_ids.length > 0);
    const withoutEvidence = assessment.nist.filter((c) => c.finding_ids.length === 0 && c.source_modules.length > 0);

    return (
        <div style={{ padding: 8 }}>
            {withEvidence.length === 0 && <div style={{ padding: 12, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No evidence yet — run a scan in OWASP/GDPR/PCI to populate this view.</div>}
            {withEvidence.map((c) => {
                const findings = c.finding_ids.map((id) => findingsById.get(id)).filter((f): f is Finding => !!f);
                if (findings.length === 0) return null;
                return (
                    <div key={c.id} style={{ marginBottom: 10 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                            {c.id} — {c.title}
                        </div>
                        <FindingsTable findings={findings} height={Math.min(220, findings.length * 46 + 4)} />
                    </div>
                );
            })}

            {withoutEvidence.length > 0 && (
                <div style={{ marginTop: 16, borderTop: '1px solid var(--color-border)', paddingTop: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6, opacity: 0.7 }}>Awaiting evidence</div>
                    {withoutEvidence.map((c) => (
                        <div key={c.id} style={{ fontSize: 11, padding: '4px 0', opacity: 0.6 }}>
                            <strong>{c.id}</strong> — run/install {missingEvidenceSources(c).join(', ')} to populate this control.
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default EvidenceView;
