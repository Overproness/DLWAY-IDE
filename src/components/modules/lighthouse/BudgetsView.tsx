// Budgets tab: edit `budget.json` (Monaco) and see it evaluated against
// the latest run — same pass/fail semantics `lhci assert` would apply.
// Uses the editor's own generic file repository (this is just a regular
// JSON file in the repo, like any other) rather than a bespoke command.

import React, { useEffect, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import { fileRepository } from '../../../infrastructure/editor/TauriFileRepository';
import type { LhRun } from '../../../domain/modules/lighthouse';
import { evaluateBudgets, type BudgetFile } from '../../../application/modules/lighthouse/service';

export interface BudgetsViewProps {
    root: string;
    latestRun: LhRun | null;
}

const DEFAULT_BUDGET = JSON.stringify(
    [{ path: '/*', resourceSizes: [{ resourceType: 'script', budget: 300 }], timings: [{ metric: 'interactive', budget: 3800 }] }],
    null,
    2,
);

const BudgetsView: React.FC<BudgetsViewProps> = ({ root, latestRun }) => {
    const theme = useStore((s) => s.theme);
    const [text, setText] = useState(DEFAULT_BUDGET);
    const [error, setError] = useState<string | null>(null);
    const [message, setMessage] = useState('');

    const path = `${root}/budget.json`;

    useEffect(() => {
        fileRepository
            .read(path)
            .then(setText)
            .catch(() => {
                // no budget.json yet — keep the default template
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [root]);

    const save = async () => {
        try {
            await fileRepository.write(path, text);
            setMessage('Saved');
        } catch (e) {
            setMessage(String(e));
        } finally {
            setTimeout(() => setMessage(''), 2000);
        }
    };

    let budgets: BudgetFile | null = null;
    try {
        budgets = JSON.parse(text) as BudgetFile;
        if (error) setError(null);
    } catch (e) {
        if (!error) setError(String(e));
    }

    const results = budgets && latestRun ? evaluateBudgets(budgets, latestRun) : [];
    const failing = results.filter((r) => !r.passed);

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
                <button type="button" className="settings-button success" onClick={save}>
                    Save budget.json
                </button>
                {message && <span style={{ fontSize: 11 }}>{message}</span>}
                {error && <span style={{ fontSize: 11, color: 'var(--color-accent-red)' }}>{error}</span>}
                {!latestRun && <span style={{ fontSize: 11, opacity: 0.6 }}>Run an audit to evaluate budgets.</span>}
            </div>
            <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <MonacoEditor height="100%" language="json" theme={theme} value={text} onChange={(v) => setText(v ?? '')} options={{ minimap: { enabled: false }, fontSize: 12 }} />
                </div>
                {latestRun && (
                    <div style={{ width: 320, borderLeft: '1px solid var(--color-border)', padding: 10, overflowY: 'auto', fontSize: 11 }}>
                        <div style={{ fontWeight: 600, marginBottom: 6 }}>
                            Results {failing.length > 0 && <span style={{ color: 'var(--color-accent-red)' }}>({failing.length} failing)</span>}
                        </div>
                        {results.map((r, i) => (
                            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', color: r.passed ? undefined : 'var(--color-accent-red)' }}>
                                <span>
                                    {r.kind === 'resourceSize' ? 'size' : r.kind === 'resourceCount' ? 'count' : 'timing'}: {r.label}
                                </span>
                                <span>
                                    {r.passed ? '✓' : '✗'} {r.actualValue.toFixed(0)} / {r.budgetValue}
                                </span>
                            </div>
                        ))}
                        {results.length === 0 && <div style={{ opacity: 0.6 }}>No budget rules defined.</div>}
                    </div>
                )}
            </div>
        </div>
    );
};

export default BudgetsView;
