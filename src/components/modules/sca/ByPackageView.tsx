// By Package tab: findings grouped by package — a flat grouping, not a
// full transitive-dependency tree (documented v1 simplification, see
// sca.rs's module doc). See plan §3 "BY PACKAGE: tree, vuln badges,
// transitive origins".

import React, { useState } from 'react';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import { groupByPackage } from '../../../application/modules/sca/service';
import FindingsTable from '../findings/FindingsTable';

export interface ByPackageViewProps {
    findings: Finding[];
    onStatusChange: (finding: Finding, status: FindingStatus) => void;
    onSelectFinding: (finding: Finding) => void;
}

const ByPackageView: React.FC<ByPackageViewProps> = ({ findings, onStatusChange, onSelectFinding }) => {
    const groups = groupByPackage(findings);
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const toggle = (key: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });

    if (groups.length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No vulnerable packages.</div>;
    }

    return (
        <div style={{ padding: 8 }}>
            {groups.map((g) => {
                const isOpen = expanded.has(g.key);
                return (
                    <div key={g.key} style={{ marginBottom: 4, border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', cursor: 'pointer' }} onClick={() => toggle(g.key)}>
                            <i className={`codicon codicon-chevron-${isOpen ? 'down' : 'right'}`} style={{ fontSize: 12, opacity: 0.6 }} />
                            <span style={{ fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono)' }}>
                                {g.package}@{g.version}
                            </span>
                            <span style={{ fontSize: 10, opacity: 0.5 }}>{g.ecosystem}</span>
                            <span className="settings-badge" style={{ fontSize: 9, marginLeft: 'auto' }}>
                                {g.findings.length} vuln{g.findings.length === 1 ? '' : 's'}
                            </span>
                        </div>
                        {isOpen && <FindingsTable findings={g.findings} onStatusChange={onStatusChange} onInfoClick={onSelectFinding} height={Math.min(220, g.findings.length * 46 + 4)} />}
                    </div>
                );
            })}
        </div>
    );
};

export default ByPackageView;
