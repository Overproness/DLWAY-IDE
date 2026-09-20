// Best-practice checklist shown alongside Generate — informational (not
// wired to any live account; this module never calls a CDN's API).

import React, { useState } from 'react';

interface ChecklistItem {
    id: string;
    label: string;
    rationale: string;
}

const CHECKLIST: ChecklistItem[] = [
    { id: 'brotli', label: 'Enable Brotli compression', rationale: 'Smaller than gzip for text assets; pair with Vary: Accept-Encoding.' },
    { id: 'early-hints', label: 'Enable Early Hints (103)', rationale: 'Lets the browser start fetching critical assets before the full response.' },
    { id: 'tiered-cache', label: 'Enable Tiered Cache', rationale: 'Reduces origin load by routing edge misses through a regional cache tier.' },
    { id: 'min-tls', label: 'Set minimum TLS to 1.2+', rationale: 'Drops legacy handshakes without breaking modern clients.' },
];

const SettingsChecklist: React.FC = () => {
    const [checked, setChecked] = useState<Set<string>>(new Set());

    const toggle = (id: string) =>
        setChecked((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });

    return (
        <div style={{ width: 220, borderLeft: '1px solid var(--color-border)', padding: 12, fontSize: 11, overflowY: 'auto' }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Best practices</div>
            {CHECKLIST.map((item) => (
                <label key={item.id} style={{ display: 'block', marginBottom: 10, cursor: 'pointer' }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                        <input type="checkbox" checked={checked.has(item.id)} onChange={() => toggle(item.id)} style={{ marginTop: 2 }} />
                        <span>{item.label}</span>
                    </div>
                    <div style={{ opacity: 0.6, marginLeft: 20, marginTop: 2 }}>{item.rationale}</div>
                </label>
            ))}
        </div>
    );
};

export default SettingsChecklist;
