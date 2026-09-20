// RoPA (Record of Processing Activities) editable grid — pre-filled from
// discovery, user edits persist, and both markdown + CSV export (see plan
// §3 "RoPA: editable table ... [export]").

import React, { useState } from 'react';
import type { RopaRow } from '../../../domain/modules/gdpr';
import { buildRopaCsv, buildRopaMarkdown } from '../../../application/modules/gdpr/service';
import { fileRepository } from '../../../infrastructure/editor/TauriFileRepository';

export interface RoPAEditorProps {
    root: string;
    rows: RopaRow[];
    onChange: (rows: RopaRow[]) => void;
}

const inputStyle: React.CSSProperties = { width: '100%', fontSize: 11, border: 'none', background: 'transparent' };

const RoPAEditor: React.FC<RoPAEditorProps> = ({ root, rows, onChange }) => {
    const [status, setStatus] = useState<string | null>(null);

    const updateRow = (index: number, patch: Partial<RopaRow>) => {
        const next = rows.map((r, i) => (i === index ? { ...r, ...patch } : r));
        onChange(next);
    };

    const removeRow = (index: number) => onChange(rows.filter((_, i) => i !== index));

    const exportBoth = async () => {
        try {
            await fileRepository.write(`${root}/docs/privacy/RoPA.md`, buildRopaMarkdown(rows));
            await fileRepository.write(`${root}/docs/privacy/RoPA.csv`, buildRopaCsv(rows));
            setStatus('Exported to docs/privacy/RoPA.md and RoPA.csv');
        } catch (e) {
            setStatus(`Export failed: ${String(e)}`);
        }
    };

    return (
        <div style={{ padding: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <button type="button" className="settings-button success" onClick={exportBoth}>
                    Export markdown + CSV
                </button>
                {status && <span style={{ fontSize: 10, opacity: 0.7 }}>{status}</span>}
            </div>
            {rows.length === 0 && <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No data categories discovered yet — run a scan first.</div>}
            {rows.length > 0 && (
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                        <thead>
                            <tr style={{ textAlign: 'left', opacity: 0.6 }}>
                                <th style={{ padding: 4 }}>Category</th>
                                <th style={{ padding: 4 }}>Purpose</th>
                                <th style={{ padding: 4 }}>Storage</th>
                                <th style={{ padding: 4 }}>Recipients</th>
                                <th style={{ padding: 4 }}>Retention</th>
                                <th style={{ padding: 4 }}>Lawful basis</th>
                                <th style={{ padding: 4 }} />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r, i) => (
                                <tr key={`${r.data_category}-${i}`} style={{ borderTop: '1px solid var(--color-border)' }}>
                                    <td style={{ padding: 4, fontWeight: 600 }}>
                                        {r.data_category}
                                        {r.special && (
                                            <span className="settings-badge" style={{ fontSize: 8, marginLeft: 4 }}>
                                                special
                                            </span>
                                        )}
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <input className="settings-input" style={inputStyle} value={r.purpose} onChange={(e) => updateRow(i, { purpose: e.target.value })} />
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <input className="settings-input" style={inputStyle} value={r.storage} onChange={(e) => updateRow(i, { storage: e.target.value })} />
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <input
                                            className="settings-input"
                                            style={inputStyle}
                                            value={r.recipients.join(', ')}
                                            onChange={(e) => updateRow(i, { recipients: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
                                        />
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <input className="settings-input" style={inputStyle} value={r.retention} onChange={(e) => updateRow(i, { retention: e.target.value })} />
                                    </td>
                                    <td style={{ padding: 4 }}>
                                        <input className="settings-input" style={inputStyle} value={r.lawful_basis ?? ''} onChange={(e) => updateRow(i, { lawful_basis: e.target.value })} />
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

export default RoPAEditor;
