// Install/init guidance banner — shown above the tab content (which still
// renders from the native fallback parser regardless of dvc/init state).

import React from 'react';
import type { DvcStatus } from '../../../domain/modules/dvc';

export interface SetupViewProps {
    status: DvcStatus;
    onInit: () => void;
    busy: boolean;
}

const bannerStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 12px',
    fontSize: 12,
    background: 'rgba(251,191,36,0.1)',
    borderBottom: '1px solid rgba(251,191,36,0.3)',
    flexShrink: 0,
};

const SetupView: React.FC<SetupViewProps> = ({ status, onInit, busy }) => {
    if (!status.installed) {
        return (
            <div style={bannerStyle}>
                <span>
                    <strong>dvc isn't installed.</strong> Install it with <code>pip install dvc[all]</code> to track datasets, push/pull, and run
                    the pipeline from this panel. Existing .dvc/dvc.yaml files below still render read-only without it.
                </span>
            </div>
        );
    }
    if (!status.initialized) {
        return (
            <div style={bannerStyle}>
                <span style={{ flex: 1 }}>This workspace isn't a DVC repo yet{status.version ? ` (dvc ${status.version})` : ''}.</span>
                <button type="button" className="settings-button success" disabled={busy} onClick={onInit}>
                    {busy ? 'Running…' : 'dvc init'}
                </button>
            </div>
        );
    }
    return null;
};

export default SetupView;
