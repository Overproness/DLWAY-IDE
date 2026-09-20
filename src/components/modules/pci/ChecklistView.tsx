// Checklist tab: requirement accordions with an "N/M addressed" count per
// requirement, each expanding to its controls (see plan §3 "CHECKLIST (by
// requirement)").

import React, { useState } from 'react';
import type { PciControl } from '../../../domain/modules/pci';
import { groupByRequirement } from '../../../application/modules/pci/service';
import ControlRow from './ControlRow';

export interface ChecklistViewProps {
    controls: PciControl[];
    onControlChange: (id: string, patch: Partial<Pick<PciControl, 'status' | 'owner' | 'notes'>>) => void;
    onViewEvidence: (control: PciControl) => void;
}

const ChecklistView: React.FC<ChecklistViewProps> = ({ controls, onControlChange, onViewEvidence }) => {
    const groups = groupByRequirement(controls);
    const [expanded, setExpanded] = useState<Set<number>>(new Set([groups[0]?.requirement].filter((x): x is number => x !== undefined)));

    const toggle = (requirement: number) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(requirement)) next.delete(requirement);
            else next.add(requirement);
            return next;
        });

    return (
        <div style={{ padding: 8 }}>
            {groups.map((g) => {
                const isOpen = expanded.has(g.requirement);
                return (
                    <div key={g.requirement} style={{ marginBottom: 4, border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', cursor: 'pointer' }} onClick={() => toggle(g.requirement)}>
                            <i className={`codicon codicon-chevron-${isOpen ? 'down' : 'right'}`} style={{ fontSize: 12, opacity: 0.6 }} />
                            <span style={{ fontSize: 12, fontWeight: 600 }}>
                                Req {g.requirement} · {g.title}
                            </span>
                            <span style={{ marginLeft: 'auto', fontSize: 11, opacity: 0.7 }}>
                                {g.addressedCount}/{g.inScopeCount} {g.addressedCount === g.inScopeCount && g.inScopeCount > 0 ? '✓' : ''}
                            </span>
                        </div>
                        {isOpen &&
                            g.controls.map((c) => (
                                <ControlRow key={c.id} control={c} onChange={(patch) => onControlChange(c.id, patch)} onViewEvidence={() => onViewEvidence(c)} />
                            ))}
                    </div>
                );
            })}
        </div>
    );
};

export default ChecklistView;
