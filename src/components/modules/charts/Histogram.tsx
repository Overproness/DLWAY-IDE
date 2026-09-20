// Binned distribution chart (model-monitoring baseline▸current feature
// drift overlays). Up to a few series rendered as overlaid semi-transparent
// bars — bins are continuous buckets, not categorical identities, so bars
// touch with a hairline gap and square tops (no rounded data-end).

import React, { useMemo, useState } from 'react';
import { linearScale, niceTicks, formatCompact } from './chartScale';
import { assignCategoricalColors } from './categoricalColor';
import Legend from './Legend';
import ChartTooltip from './ChartTooltip';

export interface HistogramBin {
    label: string;
    /** One count per series, aligned to `seriesNames`. */
    counts: number[];
}

export interface HistogramProps {
    bins: HistogramBin[];
    seriesNames: string[];
    width?: number;
    height?: number;
}

const PAD = { top: 10, right: 12, bottom: 24, left: 40 };

const Histogram: React.FC<HistogramProps> = ({ bins, seriesNames, width = 480, height = 220 }) => {
    const [hover, setHover] = useState<number | null>(null);
    const colorMap = useMemo(() => assignCategoricalColors(seriesNames), [seriesNames]);

    const innerW = width - PAD.left - PAD.right;
    const innerH = height - PAD.top - PAD.bottom;

    const maxCount = useMemo(
        () => Math.max(1, ...bins.flatMap((b) => b.counts)),
        [bins],
    );
    const ticks = niceTicks(0, maxCount, 4);
    const yScale = linearScale([0, ticks[ticks.length - 1]], [PAD.top + innerH, PAD.top]);
    const bandWidth = bins.length > 0 ? innerW / bins.length : innerW;

    const legendEntries = seriesNames.map((name) => ({ label: name, color: colorMap.get(name)! }));

    return (
        <div style={{ position: 'relative', width: '100%' }}>
            <svg width="100%" viewBox={`0 0 ${width} ${height}`} style={{ display: 'block', maxWidth: width }}>
                {ticks.map((t) => (
                    <g key={t}>
                        <line x1={PAD.left} x2={width - PAD.right} y1={yScale(t)} y2={yScale(t)} stroke="var(--color-border)" strokeWidth={1} />
                        <text x={PAD.left - 6} y={yScale(t)} textAnchor="end" dominantBaseline="middle" fontSize={10} fill="var(--color-text-muted)">
                            {formatCompact(t)}
                        </text>
                    </g>
                ))}
                {bins.map((bin, i) => {
                    const bx = PAD.left + bandWidth * i;
                    return (
                        <g key={bin.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover((h) => (h === i ? null : h))}>
                            {bin.counts.map((count, s) => (
                                <rect
                                    key={s}
                                    x={bx + 1}
                                    y={yScale(count)}
                                    width={Math.max(0, bandWidth - 2)}
                                    height={Math.max(0, yScale(0) - yScale(count))}
                                    fill={colorMap.get(seriesNames[s])}
                                    opacity={hover === i ? 0.65 : 0.45}
                                />
                            ))}
                            <text x={bx + bandWidth / 2} y={height - PAD.bottom + 12} textAnchor="middle" fontSize={9} fill="var(--color-text-muted)">
                                {bin.label}
                            </text>
                        </g>
                    );
                })}
            </svg>
            {hover != null && bins[hover] && (
                <ChartTooltip
                    x={PAD.left + bandWidth * (hover + 0.5)}
                    y={PAD.top + innerH / 2}
                    containerWidth={width}
                    title={bins[hover].label}
                    rows={bins[hover].counts.map((c, s) => ({
                        label: seriesNames[s],
                        value: formatCompact(c),
                        color: colorMap.get(seriesNames[s]),
                    }))}
                />
            )}
            <Legend entries={legendEntries} />
        </div>
    );
};

export default Histogram;
