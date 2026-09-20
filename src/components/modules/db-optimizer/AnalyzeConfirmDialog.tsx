// EXPLAIN ANALYZE confirmation — this is the one action in the module
// that actually executes the query (rolled back afterward). Requires an
// explicit per-query confirmation, per catalog/plans/12-db-query-optimizer.md §1.

import React from 'react';

export interface AnalyzeConfirmDialogProps {
    sql: string;
    onConfirm: () => void;
    onCancel: () => void;
}

const AnalyzeConfirmDialog: React.FC<AnalyzeConfirmDialogProps> = ({ sql, onConfirm, onCancel }) => (
    <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 30 }} onClick={onCancel}>
        <div className="settings-card" style={{ width: 480, padding: 16, background: 'var(--color-surface)' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10, color: 'var(--color-accent-yellow)' }}>⚠ This runs the query</div>
            <div style={{ fontSize: 11, opacity: 0.85, marginBottom: 10 }}>
                <code style={{ fontFamily: 'var(--font-mono)' }}>EXPLAIN ANALYZE</code> executes this statement to measure real timings. It's wrapped in a
                read-only transaction that is always rolled back — no rows are inserted, updated, or deleted. Function calls inside the query (e.g.{' '}
                <code>nextval()</code>) may still have side effects outside the transaction; the rollback only undoes table changes.
            </div>
            <pre style={{ fontSize: 10, fontFamily: 'var(--font-mono)', background: 'var(--color-surface-raised)', padding: 8, borderRadius: 'var(--radius-sm)', maxHeight: 100, overflow: 'auto' }}>
                {sql}
            </pre>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button type="button" className="settings-button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="button" className="settings-button danger" onClick={onConfirm}>
                    Run EXPLAIN ANALYZE
                </button>
            </div>
        </div>
    </div>
);

export default AnalyzeConfirmDialog;
