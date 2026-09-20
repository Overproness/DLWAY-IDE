// Post-batch summary banner, e.g. "Saved 8.7 MB across 49 files · 3 skipped
// (larger)", plus a button to open the snippets dialog for what succeeded.

import React from 'react';
import type { ConvertSummary as Summary } from '../../../application/modules/imageOptimizer/service';

export interface ConvertSummaryProps {
    summary: Summary;
    onOpenSnippets: () => void;
    onDismiss: () => void;
}

const ConvertSummary: React.FC<ConvertSummaryProps> = ({ summary, onOpenSnippets, onDismiss }) => (
    <div
        style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '8px 12px',
            borderTop: '1px solid var(--color-border)',
            background: 'var(--color-surface-raised)',
            fontSize: 11,
        }}
    >
        <span style={{ flex: 1 }}>{summary.message}</span>
        {summary.succeeded > 0 && (
            <button type="button" className="settings-button" onClick={onOpenSnippets}>
                Snippets
            </button>
        )}
        <button type="button" className="settings-button" onClick={onDismiss}>
            Dismiss
        </button>
    </div>
);

export default ConvertSummary;
