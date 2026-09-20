// One control row: status dropdown, owner, notes, evidence chip count, and
// the "(auto)" badge for automatable controls (see plan §3 "auto-evidence
// marked '(auto)' and can't be hand-overridden to compliant without an
// acknowledgement").

import React, { useState } from 'react';
import type { ControlStatus, PciControl } from '../../../domain/modules/pci';
import { ALL_CONTROL_STATUSES, CONTROL_STATUS_META, needsOverrideConfirmation } from '../../../application/modules/pci/service';

export interface ControlRowProps {
    control: PciControl;
    onChange: (patch: Partial<Pick<PciControl, 'status' | 'owner' | 'notes'>>) => void;
    onViewEvidence?: () => void;
}

const ControlRow: React.FC<ControlRowProps> = ({ control, onChange, onViewEvidence }) => {
    const [confirming, setConfirming] = useState<ControlStatus | null>(null);
    const meta = CONTROL_STATUS_META[control.status];

    const requestStatusChange = (next: ControlStatus) => {
        if (needsOverrideConfirmation(control, next)) {
            setConfirming(next);
            return;
        }
        onChange({ status: next });
    };

    const confirmOverride = () => {
        if (confirming) onChange({ status: confirming });
        setConfirming(null);
    };

    return (
        <div style={{ padding: '6px 10px 6px 24px', borderTop: '1px solid var(--color-border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 600, flexShrink: 0 }}>{control.id}</span>
                <span style={{ fontSize: 11, flex: 1, minWidth: 0 }}>{control.title}</span>
                {control.automatable && (
                    <span className="settings-badge" style={{ fontSize: 8, flexShrink: 0 }}>
                        auto
                    </span>
                )}
                {control.evidence_ids.length > 0 && onViewEvidence && (
                    <button type="button" className="settings-button" style={{ fontSize: 9, flexShrink: 0 }} onClick={onViewEvidence}>
                        {control.evidence_ids.length} evidence
                    </button>
                )}
                <select
                    className="settings-select"
                    style={{ fontSize: 10, flexShrink: 0, color: meta.color }}
                    value={control.status}
                    disabled={control.status === 'not-applicable'}
                    onChange={(e) => requestStatusChange(e.target.value as ControlStatus)}
                >
                    {ALL_CONTROL_STATUSES.map((s) => (
                        <option key={s} value={s}>
                            {CONTROL_STATUS_META[s].label}
                        </option>
                    ))}
                </select>
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                <input
                    className="settings-input"
                    style={{ flex: 1, fontSize: 10 }}
                    placeholder="Owner"
                    value={control.owner ?? ''}
                    onChange={(e) => onChange({ owner: e.target.value })}
                />
                <input
                    className="settings-input"
                    style={{ flex: 2, fontSize: 10 }}
                    placeholder="Notes"
                    value={control.notes ?? ''}
                    onChange={(e) => onChange({ notes: e.target.value })}
                />
            </div>
            {confirming && (
                <div style={{ marginTop: 6, padding: 8, background: 'rgba(251,191,36,0.1)', border: '1px solid var(--color-accent-yellow, #fbbf24)', borderRadius: 4, fontSize: 10 }}>
                    This control has automated evidence of a gap. Marking it "Compliant" overrides that finding — confirm you've verified it's actually resolved.
                    <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                        <button type="button" className="settings-button" onClick={() => setConfirming(null)}>
                            Cancel
                        </button>
                        <button type="button" className="settings-button success" onClick={confirmOverride}>
                            Confirm compliant
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ControlRow;
