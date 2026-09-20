// PII Map: category -> file/table locations, with a "where is X?" search
// box (see plan §3 "PII MAP: category → locations ... [where is X?]").

import React, { useMemo, useState } from 'react';
import type { PiiCategoryLocations } from '../../../domain/modules/gdpr';
import { useStore } from '../../../store';

export interface PiiMapViewProps {
    categories: PiiCategoryLocations[];
}

const PiiMapView: React.FC<PiiMapViewProps> = ({ categories }) => {
    const openFile = useStore((s) => s.openFile);
    const [search, setSearch] = useState('');
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        if (!q) return categories;
        return categories.filter((c) => c.category.toLowerCase().includes(q));
    }, [categories, search]);

    const toggle = (category: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(category)) next.delete(category);
            else next.add(category);
            return next;
        });

    const openAt = (file: string, line: number) => {
        openFile(file).then(() => {
            setTimeout(() => {
                window.dispatchEvent(new CustomEvent('editor:jump-to-line', { detail: { path: file, line, column: 1 } }));
            }, 100);
        });
    };

    if (categories.length === 0) {
        return <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>No PII discovered yet — run a scan first.</div>;
    }

    return (
        <div style={{ padding: 8 }}>
            <input
                className="settings-input"
                style={{ width: '100%', marginBottom: 8, fontSize: 11 }}
                placeholder="Where is… (search a data category)"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
            />
            {filtered.map((c) => {
                const isOpen = expanded.has(c.category);
                return (
                    <div key={c.category} style={{ marginBottom: 4, border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', cursor: 'pointer' }} onClick={() => toggle(c.category)}>
                            <i className={`codicon codicon-chevron-${isOpen ? 'down' : 'right'}`} style={{ fontSize: 12, opacity: 0.6 }} />
                            <span style={{ fontSize: 12, fontWeight: 600 }}>{c.category}</span>
                            {c.special && (
                                <span className="settings-badge" style={{ fontSize: 9, borderColor: 'var(--color-accent-red, #f87171)', color: 'var(--color-accent-red, #f87171)' }}>
                                    special category
                                </span>
                            )}
                            <span style={{ marginLeft: 'auto', fontSize: 11, opacity: 0.7 }}>
                                {c.locations.length} location{c.locations.length === 1 ? '' : 's'}
                            </span>
                        </div>
                        {isOpen && (
                            <div>
                                {c.locations.map((loc, i) => (
                                    <div
                                        key={`${loc.file}:${loc.line}:${i}`}
                                        style={{ display: 'flex', gap: 8, padding: '4px 10px 4px 30px', fontSize: 11, cursor: 'pointer', borderTop: '1px solid var(--color-border)' }}
                                        onClick={() => openAt(loc.file, loc.line)}
                                    >
                                        <span style={{ opacity: 0.5, textTransform: 'uppercase', fontSize: 9, flexShrink: 0 }}>{loc.context}</span>
                                        <span style={{ fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {loc.file}:{loc.line}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

export default PiiMapView;
