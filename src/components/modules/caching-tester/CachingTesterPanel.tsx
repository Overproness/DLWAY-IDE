// Caching Strategy Tester panel — Redis/Memcached live dashboard, keyspace
// explorer, strategy benchmarks, and a guarded raw console. See
// catalog/plans/11-caching-tester.md.

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { cachingTesterRepository } from '../../../infrastructure/modules/cachingTester';
import type { CacheConn, CacheStats, TestResult } from '../../../domain/modules/cachingTester';
import { formatPct, pushSample } from '../../../application/modules/cachingTester/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import ConnectionDialog from './ConnectionDialog';
import CacheDashboard from './CacheDashboard';
import KeyspaceExplorer from './KeyspaceExplorer';
import StrategyTester from './StrategyTester';
import RawConsole from './RawConsole';

type ViewId = 'dashboard' | 'keyspace' | 'strategy' | 'raw';

const SAMPLE_INTERVAL_MS = 2000;

const CachingTesterPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'caching-tester';

    const [profiles, setProfiles] = useState<CacheConn[]>([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [connected, setConnected] = useState(false);
    const [connecting, setConnecting] = useState(false);
    const [samples, setSamples] = useState<CacheStats[]>([]);
    const [view, setView] = useState<ViewId>('dashboard');
    const [error, setError] = useState<string | null>(null);
    const [showDialog, setShowDialog] = useState(false);
    const [editingConn, setEditingConn] = useState<CacheConn | undefined>(undefined);

    const selected = profiles.find((p) => p.id === selectedId) ?? null;

    const refreshProfiles = useCallback(async () => {
        try {
            const list = await cachingTesterRepository.connList();
            setProfiles(list);
            if (!selectedId && list.length > 0) setSelectedId(list[0].id);
        } catch (e) {
            setError(String(e));
        }
    }, [selectedId]);

    useEffect(() => {
        if (open) void refreshProfiles();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    useEffect(() => {
        if (!open) return;
        let unsub: (() => void) | undefined;
        cachingTesterRepository.onStatsSample((e) => {
            if (e.conn_id !== selectedId) return;
            if (e.stats) setSamples((prev) => pushSample(prev, e.stats!, 150));
            if (e.error) setError(e.error);
        }).then((u) => { unsub = u; });
        return () => unsub?.();
    }, [open, selectedId]);

    const disconnectCurrent = useCallback(async () => {
        if (!selectedId || !connected) return;
        try {
            await cachingTesterRepository.sampleStop(selectedId);
            await cachingTesterRepository.disconnect(selectedId);
        } catch {
            // best-effort — panel is switching connections or closing
        }
        setConnected(false);
        setSamples([]);
    }, [selectedId, connected]);

    const connectSelected = useCallback(async () => {
        if (!selectedId) return;
        setConnecting(true);
        setError(null);
        try {
            await cachingTesterRepository.connect(selectedId);
            await cachingTesterRepository.sampleStart(selectedId, SAMPLE_INTERVAL_MS);
            setConnected(true);
        } catch (e) {
            setError(String(e));
        } finally {
            setConnecting(false);
        }
    }, [selectedId]);

    useEffect(() => {
        return () => {
            void disconnectCurrent();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const onSelectConn = async (id: string) => {
        await disconnectCurrent();
        setSelectedId(id);
    };

    const saveConn = async (conn: CacheConn, password?: string) => {
        await cachingTesterRepository.connSave(conn, password);
        await refreshProfiles();
        setSelectedId(conn.id);
    };

    const testConn = async (conn: CacheConn, password?: string): Promise<TestResult> => cachingTesterRepository.test(conn, password);

    const deleteSelected = async () => {
        if (!selected) return;
        await disconnectCurrent();
        await cachingTesterRepository.connDelete(selected.id);
        setSelectedId(null);
        await refreshProfiles();
    };

    const latest = samples[samples.length - 1] ?? null;
    const status = selected
        ? `${selected.kind}@${selected.host}:${selected.port}${connected && latest ? ` · hit ${formatPct(latest.hit_ratio)} · ${(latest.mem_used / (1024 * 1024)).toFixed(0)}MB` : connected ? ' · connected' : ' · disconnected'}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId="caching-tester"
            title="Caching Tester"
            codicon="database"
            status={status}
            actions={
                <>
                    {profiles.length > 0 && (
                        <select className="settings-select" value={selectedId ?? ''} onChange={(e) => void onSelectConn(e.target.value)}>
                            {profiles.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.label || `${p.host}:${p.port}`}
                                </option>
                            ))}
                        </select>
                    )}
                    {selected && !connected && (
                        <button type="button" className="settings-button success" disabled={connecting} onClick={connectSelected}>
                            {connecting ? 'Connecting…' : 'Connect'}
                        </button>
                    )}
                    {selected && connected && (
                        <button type="button" className="settings-button" onClick={disconnectCurrent}>
                            Disconnect
                        </button>
                    )}
                    <button
                        type="button"
                        className="settings-button"
                        onClick={() => {
                            setEditingConn(undefined);
                            setShowDialog(true);
                        }}
                    >
                        + Conn
                    </button>
                    {selected && (
                        <button
                            type="button"
                            className="settings-button"
                            onClick={() => {
                                setEditingConn(selected);
                                setShowDialog(true);
                            }}
                        >
                            Edit
                        </button>
                    )}
                    {selected && (
                        <button type="button" className="settings-button danger" onClick={deleteSelected}>
                            Delete
                        </button>
                    )}
                    {selected && connected && (
                        <PanelTabs
                            tabs={[
                                { id: 'dashboard', label: 'Dashboard' },
                                { id: 'keyspace', label: 'Keyspace' },
                                { id: 'strategy', label: 'Strategy Tester' },
                                { id: 'raw', label: 'Raw' },
                            ]}
                            active={view}
                            onChange={(id) => setView(id as ViewId)}
                        />
                    )}
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="database" message="Open a folder to use Caching Tester." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && profiles.length === 0 && (
                <PanelEmptyState
                    codicon="database"
                    message="No cache connections configured yet."
                    action={{ label: 'Add connection', onClick: () => setShowDialog(true) }}
                />
            )}
            {activeRoot && profiles.length > 0 && !selected && <PanelEmptyState codicon="database" message="Select a connection." />}
            {activeRoot && selected && !connected && (
                <PanelEmptyState codicon="database" message={`Not connected to ${selected.label || selected.host}. Click Connect to start the live dashboard.`} />
            )}
            {activeRoot && selected && connected && (
                <div style={{ height: '100%', overflow: 'hidden' }}>
                    {view === 'dashboard' && <CacheDashboard samples={samples} />}
                    {view === 'keyspace' && <KeyspaceExplorer conn={selected} />}
                    {view === 'strategy' && <StrategyTester connId={selected.id} root={activeRoot} />}
                    {view === 'raw' && selected.kind === 'redis' && <RawConsole connId={selected.id} />}
                    {view === 'raw' && selected.kind !== 'redis' && (
                        <div style={{ padding: 16, fontSize: 11, opacity: 0.6 }}>The Raw console is only available for Redis connections.</div>
                    )}
                </div>
            )}
            {showDialog && <ConnectionDialog initial={editingConn} onSave={saveConn} onTest={testConn} onClose={() => setShowDialog(false)} />}
        </ModulePanelShell>
    );
};

export default CachingTesterPanel;
