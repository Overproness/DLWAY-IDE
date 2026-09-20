// Strategy tester: define a workload, run it against the isolated test
// keyspace (db 15 for Redis / a dlwaytest: prefix for Memcached), and
// compare against previous runs (e.g. TTL 60s vs 300s).

import React, { useEffect, useMemo, useState } from 'react';
import type { BenchResult, Workload } from '../../../domain/modules/cachingTester';
import { cachingTesterRepository } from '../../../infrastructure/modules/cachingTester';
import { diffBenchResults, formatLatencyMs, formatOpsPerSec, formatPct } from '../../../application/modules/cachingTester/service';

export interface StrategyTesterProps {
    connId: string;
    root: string;
}

function defaultWorkload(): Workload {
    return { keys: 10_000, value_bytes: 1024, read_pct: 90, ttl_secs: 300, concurrency: 16, duration_secs: 10, hot_key_pct: null };
}

const StrategyTester: React.FC<StrategyTesterProps> = ({ connId, root }) => {
    const [workload, setWorkload] = useState<Workload>(defaultWorkload());
    const [running, setRunning] = useState(false);
    const [progress, setProgress] = useState<{ done_secs: number; total_secs: number; ops_so_far: number } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [history, setHistory] = useState<BenchResult[]>([]);
    const [compareA, setCompareA] = useState(0);
    const [compareB, setCompareB] = useState(0);

    const refreshHistory = async () => {
        try {
            setHistory(await cachingTesterRepository.benchHistory(root));
        } catch (e) {
            setError(String(e));
        }
    };

    useEffect(() => {
        void refreshHistory();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [root]);

    useEffect(() => {
        let unsubProgress: (() => void) | undefined;
        let unsubDone: (() => void) | undefined;
        cachingTesterRepository.onBenchProgress((e) => {
            if (e.conn_id !== connId) return;
            setProgress({ done_secs: e.done_secs, total_secs: e.total_secs, ops_so_far: e.ops_so_far });
        }).then((u) => { unsubProgress = u; });
        cachingTesterRepository.onBenchDone((e) => {
            if (e.conn_id !== connId) return;
            setRunning(false);
            setProgress(null);
            if (e.error) setError(e.error);
            else void refreshHistory();
        }).then((u) => { unsubDone = u; });
        return () => {
            unsubProgress?.();
            unsubDone?.();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [connId]);

    const run = async () => {
        setRunning(true);
        setError(null);
        setProgress({ done_secs: 0, total_secs: workload.duration_secs, ops_so_far: 0 });
        try {
            await cachingTesterRepository.bench(connId, root, workload);
        } catch (e) {
            setError(String(e));
            setRunning(false);
        }
    };

    const latest = history[history.length - 1] ?? null;
    const diff = useMemo(() => {
        const a = history[compareA];
        const b = history[compareB];
        return a && b ? diffBenchResults(a, b) : null;
    }, [history, compareA, compareB]);

    return (
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16, height: '100%', overflowY: 'auto' }}>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11 }}>
                <label>
                    Keys
                    <input className="settings-input" style={{ width: 90, display: 'block' }} type="number" value={workload.keys} onChange={(e) => setWorkload((w) => ({ ...w, keys: Number(e.target.value) || 0 }))} />
                </label>
                <label>
                    Value bytes
                    <input className="settings-input" style={{ width: 90, display: 'block' }} type="number" value={workload.value_bytes} onChange={(e) => setWorkload((w) => ({ ...w, value_bytes: Number(e.target.value) || 0 }))} />
                </label>
                <label>
                    Read % (rest is write)
                    <input className="settings-input" style={{ width: 90, display: 'block' }} type="number" min={0} max={100} value={workload.read_pct} onChange={(e) => setWorkload((w) => ({ ...w, read_pct: Number(e.target.value) || 0 }))} />
                </label>
                <label>
                    TTL (s)
                    <input className="settings-input" style={{ width: 90, display: 'block' }} type="number" value={workload.ttl_secs} onChange={(e) => setWorkload((w) => ({ ...w, ttl_secs: Number(e.target.value) || 0 }))} />
                </label>
                <label>
                    Concurrency
                    <input className="settings-input" style={{ width: 90, display: 'block' }} type="number" value={workload.concurrency} onChange={(e) => setWorkload((w) => ({ ...w, concurrency: Number(e.target.value) || 0 }))} />
                </label>
                <label>
                    Duration (s)
                    <input className="settings-input" style={{ width: 90, display: 'block' }} type="number" value={workload.duration_secs} onChange={(e) => setWorkload((w) => ({ ...w, duration_secs: Number(e.target.value) || 0 }))} />
                </label>
                <label>
                    Hot key % (optional)
                    <input
                        className="settings-input"
                        style={{ width: 90, display: 'block' }}
                        type="number"
                        min={0}
                        max={100}
                        value={workload.hot_key_pct ?? ''}
                        onChange={(e) => setWorkload((w) => ({ ...w, hot_key_pct: e.target.value === '' ? null : Number(e.target.value) }))}
                    />
                </label>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button type="button" className="settings-button success" disabled={running} onClick={run}>
                    {running ? 'Running…' : 'Run'}
                </button>
                {running && progress && (
                    <span style={{ fontSize: 11 }}>
                        {progress.done_secs}/{progress.total_secs}s · {formatOpsPerSec(progress.ops_so_far / Math.max(1, progress.done_secs))}
                    </span>
                )}
            </div>
            {error && <div style={{ color: 'var(--color-accent-red)', fontSize: 11 }}>{error}</div>}

            {latest && !running && (
                <div className="settings-card" style={{ padding: 10, fontSize: 12 }}>
                    hit {formatPct(latest.hit_ratio)} · p95 {formatLatencyMs(latest.p95)} · ops/s {formatOpsPerSec(latest.ops_per_sec)} · evictions{' '}
                    {latest.evictions}
                </div>
            )}

            {history.length >= 2 && (
                <div>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Compare runs</div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                        <select className="settings-select" value={compareA} onChange={(e) => setCompareA(Number(e.target.value))}>
                            {history.map((h, i) => (
                                <option key={i} value={i}>
                                    #{i + 1} · ttl {h.workload.ttl_secs}s · {new Date(h.started_at).toLocaleTimeString()}
                                </option>
                            ))}
                        </select>
                        <span>→</span>
                        <select className="settings-select" value={compareB} onChange={(e) => setCompareB(Number(e.target.value))}>
                            {history.map((h, i) => (
                                <option key={i} value={i}>
                                    #{i + 1} · ttl {h.workload.ttl_secs}s · {new Date(h.started_at).toLocaleTimeString()}
                                </option>
                            ))}
                        </select>
                    </div>
                    {diff && (
                        <div style={{ fontSize: 11, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                            <span>Δ hit ratio {diff.hitRatioDelta >= 0 ? '+' : ''}{formatPct(diff.hitRatioDelta)}</span>
                            <span>Δ ops/s {diff.opsPerSecDelta >= 0 ? '+' : ''}{diff.opsPerSecDelta.toFixed(0)}</span>
                            <span>Δ p95 {diff.p95Delta >= 0 ? '+' : ''}{formatLatencyMs(diff.p95Delta)}</span>
                            <span>Δ evictions {diff.evictionsDelta >= 0 ? '+' : ''}{diff.evictionsDelta}</span>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default StrategyTester;
