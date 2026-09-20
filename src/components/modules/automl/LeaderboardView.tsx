// Ranked leaderboard + per-row Promote.

import React from 'react';
import type { LeaderboardEntry } from '../../../domain/modules/automl';

export interface LeaderboardViewProps {
    leaderboard: LeaderboardEntry[];
    onSelect: (entry: LeaderboardEntry) => void;
    onPromote: (entry: LeaderboardEntry) => void;
    selectedModelId?: string;
}

const LeaderboardView: React.FC<LeaderboardViewProps> = ({ leaderboard, onSelect, onPromote, selectedModelId }) => {
    if (leaderboard.length === 0) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No search run yet — configure and Run in the Setup tab.</div>;
    }

    return (
        <div style={{ padding: 12, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                    <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 10, textTransform: 'uppercase' }}>
                        <th style={{ paddingBottom: 6 }}>Rank</th>
                        <th>Model</th>
                        <th>Metric</th>
                        <th>Params</th>
                        <th>Time</th>
                        <th />
                    </tr>
                </thead>
                <tbody>
                    {leaderboard.map((entry) => (
                        <tr
                            key={entry.modelId}
                            style={{ borderTop: '1px solid var(--color-border)', cursor: 'pointer', background: selectedModelId === entry.modelId ? 'var(--color-active)' : undefined }}
                            onClick={() => onSelect(entry)}
                        >
                            <td style={{ padding: '4px 0' }}>{entry.rank}</td>
                            <td style={{ fontFamily: 'var(--font-mono)' }}>{entry.modelType}({entry.modelId})</td>
                            <td>{entry.metric.toFixed(4)}</td>
                            <td style={{ opacity: 0.7, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{JSON.stringify(entry.params)}</td>
                            <td>{(entry.trainTimeMs / 1000).toFixed(1)}s</td>
                            <td>
                                <button
                                    type="button"
                                    className="settings-button success"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onPromote(entry);
                                    }}
                                >
                                    Promote
                                </button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

export default LeaderboardView;
