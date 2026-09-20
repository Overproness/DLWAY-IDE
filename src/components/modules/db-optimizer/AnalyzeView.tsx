// Analyze tab: SQL editor + Explain (safe, always enabled) / Analyze
// (guarded — confirms first, since it executes) + the resulting plan tree
// and index recommendations.

import React, { useEffect, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import { dbOptimizerRepository } from '../../../infrastructure/modules/dbOptimizer';
import type { ExplainResult, IndexRec } from '../../../domain/modules/dbOptimizer';
import { looksLikeSingleSelect } from '../../../application/modules/dbOptimizer/service';
import PlanTree from './PlanTree';
import RecommendationsView from './RecommendationsView';
import AnalyzeConfirmDialog from './AnalyzeConfirmDialog';

export interface AnalyzeViewProps {
    connId: string;
    initialSql: string;
    onSqlConsumed: () => void;
}

const AnalyzeView: React.FC<AnalyzeViewProps> = ({ connId, initialSql, onSqlConsumed }) => {
    const theme = useStore((s) => s.theme);
    const [sql, setSql] = useState(initialSql || 'SELECT 1');
    const [result, setResult] = useState<ExplainResult | null>(null);
    const [recommendations, setRecommendations] = useState<IndexRec[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [showConfirm, setShowConfirm] = useState(false);

    useEffect(() => {
        if (initialSql) {
            setSql(initialSql);
            onSqlConsumed();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [initialSql]);

    const runExplain = async (analyze: boolean) => {
        setLoading(true);
        setError(null);
        try {
            const explained = await dbOptimizerRepository.explain(connId, sql, analyze);
            setResult(explained);
            const recs = await dbOptimizerRepository.recommendations(connId, sql);
            setRecommendations(recs);
        } catch (e) {
            setError(String(e));
            setResult(null);
        } finally {
            setLoading(false);
        }
    };

    const canAnalyze = looksLikeSingleSelect(sql);

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ height: 160, borderBottom: '1px solid var(--color-border)' }}>
                <MonacoEditor height="100%" language="sql" theme={theme} value={sql} onChange={(v) => setSql(v ?? '')} options={{ minimap: { enabled: false }, fontSize: 12 }} />
            </div>
            <div style={{ display: 'flex', gap: 8, padding: '8px 12px', alignItems: 'center', borderBottom: '1px solid var(--color-border)' }}>
                <button type="button" className="settings-button" disabled={loading} onClick={() => runExplain(false)}>
                    Explain
                </button>
                <button
                    type="button"
                    className="settings-button danger"
                    disabled={loading || !canAnalyze}
                    title={canAnalyze ? 'Executes the query in a rolled-back transaction' : 'Analyze only runs a single SELECT/CTE statement'}
                    onClick={() => setShowConfirm(true)}
                >
                    Analyze ⚠
                </button>
                {error && <span style={{ fontSize: 11, color: 'var(--color-accent-red)' }}>{error}</span>}
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
                {!result && !loading && <div style={{ padding: 16, fontSize: 11, opacity: 0.6 }}>Run Explain to see the plan tree.</div>}
                {result && (
                    <>
                        <PlanTree root={result.plan} />
                        <RecommendationsView recommendations={recommendations} />
                    </>
                )}
            </div>
            {showConfirm && (
                <AnalyzeConfirmDialog
                    sql={sql}
                    onCancel={() => setShowConfirm(false)}
                    onConfirm={() => {
                        setShowConfirm(false);
                        void runExplain(true);
                    }}
                />
            )}
        </div>
    );
};

export default AnalyzeView;
