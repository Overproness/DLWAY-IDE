// Single-series categorical bar chart (nominal: product/rule/file names —
// each bar takes the same slot-1 hue, no legend box per the skill's rule).
// Bars are capped at 24px thick with a 4px rounded data-end, square at the
// baseline, and a 2px surface gap between neighbors. Each bar is its own
// hit target with a hover tooltip (no crosshair — bars don't need one).

import React, { useMemo, useState } from 'react';
import { linearScale, niceTicks, formatCompact } from './chartScale';
import ChartTooltip from './ChartTooltip';

export interface BarChartDatum {
    label: string;
    value: number;
}

export interface BarChartProps {
    data: BarChartDatum[];
    orientation?: 'vertical' | 'horizontal';
    width?: number;
    height?: number;
    color?: string;
    valueFormat?: (v: number) => string;
}

const PAD = { top: 10, right: 12, bottom: 30, left: 44 };
const MAX_THICKNESS = 24;
const GAP = 2;
const RADIUS = 4;

const BarChart: React.FC<BarChartProps> = ({
    data,
    orientation = 'vertical',
    width = 480,
    height = 220,
    color = 'var(--chart-cat-1)',
    valueFormat = (v) => formatCompact(v),
}) => {
    const [hover, setHover] = useState<number | null>(null);
    const innerW = width - PAD.left - PAD.right;
    const innerH = height - PAD.top - PAD.bottom;

    const maxValue = useMemo(() => Math.max(1, ...data.map((d) => d.value)), [data]);
    const ticks = niceTicks(0, maxValue, 4);
    const valueDomain: [number, number] = [0, ticks[ticks.length - 1]];

    if (orientation === 'vertical') {
        const valueScale = linearScale(valueDomain, [PAD.top + innerH, PAD.top]);
        const bandWidth = data.length > 0 ? innerW / data.length : innerW;
        const thickness = Math.min(MAX_THICKNESS, bandWidth - GAP);

        return (
            <div style={{ position: 'relative', width: '100%' }}>
                <svg width="100%" viewBox={`0 0 ${width} ${height}`} style={{ display: 'block', maxWidth: width }}>
                    {ticks.map((t) => (
                        <g key={t}>
                            <line x1={PAD.left} x2={width - PAD.right} y1={valueScale(t)} y2={valueScale(t)} stroke="var(--color-border)" strokeWidth={1} />
                            <text x={PAD.left - 6} y={valueScale(t)} textAnchor="end" dominantBaseline="middle" fontSize={10} fill="var(--color-text-muted)">
                                {valueFormat(t)}
                            </text>
                        </g>
                    ))}
                    {data.map((d, i) => {
                        const cx = PAD.left + bandWidth * i + bandWidth / 2;
                        const barH = valueScale(0) - valueScale(d.value);
                        const bx = cx - thickness / 2;
                        const by = valueScale(d.value);
                        return (
                            <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover((h) => (h === i ? null : h))}>
                                <rect x={bx} y={by} width={thickness} height={Math.max(0, barH)} rx={RADIUS} fill={color} opacity={hover === i ? 1 : 0.85} />
                                <text x={cx} y={height - PAD.bottom + 14} textAnchor="middle" fontSize={9} fill="var(--color-text-muted)">
                                    {d.label.length > 10 ? `${d.label.slice(0, 9)}…` : d.label}
                                </text>
                            </g>
                        );
                    })}
                </svg>
                {hover != null && data[hover] && (
                    <ChartTooltip
                        x={PAD.left + (innerW / data.length) * (hover + 0.5)}
                        y={valueScale(data[hover].value)}
                        containerWidth={width}
                        rows={[{ label: data[hover].label, value: valueFormat(data[hover].value), color }]}
                    />
                )}
            </div>
        );
    }

    // Horizontal orientation.
    const valueScale = linearScale(valueDomain, [PAD.left, PAD.left + innerW]);
    const bandHeight = data.length > 0 ? innerH / data.length : innerH;
    const thickness = Math.min(MAX_THICKNESS, bandHeight - GAP);

    return (
        <div style={{ position: 'relative', width: '100%' }}>
            <svg width="100%" viewBox={`0 0 ${width} ${height}`} style={{ display: 'block', maxWidth: width }}>
                {data.map((d, i) => {
                    const cy = PAD.top + bandHeight * i + bandHeight / 2;
                    const barW = valueScale(d.value) - valueScale(0);
                    const by = cy - thickness / 2;
                    return (
                        <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover((h) => (h === i ? null : h))}>
                            <text x={PAD.left - 6} y={cy} textAnchor="end" dominantBaseline="middle" fontSize={9} fill="var(--color-text-muted)">
                                {d.label.length > 14 ? `${d.label.slice(0, 13)}…` : d.label}
                            </text>
                            <rect x={PAD.left} y={by} width={Math.max(0, barW)} height={thickness} ry={RADIUS} fill={color} opacity={hover === i ? 1 : 0.85} />
                        </g>
                    );
                })}
            </svg>
            {hover != null && data[hover] && (
                <ChartTooltip
                    x={valueScale(data[hover].value)}
                    y={PAD.top + (innerH / data.length) * (hover + 0.5)}
                    containerWidth={width}
                    rows={[{ label: data[hover].label, value: valueFormat(data[hover].value), color }]}
                />
            )}
        </div>
    );
};

export default BarChart;
