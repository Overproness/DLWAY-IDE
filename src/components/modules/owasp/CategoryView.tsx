// "By Category" aggregation: grouped by OWASP category (with its title +
// description shown once per group), each expandable to the underlying
// findings.

import React, { useState } from 'react';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import { categoryMeta, findingExtra } from '../../../application/modules/owasp/service';
import FindingsTable from '../findings/FindingsTable';

export interface CategoryViewProps {
    findings: Finding[];
    onStatusChange: (finding: Finding, status: FindingStatus) => void;
    onInfoClick?: (finding: Finding) => void;
}

const CategoryView: React.FC<CategoryViewProps> = ({ findings, onStatusChange, onInfoClick }) => {
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const groups = new Map<string, Finding[]>();
    for (const f of findings) {
        const category = findingExtra(f).owasp_category ?? 'uncategorized';
        const list = groups.get(category) ?? [];
        list.push(f);
        groups.set(category, list);
    }
    const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));

    const toggle = (category: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(category)) next.delete(category);
            else next.add(category);
            return next;
        });

    if (sorted.length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No findings.</div>;
    }

    return (
        <div style={{ padding: 8 }}>
            {sorted.map(([category, list]) => {
                const meta = categoryMeta(category);
                const isOpen = expanded.has(category);
                return (
                    <div key={category} style={{ marginBottom: 4, border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', cursor: 'pointer' }} onClick={() => toggle(category)}>
                            <i className={`codicon codicon-chevron-${isOpen ? 'down' : 'right'}`} style={{ fontSize: 12, opacity: 0.6 }} />
                            <div style={{ minWidth: 0 }}>
                                <div style={{ fontSize: 12, fontWeight: 600 }}>
                                    {category} · {meta?.title ?? category}
                                </div>
                                {meta && <div style={{ fontSize: 10, opacity: 0.5 }}>{meta.description}</div>}
                            </div>
                            <span style={{ marginLeft: 'auto', fontSize: 11, opacity: 0.7, flexShrink: 0 }}>{list.length}</span>
                        </div>
                        {isOpen && <FindingsTable findings={list} onStatusChange={onStatusChange} onInfoClick={onInfoClick} height={Math.min(300, list.length * 46 + 4)} />}
                    </div>
                );
            })}
        </div>
    );
};

export default CategoryView;
