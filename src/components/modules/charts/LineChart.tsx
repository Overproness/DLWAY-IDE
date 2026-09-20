// Multi-series line chart. All series share one x-axis (steps/epochs/dates
// sampled together — the common case for training curves, perf trends,
// drift-over-time). Crosshair finds the nearest x on hover; the tooltip
// lists every series at that x (never gated on landing on a line).

import React, { useMemo, useState } from 'react';
import { linearScale, niceTicks, formatCompact, nearestIndex } from './chartScale';
import { assignCategoricalColors } from './categoricalColor';
import Legend from './Legend';
import ChartTooltip from './ChartTooltip';

export interface LineChartSeries {
    name: string;
    values: number[];
}

export interface LineChartProps {
    x: number[];
    series: LineChartSeries[];
    width?: number;
    height?: number;
    areaFill?: boolean;
    xTickFormat?: (x: number) => string;
    yTickFormat?: (y: number) => string;
}

const PAD = { top: 10, right: 12, bottom: 20, left: 40 };

const LineChart: React.FC<LineChartProps> = ({
    x,
    series,
    width = 480,
    height = 220,
    areaFill = false,
    xTickFormat = (v) => formatCompact(v),
    yTickFormat = (v) => formatCompact(v),
}) => {
    const [hoverIdx, setHoverIdx] = useState<number | null>(null);
    const colorMap = useMemo(() => assignCategoricalColors(series.map((s) => s.name)), [series]);

    const innerW = width - PAD.left - PAD.right;
    const innerH = height - PAD.top - PAD.bottom;

    const xDomain = useMemo<[number, number]>(() => {
        if (x.length === 0) return [0, 1];
        return [Math.min(...x), Math.max(...x)];
    }, [x]);

    const yDomain = useMemo<[number, number]>(() => {
        const all = series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
        if (all.length === 0) return [0, 1];
        const min = Math.min(0, ...all);
        const max = Math.max(...all);
        return min === max ? [min - 1, max + 1] : [min, max];
    }, [series]);

    const xScale = linearScale(xDomain, [PAD.left, PAD.left + innerW]);
    const yScale = linearScale(yDomain, [PAD.top + innerH, PAD.top]);

    const yTicks = niceTicks(yDomain[0], yDomain[1], 4);
    const xTicks = niceTicks(xDomain[0], xDomain[1], 5);

    const pathFor = (values: number[]): string =>
        values
            .map((v, i) => (Number.isFinite(v) ? `${i === 0 ? 'M' : 'L'} ${xScale(x[i])} ${yScale(v)}` : ''))
            .filter(Boolean)
            .join(' ');

    const areaFor = (values: number[]): string => {
        const line = pathFor(values);
        if (!line) return '';
        const baseline = yScale(Math.max(yDomain[0], 0));
        return `${line} L ${xScale(x[x.length - 1])} ${baseline} L ${xScale(x[0])} ${baseline} Z`;
    };

    const onMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const dataX = xScale.invert(px);
        setHoverIdx(nearestIndex(x, dataX));
    };

    const legendEntries = series.map((s) => ({ label: s.name, color: colorMap.get(s.name)! }));

    return (
        <div style={{ position: 'relative', width: '100%' }}>
            <svg
                width="100%"
                viewBox={`0 0 ${width} ${height}`}
                style={{ display: 'block', maxWidth: width }}
                onMouseMove={onMouseMove}
                onMouseLeave={() => setHoverIdx(null)}
            >
                {yTicks.map((t) => (
                    <g key={`y-${t}`}>
                        <line
                            x1={PAD.left}
                            x2={width - PAD.right}
                            y1={yScale(t)}
                            y2={yScale(t)}
                            stroke="var(--color-border)"
                            strokeWidth={1}
                        />
                        <text x={PAD.left - 6} y={yScale(t)} textAnchor="end" dominantBaseline="middle" fontSize={10} fill="var(--color-text-muted)">
                            {yTickFormat(t)}
                        </text>
                    </g>
                ))}
                {xTicks.map((t) => (
                    <text key={`x-${t}`} x={xScale(t)} y={height - 4} textAnchor="middle" fontSize={10} fill="var(--color-text-muted)">
                        {xTickFormat(t)}
                    </text>
                ))}

                {areaFill &&
                    series.map((s) => (
                        <path key={`area-${s.name}`} d={areaFor(s.values)} fill={colorMap.get(s.name)} opacity={0.1} stroke="none" />
                    ))}

                {series.map((s) => (
                    <path
                        key={s.name}
                        d={pathFor(s.values)}
                        fill="none"
                        stroke={colorMap.get(s.name)}
                        strokeWidth={2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                    />
                ))}

                {hoverIdx != null && x[hoverIdx] != null && (
                    <line
                        x1={xScale(x[hoverIdx])}
                        x2={xScale(x[hoverIdx])}
                        y1={PAD.top}
                        y2={PAD.top + innerH}
                        stroke="var(--color-border-focus)"
                        strokeWidth={1}
                    />
                )}

                {hoverIdx != null &&
                    series.map((s) => {
                        const v = s.values[hoverIdx];
                        if (!Number.isFinite(v)) return null;
                        return (
                            <circle
                                key={`dot-${s.name}`}
                                cx={xScale(x[hoverIdx])}
                                cy={yScale(v)}
                                r={4}
                                fill={colorMap.get(s.name)}
                                stroke="var(--color-surface)"
                                strokeWidth={2}
                            />
                        );
                    })}
            </svg>

            {hoverIdx != null && (
                <ChartTooltip
                    x={xScale(x[hoverIdx])}
                    y={PAD.top + innerH / 2}
                    title={xTickFormat(x[hoverIdx])}
                    containerWidth={width}
                    rows={series
                        .filter((s) => Number.isFinite(s.values[hoverIdx]))
                        .map((s) => ({
                            label: s.name,
                            value: yTickFormat(s.values[hoverIdx]),
                            color: colorMap.get(s.name),
                        }))}
                />
            )}

            <Legend entries={legendEntries} />
        </div>
    );
};

export default LineChart;
