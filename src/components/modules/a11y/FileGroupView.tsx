// "By File" aggregation: findings grouped per file with a badge count,
// sorted by path (see plan §3 "BY FILE: tree with badge counts"). A flat,
// path-sorted list rather than a full recursive directory tree — v1
// simplification, documented like the other hand-rolled aggregations this
// module ships alongside.

import React, { useState } from 'react';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import FindingsTable from '../findings/FindingsTable';

export interface FileGroupViewProps {
    findings: Finding[];
    onStatusChange: (finding: Finding, status: FindingStatus) => void;
    onInfoClick?: (finding: Finding) => void;
}

function splitPath(path: string): { dir: string; base: string } {
    const normalized = path.replace(/\\/g, '/');
    const idx = normalized.lastIndexOf('/');
    return idx === -1 ? { dir: '', base: normalized } : { dir: normalized.slice(0, idx), base: normalized.slice(idx + 1) };
}

const FileGroupView: React.FC<FileGroupViewProps> = ({ findings, onStatusChange, onInfoClick }) => {
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const groups = new Map<string, Finding[]>();
    for (const f of findings) {
        const key = f.file ?? '(no file)';
        const list = groups.get(key) ?? [];
        list.push(f);
        groups.set(key, list);
    }
    const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));

    const toggle = (file: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(file)) next.delete(file);
            else next.add(file);
            return next;
        });

    if (sorted.length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No findings.</div>;
    }

    return (
        <div style={{ padding: 8 }}>
            {sorted.map(([file, list]) => {
                const { dir, base } = splitPath(file);
                const isOpen = expanded.has(file);
                return (
                    <div key={file} style={{ marginBottom: 4, border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                        <div
                            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', cursor: 'pointer', minWidth: 0 }}
                            onClick={() => toggle(file)}
                        >
                            <i className={`codicon codicon-chevron-${isOpen ? 'down' : 'right'}`} style={{ fontSize: 12, opacity: 0.6, flexShrink: 0 }} />
                            <div style={{ minWidth: 0, overflow: 'hidden' }}>
                                <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{base}</div>
                                {dir && (
                                    <div style={{ fontSize: 10, opacity: 0.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{dir}</div>
                                )}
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

export default FileGroupView;
