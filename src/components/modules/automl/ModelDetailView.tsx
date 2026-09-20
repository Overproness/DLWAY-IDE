// Selected model's full detail: params, metric, extra metrics, time.
// CV-fold scores / feature importance / confusion matrix are a documented
// v1 cut — extracting them per engine (sklearn Pipeline internals, H2O
// varimp(), ...) is real additional work this version doesn't attempt
// rather than fabricating placeholder numbers.

import React from 'react';
import type { LeaderboardEntry } from '../../../domain/modules/automl';

const ModelDetailView: React.FC<{ entry: LeaderboardEntry | null }> = ({ entry }) => {
    if (!entry) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>Select a model in the Leaderboard tab to see its detail.</div>;
    }

    return (
        <div style={{ padding: 16, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>
                {entry.modelType} ({entry.modelId})
            </div>
            <div style={{ marginBottom: 12 }}>
                rank <strong>{entry.rank}</strong> · metric <strong>{entry.metric.toFixed(4)}</strong> · train time <strong>{(entry.trainTimeMs / 1000).toFixed(1)}s</strong>
            </div>

            <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 4 }}>Params</div>
            <pre style={{ background: 'var(--color-surface-raised)', padding: 8, borderRadius: 4, overflowX: 'auto' }}>{JSON.stringify(entry.params, null, 2)}</pre>

            {Object.keys(entry.extraMetrics).length > 0 && (
                <>
                    <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', margin: '12px 0 4px' }}>Extra metrics</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <tbody>
                            {Object.entries(entry.extraMetrics).map(([k, v]) => (
                                <tr key={k} style={{ borderTop: '1px solid var(--color-border)' }}>
                                    <td style={{ padding: '3px 0', opacity: 0.7 }}>{k}</td>
                                    <td style={{ padding: '3px 0', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{v.toFixed(4)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </>
            )}

            <div style={{ marginTop: 16, opacity: 0.5, fontSize: 11 }}>
                CV-fold scores, feature importance, and a confusion matrix aren't extracted in this version — see the module notes for why.
            </div>
        </div>
    );
};

export default ModelDetailView;
