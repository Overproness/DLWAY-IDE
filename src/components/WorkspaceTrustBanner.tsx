import React, { useEffect, useState } from 'react';
import { useStore } from '../store';
import { useWorkspaceTrust } from '../application/workspace/trust';

// Restricted mode (docs/mvs/decisions.md D-15): an untrusted folder's Python, scripts, kernels and pipeline
// schedules do not run. Rust enforces it; "Trust Folder" asks in Rust's own dialog.
const WorkspaceTrustBanner: React.FC = () => {
    const activeRoot = useStore(s => s.activeRoot);
    const { trusted, refusals, request } = useWorkspaceTrust(activeRoot);
    const [dismissed, setDismissed] = useState(false);

    // A new folder, or a refusal of its code, brings the banner back.
    useEffect(() => setDismissed(false), [activeRoot, refusals]);

    if (!activeRoot || trusted !== false || dismissed) return null;

    const trust = () => {
        void request().catch(() => {});
    };

    const name = useStore.getState().activeRootName || activeRoot;

    return (
        // In the page flow, above the workbench: laid over it, the banner hid the top of every view.
        <div style={{
            flexShrink: 0,
            background:'var(--vscode-inputValidation-warningBackground, #352a05)',
            borderBottom: '1px solid var(--vscode-inputValidation-warningBorder, #b89500)',
            padding: '6px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 12,
            gap: 12,
        }}>
            <span>
                <i className="codicon codicon-shield" style={{ fontFamily: 'codicon', fontStyle: 'normal', marginRight: 6 }} />
                Restricted mode — <b>{name}</b> is not trusted. Its Python, scripts and pipeline schedules do not run until you trust this folder.
            </span>
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                <button type="button" onClick={trust} style={trustBtn}>Trust Folder</button>
                <button type="button" onClick={() => setDismissed(true)} style={dismissBtn}>Dismiss</button>
            </div>
        </div>
    );
};

const trustBtn: React.CSSProperties = {
    background: 'var(--vscode-button-background)',
    color: 'var(--vscode-button-foreground)',
    border: 'none',
    borderRadius: 3,
    padding: '4px 10px',
    cursor: 'pointer',
    fontSize: 11,
};

const dismissBtn: React.CSSProperties = {
    ...trustBtn,
    background: 'transparent',
    // The button text colour is for the filled button; on a transparent one it was hard to read.
    color: 'var(--vscode-foreground)',
    border: '1px solid var(--vscode-panel-border)',
};

export default WorkspaceTrustBanner;
