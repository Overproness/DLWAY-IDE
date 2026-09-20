// Remote list (from `.dvc/config`, native fallback) + add/make-default —
// both go through `dvc remote add|default` jobs; we never touch credentials.

import React, { useState } from 'react';
import type { DvcRemote } from '../../../domain/modules/dvc';

export interface RemotesViewProps {
    remotes: DvcRemote[];
    onAdd: (name: string, url: string, asDefault: boolean) => void;
    onSetDefault: (name: string) => void;
    busy: boolean;
}

const RemotesView: React.FC<RemotesViewProps> = ({ remotes, onAdd, onSetDefault, busy }) => {
    const [name, setName] = useState('');
    const [url, setUrl] = useState('');
    const [asDefault, setAsDefault] = useState(false);

    return (
        <div style={{ padding: 12, fontSize: 12 }}>
            {remotes.map((r) => (
                <div key={r.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--color-border)' }}>
                    <span style={{ fontWeight: 600 }}>{r.name}</span>
                    <span style={{ opacity: 0.6, fontFamily: 'var(--font-mono)', fontSize: 11, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.url}
                    </span>
                    {r.default ? (
                        <span style={{ color: '#4ade80', fontSize: 10 }}>default</span>
                    ) : (
                        <button type="button" className="settings-button" disabled={busy} onClick={() => onSetDefault(r.name)}>
                            Make default
                        </button>
                    )}
                </div>
            ))}
            {remotes.length === 0 && <div style={{ opacity: 0.5, padding: '8px 0' }}>No remotes configured yet.</div>}
            <div style={{ display: 'flex', gap: 6, marginTop: 12, alignItems: 'center' }}>
                <input className="settings-input" style={{ width: 100, fontSize: 11 }} placeholder="name" value={name} onChange={(e) => setName(e.target.value)} />
                <input
                    className="settings-input"
                    style={{ flex: 1, fontSize: 11 }}
                    placeholder="url (s3://…, gdrive://…, ssh://…)"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                />
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, opacity: 0.7 }}>
                    <input type="checkbox" checked={asDefault} onChange={(e) => setAsDefault(e.target.checked)} /> default
                </label>
                <button
                    type="button"
                    className="settings-button success"
                    disabled={busy || !name.trim() || !url.trim()}
                    onClick={() => {
                        onAdd(name.trim(), url.trim(), asDefault);
                        setName('');
                        setUrl('');
                        setAsDefault(false);
                    }}
                >
                    + Remote
                </button>
            </div>
            <div style={{ opacity: 0.5, fontSize: 10, marginTop: 8 }}>
                Credentials are stored by DVC itself (in .dvc/config or your keyring) — never by this panel.
            </div>
        </div>
    );
};

export default RemotesView;
