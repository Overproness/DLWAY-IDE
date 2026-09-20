// "By Rule" aggregation: grouped counts per rule id, each expandable to the
// underlying findings (see plan §3 "BY RULE: grouped counts, each
// expandable").

import React, { useState } from 'react';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import { ruleMeta } from '../../../application/modules/a11y/service';
import FindingsTable from '../findings/FindingsTable';

export interface RuleGroupViewProps {
    findings: Finding[];
    onStatusChange: (finding: Finding, status: FindingStatus) => void;
    onInfoClick?: (finding: Finding) => void;
}

const RuleGroupView: React.FC<RuleGroupViewProps> = ({ findings, onStatusChange, onInfoClick }) => {
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const groups = new Map<string, Finding[]>();
    for (const f of findings) {
        const list = groups.get(f.rule_id) ?? [];
        list.push(f);
        groups.set(f.rule_id, list);
    }
    const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);

    const toggle = (ruleId: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(ruleId)) next.delete(ruleId);
            else next.add(ruleId);
            return next;
        });

    if (sorted.length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No findings.</div>;
    }

    return (
        <div style={{ padding: 8 }}>
            {sorted.map(([ruleId, list]) => {
                const meta = ruleMeta(ruleId);
                const isOpen = expanded.has(ruleId);
                return (
                    <div key={ruleId} style={{ marginBottom: 4, border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                        <div
                            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', cursor: 'pointer' }}
                            onClick={() => toggle(ruleId)}
                        >
                            <i className={`codicon codicon-chevron-${isOpen ? 'down' : 'right'}`} style={{ fontSize: 12, opacity: 0.6 }} />
                            <span style={{ fontSize: 12, fontWeight: 600 }}>{meta?.title ?? ruleId}</span>
                            {meta && (
                                <span style={{ fontSize: 10, opacity: 0.5 }}>
                                    {meta.sc} · {meta.level}
                                </span>
                            )}
                            <span style={{ marginLeft: 'auto', fontSize: 11, opacity: 0.7 }}>{list.length}</span>
                        </div>
                        {isOpen && <FindingsTable findings={list} onStatusChange={onStatusChange} onInfoClick={onInfoClick} height={Math.min(300, list.length * 46 + 4)} />}
                    </div>
                );
            })}
        </div>
    );
};

export default RuleGroupView;
