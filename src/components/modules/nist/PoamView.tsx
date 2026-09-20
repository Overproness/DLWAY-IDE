// Gaps/POA&M tab: an editable Plan of Action & Milestones grid, seeded
// with one row per gap, exported as markdown + CSV (see plan §3
// "GAPS/POA&M: control · weakness · remediation · owner · due · status
// [export]").

import React, { useState } from 'react';
import type { Control80053, PoamRow, PoamStatus } from '../../../domain/modules/nist';
import { buildPoamCsv, buildPoamMarkdown } from '../../../application/modules/nist/service';
import { fileRepository } from '../../../infrastructure/editor/TauriFileRepository';

export interface PoamViewProps {
    root: string;
    gaps: Control80053[];
    rows: PoamRow[];
    onChange: (rows: PoamRow[]) => void;
}

const POAM_STATUSES: PoamStatus[] = ['open', 'in-progress', 'closed'];
const inputStyle: React.CSSProperties = { width: '100%', fontSize: 11, border: 'none', background: 'transparent' };

const PoamView: React.FC<PoamViewProps> = ({ root, gaps, rows, onChange }) => {
    const [status, setStatus] = useState<string | null>(null);

    const addRowForGap = (gap: Control80053) => {
        if (rows.some((r) => r.control_id === gap.id)) return;
        onChange([...rows, { control_id: gap.id, weakness: gap.title, remediation: '', owner: null, due: null, status: 'open' }]);
    };

    const updateRow = (index: number, patch: Partial<PoamRow>) => onChange(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
    const removeRow = (index: number) => onChange(rows.filter((_, i) => i !== index));

    const exportBoth = async () => {
        try {
            await fileRepository.write(`${root}/docs/compliance/nist-poam.md`, buildPoamMarkdown(rows));
            await fileRepository.write(`${root}/docs/compliance/nist-poam.csv`, buildPoamCsv(rows));
            setStatus('Exported to docs/compliance/nist-poam.md and .csv');
        } catch (e) {
            setStatus(`Export failed: ${String(e)}`);
        }
    };

    const gapsWithoutRow = gaps.filter((g) => !rows.some((r) => r.control_id === g.id));

    return (
        <div style={{ padding: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <button type="button" className="settings-button success" onClick={exportBoth}>
                    Export markdown + CSV
                </button>
                {status && <span style={{ fontSize: 10, opacity: 0.7 }}>{status}</span>}
            </div>

            {gapsWithoutRow.length > 0 && (
                <div style={{ marginBottom: 10, fontSize: 11 }}>
                    <div style={{ opacity: 0.6, marginBottom: 4 }}>Gaps without a milestone yet:</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {gapsWithoutRow.map((g) => (
                            <button key={g.id} type="button" className="settings-button" style={{ fontSize: 10 }} onClick={() => addRowForGap(g)}>
                                + {g.id}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {rows.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No POA&M milestones yet.</div>
            ) : (
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                        <thead>
                            <tr style={{ textAlign: 'left', opacity: 0.6 }}>
                                <th style={{ padding: 4 }}>Control</th>
                                <th style={{ padding: 4 }}>Weakness</th>
                                <th style={{ padding: 4 }}>Remediation</th>
                                <th style={{ padding: 4 }}>Owner</th>
                                <th style={{ padding: 4 }}>Due</th>
                                <th style={{ padding: 4 }}>Status</th>
                                <th style={{ padding: 4 }} />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r, i) => (
                                <tr key={`${r.control_id}-${i}`} style={{ borderTop: '1px solid var(--color-border)' }}>
                                    <td style={{ padding: 4, fontWeight: 600 }}>{r.control_id}</td>
                                    <td style={{ padding: 4 }}>
                                        <input className="settings-input" style={inputStyle} value={r.weakness} onChange={(e) => updateRow(i, { weakness: e.target.value })} />
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <input className="settings-input" style={inputStyle} value={r.remediation} onChange={(e) => updateRow(i, { remediation: e.target.value })} />
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <input className="settings-input" style={inputStyle} value={r.owner ?? ''} onChange={(e) => updateRow(i, { owner: e.target.value })} />
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <input className="settings-input" style={inputStyle} value={r.due ?? ''} onChange={(e) => updateRow(i, { due: e.target.value })} placeholder="YYYY-MM-DD" />
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <select className="settings-select" style={{ fontSize: 10 }} value={r.status} onChange={(e) => updateRow(i, { status: e.target.value as PoamStatus })}>
                                            {POAM_STATUSES.map((s) => (
                                                <option key={s} value={s}>
                                                    {s}
                                                </option>
                                            ))}
                                        </select>
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <button type="button" className="settings-button" onClick={() => removeRow(i)} title="Remove row">
                                            <i className="codicon codicon-trash" />
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};

export default PoamView;
