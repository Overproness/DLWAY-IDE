// Presentational treemap — one level of squarified rects. Zoom/breadcrumb
// state (bundle-analyzer's chunk→module drill-down) lives in the consuming
// panel; this component only lays out and renders whatever `items` it's
// given, with a hover tooltip and a click callback per cell.

import React, { useMemo, useState } from 'react';
import { squarify, type TreemapInput } from './squarify';
import ChartTooltip from './ChartTooltip';

export interface TreemapItem extends TreemapInput {
    label: string;
    color?: string;
    /** Extra tooltip line, e.g. "148 KB gzip · 38.7%". */
    meta?: string;
}

export interface TreemapProps {
    items: TreemapItem[];
    width?: number;
    height?: number;
    onSelect?: (item: TreemapItem) => void;
    valueFormat?: (v: number) => string;
}

// Rough average glyph width for a 10px sans label — good enough for a
// "does this fit" gate without a real text-measurement pass.
const CHAR_WIDTH_PX = 5.4;

const Treemap: React.FC<TreemapProps> = ({ items, width = 480, height = 260, onSelect, valueFormat = (v) => `${v}` }) => {
    const [hover, setHover] = useState<number | null>(null);
    const rects = useMemo(
        () => squarify(items.map((i) => ({ id: i.id, value: i.value })), 0, 0, width, height),
        [items, width, height],
    );
    const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

    return (
        <div style={{ position: 'relative', width: '100%' }}>
            <svg width="100%" viewBox={`0 0 ${width} ${height}`} style={{ display: 'block', maxWidth: width }}>
                {rects.map((r, i) => {
                    const item = byId.get(r.id);
                    if (!item) return null;
                    const color = item.color ?? 'var(--chart-cat-1)';
                    const labelFits = item.label.length * CHAR_WIDTH_PX < r.width - 8 && r.height > 18;
                    return (
                        <g
                            key={r.id}
                            onMouseEnter={() => setHover(i)}
                            onMouseLeave={() => setHover((h) => (h === i ? null : h))}
                            onClick={() => onSelect?.(item)}
                            style={{ cursor: onSelect ? 'pointer' : 'default' }}
                        >
                            <rect
                                x={r.x + 1}
                                y={r.y + 1}
                                width={Math.max(0, r.width - 2)}
                                height={Math.max(0, r.height - 2)}
                                fill={color}
                                opacity={hover === i ? 0.55 : 0.35}
                                stroke={color}
                                strokeWidth={1}
                            />
                            {labelFits && (
                                <text x={r.x + 6} y={r.y + 14} fontSize={10} fill="var(--color-text)">
                                    {item.label}
                                </text>
                            )}
                        </g>
                    );
                })}
            </svg>
            {hover != null && rects[hover] && byId.get(rects[hover].id) && (
                <ChartTooltip
                    x={rects[hover].x + rects[hover].width / 2}
                    y={rects[hover].y + rects[hover].height / 2}
                    containerWidth={width}
                    title={byId.get(rects[hover].id)!.label}
                    rows={[
                        {
                            label: byId.get(rects[hover].id)!.meta ?? '',
                            value: valueFormat(rects[hover].value),
                            color: byId.get(rects[hover].id)!.color ?? 'var(--chart-cat-1)',
                        },
                    ]}
                />
            )}
        </div>
    );
};

export default Treemap;
