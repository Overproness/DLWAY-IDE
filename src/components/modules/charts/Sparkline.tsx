// Inline trend indicator for stat tiles (60×18 default) — de-emphasis hue
// line with the current point picked out in the accent color. No axes, no
// legend, no tooltip: a sparkline is a glance, not a chart to interrogate.

import React, { useMemo } from 'react';
import { linearScale } from './chartScale';

export interface SparklineProps {
    values: number[];
    width?: number;
    height?: number;
    color?: string;
}

const Sparkline: React.FC<SparklineProps> = ({
    values,
    width = 60,
    height = 18,
    color = 'var(--chart-cat-1)',
}) => {
    const path = useMemo(() => {
        const finite = values.filter((v) => Number.isFinite(v));
        if (finite.length < 2) return '';
        const min = Math.min(...finite);
        const max = Math.max(...finite);
        const yScale = linearScale(min === max ? [min - 1, max + 1] : [min, max], [height - 2, 2]);
        const xScale = linearScale([0, values.length - 1], [2, width - 2]);
        return values
            .map((v, i) => (Number.isFinite(v) ? `${i === 0 ? 'M' : 'L'} ${xScale(i)} ${yScale(v)}` : ''))
            .filter(Boolean)
            .join(' ');
    }, [values, width, height]);

    if (!path) return <svg width={width} height={height} />;

    const lastIdx = values.length - 1;
    const finite = values.filter((v) => Number.isFinite(v));
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    const yScale = linearScale(min === max ? [min - 1, max + 1] : [min, max], [height - 2, 2]);
    const xScale = linearScale([0, values.length - 1], [2, width - 2]);

    return (
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
            <path d={path} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" opacity={0.85} />
            {Number.isFinite(values[lastIdx]) && (
                <circle cx={xScale(lastIdx)} cy={yScale(values[lastIdx])} r={2} fill={color} />
            )}
        </svg>
    );
};

export default Sparkline;
