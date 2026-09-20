// Shared tooltip shell — positioned near the pointer, values lead (Strong),
// series name follows (secondary), line-keyed not box-keyed at this density.

import React from 'react';

export interface TooltipRow {
    label: string;
    value: string;
    color?: string;
}

export interface ChartTooltipProps {
    x: number;
    y: number;
    title?: string;
    rows: TooltipRow[];
    /** Container width, used to flip the tooltip left of the cursor near the right edge. */
    containerWidth?: number;
}

const ChartTooltip: React.FC<ChartTooltipProps> = ({ x, y, title, rows, containerWidth }) => {
    const flip = containerWidth != null && x > containerWidth - 160;
    return (
        <div
            style={{
                position: 'absolute',
                left: flip ? undefined : x + 12,
                right: flip ? (containerWidth ?? 0) - x + 12 : undefined,
                top: y,
                transform: 'translateY(-50%)',
                background: 'var(--color-surface-overlay)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                boxShadow: 'var(--shadow-md)',
                padding: '6px 8px',
                fontSize: 11,
                pointerEvents: 'none',
                zIndex: 'var(--z-tooltip)' as unknown as number,
                minWidth: 90,
                maxWidth: 220,
            }}
        >
            {title && (
                <div style={{ fontWeight: 600, marginBottom: 4, color: 'var(--color-text)' }}>{title}</div>
            )}
            {rows.map((r, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
                    {r.color && (
                        <span
                            style={{
                                display: 'inline-block',
                                width: 10,
                                height: 2,
                                background: r.color,
                                flexShrink: 0,
                            }}
                        />
                    )}
                    <span style={{ fontWeight: 700, color: 'var(--color-text)' }}>{r.value}</span>
                    <span style={{ color: 'var(--color-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {r.label}
                    </span>
                </div>
            ))}
        </div>
    );
};

export default ChartTooltip;
