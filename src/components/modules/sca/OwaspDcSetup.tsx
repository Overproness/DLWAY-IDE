// Engine status strip: OSV (native, always available) vs OWASP
// Dependency-Check (optional, requires Java + the CLI already on PATH —
// this app doesn't automate the download; see sca_owasp_dc.rs's doc
// comment for why). See plan §3 "engine: ● OSV (native)   ○ OWASP DC
// (Java) [not installed — Set up]".

import React from 'react';
import type { DcStatus } from '../../../domain/modules/sca';

export interface OwaspDcSetupProps {
    status: DcStatus | null;
    onRunDc: () => void;
    busy: boolean;
}

const OwaspDcSetup: React.FC<OwaspDcSetupProps> = ({ status, onRunDc, busy }) => {
    if (!status) return null;

    return (
        <div style={{ padding: '8px 10px', fontSize: 11, borderBottom: '1px solid var(--color-border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span>● OSV (native, default)</span>
                <span style={{ opacity: 0.7 }}>
                    {status.dc_available ? '●' : '○'} OWASP Dependency-Check {status.java_available ? `(Java: ${status.java_version ?? 'detected'})` : '(Java not found)'}
                </span>
                {status.dc_available && (
                    <button type="button" className="settings-button" disabled={busy} onClick={onRunDc}>
                        {busy ? 'Running…' : 'Run OWASP Dependency-Check'}
                    </button>
                )}
            </div>
            {!status.dc_available && (
                <div style={{ opacity: 0.6, marginTop: 4 }}>
                    {status.java_available
                        ? "Java found, but the dependency-check CLI isn't on PATH. Install it from the official GitHub releases to enable this deeper engine — the native OSV scan above already works fully without it."
                        : 'Install a JRE and the dependency-check CLI to enable this deeper engine. The native OSV scan above works fully without it.'}
                </div>
            )}
        </div>
    );
};

export default OwaspDcSetup;
