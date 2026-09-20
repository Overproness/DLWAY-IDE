// Saved setups + start/stop (one running server at a time, matching
// useModuleJob's single-job-per-module model) + per-row health polling.

import React from 'react';
import type { ServingSetup } from '../../../domain/modules/serving';

export interface HealthState {
    statusCode: number;
    latencyMs: number;
}

export interface EndpointsViewProps {
    setups: ServingSetup[];
    health: Record<string, HealthState | 'error' | undefined>;
    runningName: string | null;
    busy: boolean;
    onStart: (setup: ServingSetup) => void;
    onStop: () => void;
    onDelete: (name: string) => void;
}

const EndpointsView: React.FC<EndpointsViewProps> = ({ setups, health, runningName, busy, onStart, onStop, onDelete }) => {
    if (setups.length === 0) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No packaged setups yet — package one in the Setup tab first.</div>;
    }

    return (
        <div style={{ padding: 12, fontSize: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                    <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 10, textTransform: 'uppercase' }}>
                        <th style={{ paddingBottom: 4 }}>Name</th>
                        <th>Server</th>
                        <th>URL</th>
                        <th>Status</th>
                        <th />
                    </tr>
                </thead>
                <tbody>
                    {setups.map((s) => {
                        const isRunning = runningName === s.name;
                        const h = health[s.name];
                        const url = `http://127.0.0.1:${s.port}`;
                        return (
                            <tr key={s.name} style={{ borderTop: '1px solid var(--color-border)' }}>
                                <td style={{ padding: '4px 0' }}>{s.name}</td>
                                <td>{s.server}</td>
                                <td style={{ fontFamily: 'var(--font-mono)' }}>{url}</td>
                                <td>
                                    {!isRunning && <span style={{ opacity: 0.5 }}>stopped</span>}
                                    {isRunning && h === undefined && <span style={{ color: '#fbbf24' }}>starting…</span>}
                                    {isRunning && h === 'error' && <span style={{ color: '#f87171' }}>unhealthy</span>}
                                    {isRunning && h && h !== 'error' && (
                                        <span style={{ color: '#4ade80' }}>
                                            healthy · {h.latencyMs.toFixed(0)}ms
                                        </span>
                                    )}
                                </td>
                                <td style={{ display: 'flex', gap: 4 }}>
                                    {!isRunning && (
                                        <button type="button" className="settings-button success" disabled={busy} onClick={() => onStart(s)}>
                                            Start
                                        </button>
                                    )}
                                    {isRunning && (
                                        <button type="button" className="settings-button danger" onClick={onStop}>
                                            Stop
                                        </button>
                                    )}
                                    <button type="button" className="settings-button" disabled={isRunning} onClick={() => onDelete(s.name)}>
                                        Delete
                                    </button>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
};

export default EndpointsView;
