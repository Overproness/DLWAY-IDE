// Minimal URL prompt for the optional axe-core runtime audit (see plan
// §3 "Runtime audit ▾: URL input → axe job").

import React, { useState } from 'react';

export interface RuntimeAuditDialogProps {
    onRun: (url: string) => void;
    onClose: () => void;
}

const RuntimeAuditDialog: React.FC<RuntimeAuditDialogProps> = ({ onRun, onClose }) => {
    const [url, setUrl] = useState('http://localhost:5173');

    return (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 20 }} onClick={onClose}>
            <div className="settings-card" style={{ width: 380, padding: 16, background: 'var(--color-surface)' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>Runtime axe-core audit</div>
                <div style={{ fontSize: 11, opacity: 0.7, marginBottom: 10 }}>
                    Runs <code>npx @axe-core/cli</code> against a live URL and merges violations into the findings list, labeled "runtime".
                </div>
                <label style={{ fontSize: 11, display: 'block', marginBottom: 12 }}>
                    URL
                    <input className="settings-input" style={{ width: '100%' }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:5173" />
                </label>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="settings-button" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="button" className="settings-button success" disabled={!url.trim()} onClick={() => onRun(url.trim())}>
                        Run
                    </button>
                </div>
            </div>
        </div>
    );
};

export default RuntimeAuditDialog;
