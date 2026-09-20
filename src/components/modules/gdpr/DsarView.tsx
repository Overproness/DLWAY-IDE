// DSAR (Data Subject Access Request) helper: access/erasure/portability
// checklists plus a per-category "where is this data" location report —
// proof-of-work for responding to a real request (see plan §3 "DSAR:
// erasure/access checklist + per-category data location report").

import React, { useState } from 'react';
import { gdprRepository } from '../../../infrastructure/modules/gdpr';
import type { PiiLocation } from '../../../domain/modules/gdpr';
import { useStore } from '../../../store';

export interface DsarViewProps {
    root: string;
    categories: string[];
}

const CHECKLISTS: Record<string, string[]> = {
    Access: [
        'Identify every system/table/file containing this person’s data.',
        'Export the data in a common, human-readable format.',
        'Verify the requester’s identity before releasing anything.',
        'Respond within one month (Art. 12(3)).',
    ],
    Erasure: [
        'Delete or irreversibly anonymize the data in primary systems.',
        'Purge it from backups per your retention policy (or document why not yet).',
        'Notify third-party recipients who received the data (Art. 19).',
        'Confirm no legal obligation requires retaining it instead.',
    ],
    Portability: [
        'Provide the data in a structured, commonly-used, machine-readable format (e.g. JSON/CSV).',
        'Ensure the export contains only this person’s data, not other users’.',
        'Offer direct transfer to another controller where technically feasible.',
    ],
};

const DsarView: React.FC<DsarViewProps> = ({ root, categories }) => {
    const openFile = useStore((s) => s.openFile);
    const [checked, setChecked] = useState<Set<string>>(new Set());
    const [category, setCategory] = useState('');
    const [locations, setLocations] = useState<PiiLocation[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    const toggle = (key: string) =>
        setChecked((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });

    const runWhere = () => {
        if (!category.trim()) return;
        setError(null);
        gdprRepository
            .where(root, category.trim())
            .then(setLocations)
            .catch((e) => setError(String(e)));
    };

    return (
        <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
                <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Data location report</div>
                <div style={{ display: 'flex', gap: 6 }}>
                    <input className="settings-input" style={{ flex: 1, fontSize: 11 }} list="gdpr-categories" placeholder="Data category (e.g. email)" value={category} onChange={(e) => setCategory(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && runWhere()} />
                    <datalist id="gdpr-categories">
                        {categories.map((c) => (
                            <option key={c} value={c} />
                        ))}
                    </datalist>
                    <button type="button" className="settings-button" onClick={runWhere}>
                        Find
                    </button>
                </div>
                {error && <div style={{ fontSize: 10, color: 'var(--color-accent-red, #f87171)', marginTop: 4 }}>{error}</div>}
                {locations && (
                    <div style={{ marginTop: 6, border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                        {locations.length === 0 && <div style={{ padding: 8, fontSize: 11, opacity: 0.6 }}>No locations found for that category.</div>}
                        {locations.map((loc, i) => (
                            <div
                                key={`${loc.file}:${loc.line}:${i}`}
                                style={{ padding: '6px 8px', fontSize: 11, fontFamily: 'var(--font-mono)', borderTop: i > 0 ? '1px solid var(--color-border)' : undefined, cursor: 'pointer' }}
                                onClick={() => openFile(loc.file).then(() => setTimeout(() => window.dispatchEvent(new CustomEvent('editor:jump-to-line', { detail: { path: loc.file, line: loc.line, column: 1 } })), 100))}
                            >
                                {loc.file}:{loc.line} <span style={{ opacity: 0.5 }}>({loc.context})</span>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {Object.entries(CHECKLISTS).map(([title, items]) => (
                <div key={title}>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>{title} checklist</div>
                    {items.map((item) => {
                        const key = `${title}:${item}`;
                        return (
                            <label key={key} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 11, padding: '3px 0', cursor: 'pointer' }}>
                                <input type="checkbox" checked={checked.has(key)} onChange={() => toggle(key)} style={{ marginTop: 2 }} />
                                <span style={{ opacity: checked.has(key) ? 0.5 : 1, textDecoration: checked.has(key) ? 'line-through' : undefined }}>{item}</span>
                            </label>
                        );
                    })}
                </div>
            ))}
        </div>
    );
};

export default DsarView;
