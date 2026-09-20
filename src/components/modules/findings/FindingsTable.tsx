// Shared findings list for every compliance/quality scanner panel
// (accessibility, OWASP, GDPR, PCI, SCA, model monitoring, …). Virtualized
// with react-window; row click opens the file at the finding's line the
// same way SearchView.tsx does (openFile + 'editor:jump-to-line').

import React, { useCallback } from 'react';
import { List } from 'react-window';
import { useStore } from '../../../store';
import type { Finding, FindingStatus } from '../../../domain/modules/findings';
import SeverityBadge from './SeverityBadge';

const STATUS_OPTIONS: FindingStatus[] = ['open', 'acknowledged', 'fixed', 'false_positive'];

export interface FindingsTableProps {
    findings: Finding[];
    onStatusChange?: (finding: Finding, status: FindingStatus) => void;
    /** Optional per-row "fix?" affordance (e.g. the Accessibility Checker's
     * guidance drawer). Omitted entirely when not provided. */
    onInfoClick?: (finding: Finding) => void;
    rowHeight?: number;
    height?: number;
}

const ROW_HEIGHT_DEFAULT = 46;

const FindingsTable: React.FC<FindingsTableProps> = ({
    findings,
    onStatusChange,
    onInfoClick,
    rowHeight = ROW_HEIGHT_DEFAULT,
    height = 400,
}) => {
    const openFile = useStore((s) => s.openFile);

    const openAtLine = useCallback(
        (finding: Finding) => {
            if (!finding.file) return;
            openFile(finding.file).then(() => {
                setTimeout(() => {
                    window.dispatchEvent(
                        new CustomEvent('editor:jump-to-line', {
                            detail: { path: finding.file, line: finding.line ?? 1, column: 1 },
                        }),
                    );
                }, 100);
            });
        },
        [openFile],
    );

    const Row = ({ index, style }: { index: number; style: React.CSSProperties }) => {
        const f = findings[index];
        if (!f) return null;
        return (
            <div
                style={{
                    ...style,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '0 10px',
                    borderBottom: '1px solid var(--color-border)',
                    cursor: f.file ? 'pointer' : 'default',
                    opacity: f.status === 'fixed' || f.status === 'false_positive' ? 0.55 : 1,
                }}
                onClick={() => openAtLine(f)}
                title={f.file ? `${f.file}:${f.line ?? ''}` : undefined}
            >
                <SeverityBadge severity={f.severity} />
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {f.title}
                    </div>
                    <div style={{ fontSize: 10, opacity: 0.6, fontFamily: 'var(--font-mono)' }}>
                        {f.rule_id}
                        {f.file && ` · ${f.file}${f.line ? `:${f.line}` : ''}`}
                    </div>
                </div>
                {onInfoClick && (
                    <button
                        type="button"
                        className="settings-button"
                        style={{ fontSize: 10, flexShrink: 0 }}
                        onClick={(e) => {
                            e.stopPropagation();
                            onInfoClick(f);
                        }}
                    >
                        fix?
                    </button>
                )}
                <select
                    className="settings-select"
                    style={{ fontSize: 10, flexShrink: 0 }}
                    value={f.status}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onStatusChange?.(f, e.target.value as FindingStatus)}
                >
                    {STATUS_OPTIONS.map((s) => (
                        <option key={s} value={s}>
                            {s.replace('_', ' ')}
                        </option>
                    ))}
                </select>
            </div>
        );
    };

    if (findings.length === 0) {
        return (
            <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>
                No findings match your filters.
            </div>
        );
    }

    return (
        <List
            rowCount={findings.length}
            rowHeight={rowHeight}
            rowComponent={Row as any}
            rowProps={{}}
            overscanCount={10}
            style={{ height, width: '100%' }}
        />
    );
};

export default FindingsTable;
