// Licenses tab: inventory from node_modules package.json metadata, with
// copyleft licenses flagged (see plan §3 "LICENSES: MIT 210 · Apache 40 ·
// GPL 3 ⚠ · unknown 12").

import React from 'react';
import type { LicenseInventory } from '../../../domain/modules/sca';
import { isCopyleftLicense } from '../../../application/modules/sca/service';

export interface LicensesViewProps {
    inventory: LicenseInventory | null;
}

const LicensesView: React.FC<LicensesViewProps> = ({ inventory }) => {
    if (!inventory || Object.keys(inventory.counts).length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No license data found (requires a node_modules directory).</div>;
    }

    const entries = Object.entries(inventory.counts).sort((a, b) => b[1] - a[1]);

    return (
        <div style={{ padding: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {entries.map(([license, count]) => {
                    const copyleft = isCopyleftLicense(license);
                    return (
                        <div
                            key={license}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                padding: '6px 10px',
                                border: `1px solid ${copyleft ? 'var(--color-accent-red, #f87171)' : 'var(--color-border)'}`,
                                borderRadius: 6,
                                fontSize: 11,
                            }}
                        >
                            <span style={{ fontWeight: 600 }}>{license}</span>
                            <span style={{ opacity: 0.6 }}>{count}</span>
                            {copyleft && <span aria-hidden="true">⚠</span>}
                        </div>
                    );
                })}
            </div>
            {inventory.copyleft.length > 0 && (
                <div style={{ marginTop: 12, fontSize: 11, opacity: 0.7 }}>
                    Copyleft licenses present: {inventory.copyleft.join(', ')} — verify compatibility with your project's license.
                </div>
            )}
        </div>
    );
};

export default LicensesView;
