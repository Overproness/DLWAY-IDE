// Run detail: params, metrics, metric curves (all of this run's own
// metrics share one epoch/step axis, so overlaying them in one LineChart is
// safe — unlike the cross-run Compare view, which does not do this).

import React, { useEffect, useMemo, useState } from 'react';
import type { ArtifactEntry, MetricHistory, Run, TrackerBackend } from '../../../domain/modules/experiments';
import { experimentTrackerRepository } from '../../../infrastructure/modules/experiments';
import LineChart from '../charts/LineChart';

export interface RunDetailDrawerProps {
    root: string;
    backend: TrackerBackend;
    sqlitePath?: string;
    run: Run;
    onClose: () => void;
}

const RunDetailDrawer: React.FC<RunDetailDrawerProps> = ({ root, backend, sqlitePath, run, onClose }) => {
    const [histories, setHistories] = useState<Record<string, MetricHistory>>({});
    const [artifacts, setArtifacts] = useState<ArtifactEntry[]>([]);

    useEffect(() => {
        const keys = Object.keys(run.metrics).slice(0, 6);
        Promise.all(keys.map((k) => experimentTrackerRepository.metricHistory(root, backend, run.id, k, sqlitePath).then((h) => [k, h] as const)))
            .then((entries) => setHistories(Object.fromEntries(entries)))
            .catch(() => {});
        experimentTrackerRepository.artifacts(root, backend, run.id, sqlitePath).then(setArtifacts).catch(() => {});
    }, [root, backend, sqlitePath, run.id, run.metrics]);

    const allSteps = useMemo(() => {
        const s = new Set<number>();
        Object.values(histories).forEach((h) => h.points.forEach((p) => s.add(p.step)));
        return [...s].sort((a, b) => a - b);
    }, [histories]);

    const series = useMemo(
        () =>
            Object.entries(histories)
                .filter(([, h]) => h.points.length > 0)
                .map(([key, h]) => {
                    const byStep = new Map(h.points.map((p) => [p.step, p.value]));
                    return { name: key, values: allSteps.map((s) => byStep.get(s) ?? NaN) };
                }),
        [histories, allSteps],
    );

    return (
        <div
            style={{
                position: 'absolute',
                inset: 0,
                background: 'rgba(0,0,0,0.4)',
                display: 'flex',
                justifyContent: 'flex-end',
                zIndex: 10,
            }}
            onClick={onClose}
        >
            <div
                style={{ width: 420, background: 'var(--color-surface)', height: '100%', overflowY: 'auto', padding: 16, fontSize: 12 }}
                onClick={(e) => e.stopPropagation()}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{run.name}</div>
                    <button type="button" className="settings-button" onClick={onClose}>
                        Close
                    </button>
                </div>
                <div style={{ opacity: 0.6, marginBottom: 12 }}>
                    {run.status} · {run.id}
                </div>

                {series.length > 0 && (
                    <div style={{ marginBottom: 16 }}>
                        <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Curves</div>
                        <LineChart x={allSteps} series={series} width={388} height={180} />
                    </div>
                )}

                <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Params</div>
                <table style={{ width: '100%', marginBottom: 16, borderCollapse: 'collapse' }}>
                    <tbody>
                        {Object.entries(run.params).map(([k, v]) => (
                            <tr key={k} style={{ borderTop: '1px solid var(--color-border)' }}>
                                <td style={{ padding: '3px 0', opacity: 0.7 }}>{k}</td>
                                <td style={{ padding: '3px 0', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{v}</td>
                            </tr>
                        ))}
                        {Object.keys(run.params).length === 0 && (
                            <tr>
                                <td style={{ opacity: 0.5 }}>No params recorded.</td>
                            </tr>
                        )}
                    </tbody>
                </table>

                <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Metrics</div>
                <table style={{ width: '100%', marginBottom: 16, borderCollapse: 'collapse' }}>
                    <tbody>
                        {Object.entries(run.metrics).map(([k, v]) => (
                            <tr key={k} style={{ borderTop: '1px solid var(--color-border)' }}>
                                <td style={{ padding: '3px 0', opacity: 0.7 }}>{k}</td>
                                <td style={{ padding: '3px 0', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{v.toFixed(4)}</td>
                            </tr>
                        ))}
                        {Object.keys(run.metrics).length === 0 && (
                            <tr>
                                <td style={{ opacity: 0.5 }}>No metrics recorded.</td>
                            </tr>
                        )}
                    </tbody>
                </table>

                {Object.keys(run.tags).length > 0 && (
                    <>
                        <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Tags</div>
                        <table style={{ width: '100%', marginBottom: 16, borderCollapse: 'collapse' }}>
                            <tbody>
                                {Object.entries(run.tags).map(([k, v]) => (
                                    <tr key={k} style={{ borderTop: '1px solid var(--color-border)' }}>
                                        <td style={{ padding: '3px 0', opacity: 0.7 }}>{k}</td>
                                        <td style={{ padding: '3px 0', textAlign: 'right', fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>{v}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </>
                )}

                <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Artifacts</div>
                {artifacts.length === 0 && <div style={{ opacity: 0.5 }}>No artifacts.</div>}
                {artifacts.map((a) => (
                    <div key={a.path} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0', fontFamily: 'var(--font-mono)' }}>
                        <span>{a.path}</span>
                        <span style={{ opacity: 0.6 }}>{a.isDir ? 'dir' : a.sizeBytes ? `${(a.sizeBytes / 1024).toFixed(1)} KB` : ''}</span>
                    </div>
                ))}
            </div>
        </div>
    );
};

export default RunDetailDrawer;
