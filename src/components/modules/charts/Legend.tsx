// A legend is always present for 2+ series (the dependable identity
// channel) and omitted for exactly one (the chart's own title already
// names it) — dataviz skill, marks-and-anatomy.md.

import React from 'react';

export interface LegendEntry {
    label: string;
    color: string;
}

const Legend: React.FC<{ entries: LegendEntry[] }> = ({ entries }) => {
    if (entries.length < 2) return null;
    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 10, padding: '2px 4px' }}>
            {entries.map((e) => (
                <div key={e.label} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span style={{ display: 'inline-block', width: 10, height: 2, background: e.color }} />
                    <span style={{ color: 'var(--color-text-muted)' }}>{e.label}</span>
                </div>
            ))}
        </div>
    );
};

export default Legend;
