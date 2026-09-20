// Add/edit connection profile dialog — test-connection button surfaces a
// green/red result before the user commits to saving.

import React, { useState } from 'react';
import type { CacheConn, TestResult } from '../../../domain/modules/cachingTester';

export interface ConnectionDialogProps {
    initial?: CacheConn;
    onSave: (conn: CacheConn, password?: string) => Promise<void>;
    onTest: (conn: CacheConn, password?: string) => Promise<TestResult>;
    onClose: () => void;
}

function emptyConn(): CacheConn {
    return {
        id: crypto.randomUUID(),
        kind: 'redis',
        label: '',
        host: '127.0.0.1',
        port: 6379,
        db: null,
        tls: false,
        accept_invalid_certs: false,
        username: null,
        allow_writes: false,
    };
}

const ConnectionDialog: React.FC<ConnectionDialogProps> = ({ initial, onSave, onTest, onClose }) => {
    const [conn, setConn] = useState<CacheConn>(initial ?? emptyConn());
    const [password, setPassword] = useState('');
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<TestResult | null>(null);
    const [saving, setSaving] = useState(false);

    const update = (patch: Partial<CacheConn>) => setConn((c) => ({ ...c, ...patch }));

    const runTest = async () => {
        setTesting(true);
        setTestResult(null);
        try {
            setTestResult(await onTest(conn, password || undefined));
        } finally {
            setTesting(false);
        }
    };

    const save = async () => {
        setSaving(true);
        try {
            await onSave(conn, password || undefined);
            onClose();
        } finally {
            setSaving(false);
        }
    };

    return (
        <div
            style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 20 }}
            onClick={onClose}
        >
            <div className="settings-card" style={{ width: 460, padding: 16, background: 'var(--color-surface)' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 12 }}>{initial ? 'Edit connection' : 'Add connection'}</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 11 }}>
                    <label style={{ gridColumn: '1 / -1' }}>
                        Label
                        <input className="settings-input" style={{ width: '100%' }} value={conn.label} onChange={(e) => update({ label: e.target.value })} />
                    </label>
                    <label>
                        Kind
                        <select className="settings-select" style={{ width: '100%' }} value={conn.kind} onChange={(e) => update({ kind: e.target.value as CacheConn['kind'] })}>
                            <option value="redis">Redis</option>
                            <option value="memcached">Memcached</option>
                        </select>
                    </label>
                    <label>
                        Port
                        <input
                            className="settings-input"
                            style={{ width: '100%' }}
                            type="number"
                            value={conn.port}
                            onChange={(e) => update({ port: Number(e.target.value) || 0 })}
                        />
                    </label>
                    <label style={{ gridColumn: '1 / -1' }}>
                        Host
                        <input className="settings-input" style={{ width: '100%' }} value={conn.host} onChange={(e) => update({ host: e.target.value })} />
                    </label>
                    {conn.kind === 'redis' && (
                        <>
                            <label>
                                Username (ACL, optional)
                                <input
                                    className="settings-input"
                                    style={{ width: '100%' }}
                                    value={conn.username ?? ''}
                                    onChange={(e) => update({ username: e.target.value || null })}
                                />
                            </label>
                            <label>
                                DB (optional)
                                <input
                                    className="settings-input"
                                    style={{ width: '100%' }}
                                    type="number"
                                    min={0}
                                    max={15}
                                    value={conn.db ?? ''}
                                    onChange={(e) => update({ db: e.target.value === '' ? null : Number(e.target.value) })}
                                />
                            </label>
                        </>
                    )}
                    <label style={{ gridColumn: '1 / -1' }}>
                        Password (stored plaintext locally — see warning below)
                        <input
                            className="settings-input"
                            style={{ width: '100%' }}
                            type="password"
                            placeholder={initial ? '•••• leave blank to keep existing' : ''}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                        />
                    </label>
                    {conn.kind === 'redis' && (
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <input type="checkbox" checked={conn.tls} onChange={(e) => update({ tls: e.target.checked })} />
                            TLS (rediss://)
                        </label>
                    )}
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input type="checkbox" checked={conn.allow_writes} onChange={(e) => update({ allow_writes: e.target.checked })} />
                        Allow deleting real keys ⚠
                    </label>
                </div>

                <div style={{ fontSize: 10, opacity: 0.6, marginTop: 8 }}>
                    Passwords are stored in plaintext in <code>~/.dlway/modules/data/caching-tester/connections.json</code>. Deletes and strategy
                    benchmarks are confined to a <code>dlwaytest:</code>-prefixed keyspace (Redis benches use db 15) unless "allow deleting real keys" is
                    checked.
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
                    <button type="button" className="settings-button" disabled={testing} onClick={runTest}>
                        {testing ? 'Testing…' : 'Test connection'}
                    </button>
                    {testResult && (
                        <span style={{ fontSize: 11, color: testResult.ok ? 'var(--color-accent-green)' : 'var(--color-accent-red)' }}>
                            {testResult.ok
                                ? `OK · ${testResult.latency_ms.toFixed(1)}ms${testResult.server_version ? ` · v${testResult.server_version}` : ''}`
                                : testResult.error}
                        </span>
                    )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                    <button type="button" className="settings-button" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="button" className="settings-button success" disabled={saving || !conn.label || !conn.host} onClick={save}>
                        {saving ? 'Saving…' : 'Save'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ConnectionDialog;
