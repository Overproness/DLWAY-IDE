// Report tab: per-requirement status matrix + gap appendix, exported as
// markdown (see plan §3 "REPORT: per-req status matrix + gap appendix
// [export ▾] [send to Reports]"). "Send to Compliance Reports" is a
// forward hand-off to plan 22 and isn't wired yet — export covers the
// standalone path in the meantime.

import React, { useEffect, useState } from 'react';
import { pciRepository } from '../../../infrastructure/modules/pci';
import { fileRepository } from '../../../infrastructure/editor/TauriFileRepository';
import { buildReportMarkdown } from '../../../application/modules/pci/service';
import type { ReportModel } from '../../../domain/modules/pci';

export interface ReportViewProps {
    root: string;
    saqType: string;
}

const ReportView: React.FC<ReportViewProps> = ({ root, saqType }) => {
    const [report, setReport] = useState<ReportModel | null>(null);
    const [status, setStatus] = useState<string | null>(null);

    useEffect(() => {
        pciRepository.report(root, saqType).then(setReport).catch((e) => setStatus(String(e)));
    }, [root, saqType]);

    const exportMarkdown = async () => {
        if (!report) return;
        try {
            await fileRepository.write(`${root}/docs/compliance/pci-dss-report.md`, buildReportMarkdown(report));
            setStatus('Exported to docs/compliance/pci-dss-report.md');
        } catch (e) {
            setStatus(`Export failed: ${String(e)}`);
        }
    };

    if (!report) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>Loading report…</div>;
    }

    const rows: Array<[string, number]> = [
        ['Compliant', report.compliant],
        ['Non-compliant', report.non_compliant],
        ['In progress', report.in_progress],
        ['Not tested', report.not_tested],
        ['Not applicable', report.not_applicable],
    ];

    return (
        <div style={{ padding: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <button type="button" className="settings-button success" onClick={exportMarkdown}>
                    Export markdown
                </button>
                {status && <span style={{ fontSize: 10, opacity: 0.7 }}>{status}</span>}
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, marginBottom: 16 }}>
                <tbody>
                    {rows.map(([label, count]) => (
                        <tr key={label} style={{ borderTop: '1px solid var(--color-border)' }}>
                            <td style={{ padding: 4 }}>{label}</td>
                            <td style={{ padding: 4, textAlign: 'right', fontWeight: 600 }}>{count}</td>
                        </tr>
                    ))}
                    <tr style={{ borderTop: '2px solid var(--color-border)' }}>
                        <td style={{ padding: 4, fontWeight: 700 }}>Total in scope (SAQ {report.saq_type})</td>
                        <td style={{ padding: 4, textAlign: 'right', fontWeight: 700 }}>{report.total_controls}</td>
                    </tr>
                </tbody>
            </table>

            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Gap appendix</div>
            {report.gaps.length === 0 && <div style={{ fontSize: 11, opacity: 0.6 }}>No non-compliant controls.</div>}
            {report.gaps.map((g) => (
                <div key={g.id} style={{ fontSize: 11, padding: '4px 0', borderTop: '1px solid var(--color-border)' }}>
                    <strong>{g.id}</strong> (Req {g.requirement}) — {g.title}
                    {g.notes && <div style={{ opacity: 0.6, marginTop: 2 }}>{g.notes}</div>}
                </div>
            ))}
        </div>
    );
};

export default ReportView;
