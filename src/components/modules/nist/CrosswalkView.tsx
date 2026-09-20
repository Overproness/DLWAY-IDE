// Crosswalk tab: bidirectional CSF ↔ 800-53 pivot — enter or click either
// side's control id to see what it maps to on the other framework (see
// plan §3 "CROSSWALK: PR.DS-01 ↔ SC-28, SC-13, MP-4 … (click either side
// to pivot)").

import React, { useState } from 'react';
import { nistRepository } from '../../../infrastructure/modules/nist';
import type { CrosswalkResult } from '../../../domain/modules/nist';

export interface CrosswalkViewProps {
    knownCsfIds: string[];
    knownControlIds: string[];
}

const CrosswalkView: React.FC<CrosswalkViewProps> = ({ knownCsfIds, knownControlIds }) => {
    const [query, setQuery] = useState('');
    const [result, setResult] = useState<CrosswalkResult | null>(null);
    const [error, setError] = useState<string | null>(null);

    const pivot = (id: string) => {
        setQuery(id);
        setError(null);
        nistRepository
            .crosswalk(id)
            .then((r) => {
                if (r.csf.length === 0 && r.nist.length === 0) {
                    setError(`No mapped control found for "${id}".`);
                    setResult(null);
                } else {
                    setResult(r);
                }
            })
            .catch((e) => setError(String(e)));
    };

    return (
        <div style={{ padding: 8 }}>
            <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
                <input
                    className="settings-input"
                    style={{ flex: 1, fontSize: 11 }}
                    list="nist-crosswalk-ids"
                    placeholder="CSF subcategory or 800-53 control id (e.g. PR.DS-01 or SC-28)"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && pivot(query)}
                />
                <datalist id="nist-crosswalk-ids">
                    {[...knownCsfIds, ...knownControlIds].map((id) => (
                        <option key={id} value={id} />
                    ))}
                </datalist>
                <button type="button" className="settings-button" onClick={() => pivot(query)}>
                    Pivot
                </button>
            </div>

            {error && <div style={{ fontSize: 11, color: 'var(--color-accent-red, #f87171)', marginBottom: 8 }}>{error}</div>}

            {result && (
                <div style={{ display: 'flex', gap: 16 }}>
                    <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>CSF 2.0</div>
                        {result.csf.length === 0 && <div style={{ fontSize: 11, opacity: 0.5 }}>No mapped CSF subcategory in this dataset.</div>}
                        {result.csf.map((id) => (
                            <button key={id} type="button" className="settings-button" style={{ fontSize: 10, display: 'block', marginBottom: 4 }} onClick={() => pivot(id)}>
                                {id}
                            </button>
                        ))}
                    </div>
                    <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>SP 800-53 Rev.5</div>
                        {result.nist.length === 0 && <div style={{ fontSize: 11, opacity: 0.5 }}>No mapped 800-53 control in this dataset.</div>}
                        {result.nist.map((id) => (
                            <button key={id} type="button" className="settings-button" style={{ fontSize: 10, display: 'block', marginBottom: 4 }} onClick={() => pivot(id)}>
                                {id}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};

export default CrosswalkView;
