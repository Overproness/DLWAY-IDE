// Budgets tab: editable {pattern, metric, limit KB} rows persisted to
// `.dlway/modules/bundle-analyzer/budgets.json`, each showing a live
// pass/fail chip evaluated against the current analysis, per plan 09 §3.

import React, { useEffect, useState } from 'react';
import type { BudgetRule, BundleAnalysis } from '../../../domain/modules/bundleAnalyzer';
import { evaluateBudgets, formatBytes } from '../../../application/modules/bundleAnalyzer/service';

export interface BudgetsViewProps {
    rules: BudgetRule[];
    analysis: BundleAnalysis | null;
    onSave: (rules: BudgetRule[]) => Promise<void>;
    saving?: boolean;
}

const BudgetsView: React.FC<BudgetsViewProps> = ({ rules, analysis, onSave, saving }) => {
    const [draft, setDraft] = useState<BudgetRule[]>(rules);
    const [dirty, setDirty] = useState(false);

    useEffect(() => {
        setDraft(rules);
        setDirty(false);
    }, [rules]);

    const results = analysis ? evaluateBudgets(analysis, draft) : [];

    const update = (i: number, patch: Partial<BudgetRule>) => {
        setDraft((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
        setDirty(true);
    };

    const addRow = () => {
        setDraft((prev) => [...prev, { pattern: 'dist/assets/*.js', metric: 'gzip', limit_kb: 300 }]);
        setDirty(true);
    };

    const removeRow = (i: number) => {
        setDraft((prev) => prev.filter((_, idx) => idx !== i));
        setDirty(true);
    };

    return (
        <div style={{ padding: 12, height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="settings-button" onClick={addRow}>
                    Add budget
                </button>
                <button type="button" className="settings-button success" disabled={!dirty || saving} onClick={() => onSave(draft).then(() => setDirty(false))}>
                    {saving ? 'Saving…' : 'Save'}
                </button>
            </div>
            {draft.length === 0 && <div style={{ fontSize: 11, opacity: 0.6 }}>No budgets configured. Add one to enforce a size limit.</div>}
            {draft.map((rule, i) => {
                const result = results[i];
                return (
                    <div key={i} className="settings-card" style={{ padding: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <input
                            className="settings-input"
                            style={{ flex: 1, minWidth: 180 }}
                            value={rule.pattern}
                            placeholder="glob pattern, e.g. dist/assets/*.js"
                            onChange={(e) => update(i, { pattern: e.target.value })}
                        />
                        <select className="settings-select" value={rule.metric} onChange={(e) => update(i, { metric: e.target.value as 'raw' | 'gzip' })}>
                            <option value="gzip">gzip</option>
                            <option value="raw">raw</option>
                        </select>
                        <span style={{ fontSize: 11 }}>≤</span>
                        <input
                            className="settings-input"
                            type="number"
                            min={1}
                            style={{ width: 80 }}
                            value={rule.limit_kb}
                            onChange={(e) => update(i, { limit_kb: Number(e.target.value) || 0 })}
                        />
                        <span style={{ fontSize: 11 }}>KB</span>
                        {result && (
                            <span
                                style={{
                                    fontSize: 11,
                                    fontWeight: 600,
                                    padding: '2px 8px',
                                    borderRadius: 'var(--radius-sm)',
                                    color: result.passed ? 'var(--color-accent-green)' : 'var(--color-accent-red)',
                                    background: result.passed ? 'var(--color-accent-green-muted, rgba(74,222,128,0.12))' : 'var(--color-accent-red-muted, rgba(248,113,113,0.12))',
                                }}
                            >
                                {result.passed ? '✓' : '✗'} {formatBytes(result.actualBytes)} · {result.matchedFiles} files
                            </span>
                        )}
                        <button type="button" className="settings-button danger" onClick={() => removeRow(i)}>
                            Remove
                        </button>
                    </div>
                );
            })}
        </div>
    );
};

export default BudgetsView;
