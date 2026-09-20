// Add/edit connection profile dialog. MySQL is listed but disabled (see
// db_optimizer.rs module docs — a real sqlx-mysql/rand version conflict,
// not an oversight).

import React, { useState } from 'react';
import type { DbConn, DbTestResult } from '../../../domain/modules/dbOptimizer';

export interface ConnectionDialogProps {
    initial?: DbConn;
    onSave: (conn: DbConn, password?: string) => Promise<void>;
    onTest: (conn: DbConn, password?: string) => Promise<DbTestResult>;
    onClose: () => void;
}

function emptyConn(): DbConn {
    return { id: crypto.randomUUID(), engine: 'sqlite', label: '', host: '127.0.0.1', port: 5432, database: null, user: null, ssl: false, file: null };
}

const ConnectionDialog: React.FC<ConnectionDialogProps> = ({ initial, onSave, onTest, onClose }) => {
    const [conn, setConn] = useState<DbConn>(initial ?? emptyConn());
    const [password, setPassword] = useState('');
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<DbTestResult | null>(null);
    const [saving, setSaving] = useState(false);

    const update = (patch: Partial<DbConn>) => setConn((c) => ({ ...c, ...patch }));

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
                        Engine
                        <select className="settings-select" style={{ width: '100%' }} value={conn.engine} onChange={(e) => update({ engine: e.target.value as DbConn['engine'] })}>
                            <option value="sqlite">SQLite</option>
                            <option value="postgres">Postgres</option>
                            <option value="mysql" disabled>
                                MySQL (not supported in this build)
                            </option>
                        </select>
                    </label>

                    {conn.engine === 'sqlite' && (
                        <label style={{ gridColumn: '1 / -1' }}>
                            File path
                            <input className="settings-input" style={{ width: '100%' }} value={conn.file ?? ''} onChange={(e) => update({ file: e.target.value })} placeholder="/path/to/database.sqlite" />
                        </label>
                    )}

                    {conn.engine === 'postgres' && (
                        <>
                            <label>
                                Host
                                <input className="settings-input" style={{ width: '100%' }} value={conn.host ?? ''} onChange={(e) => update({ host: e.target.value })} />
                            </label>
                            <label>
                                Port
                                <input className="settings-input" style={{ width: '100%' }} type="number" value={conn.port ?? 5432} onChange={(e) => update({ port: Number(e.target.value) || 0 })} />
                            </label>
                            <label>
                                Database
                                <input className="settings-input" style={{ width: '100%' }} value={conn.database ?? ''} onChange={(e) => update({ database: e.target.value })} />
                            </label>
                            <label>
                                User
                                <input className="settings-input" style={{ width: '100%' }} value={conn.user ?? ''} onChange={(e) => update({ user: e.target.value })} />
                            </label>
                            <label style={{ gridColumn: '1 / -1' }}>
                                Password
                                <input
                                    className="settings-input"
                                    style={{ width: '100%' }}
                                    type="password"
                                    placeholder={initial ? '•••• leave blank to keep existing' : ''}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                />
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <input type="checkbox" checked={conn.ssl} onChange={(e) => update({ ssl: e.target.checked })} />
                                Require SSL
                            </label>
                        </>
                    )}
                </div>

                <div style={{ fontSize: 10, opacity: 0.6, marginTop: 8 }}>
                    Passwords are stored in plaintext in <code>~/.dlway/modules/data/db-query-optimizer/connections.json</code>. Only <code>EXPLAIN</code> (never
                    executes) and a rolled-back <code>EXPLAIN ANALYZE</code> ever run against this connection — no other SQL is ever executed.
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
                    <button type="button" className="settings-button" disabled={testing} onClick={runTest}>
                        {testing ? 'Testing…' : 'Test connection'}
                    </button>
                    {testResult && (
                        <span style={{ fontSize: 11, color: testResult.ok ? 'var(--color-accent-green)' : 'var(--color-accent-red)' }}>
                            {testResult.ok
                                ? `OK${testResult.server_version ? ` · v${testResult.server_version}` : ''}${testResult.slow_source ? ` · slow-query source: ${testResult.slow_source}` : ''}`
                                : testResult.error}
                        </span>
                    )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                    <button type="button" className="settings-button" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="button" className="settings-button success" disabled={saving || !conn.label} onClick={save}>
                        {saving ? 'Saving…' : 'Save'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ConnectionDialog;
