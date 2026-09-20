// Severity/score donut (docs health score, exec-summary risk posture,
// Lighthouse-style gauges). Center carries the headline number — the
// "hero figure" contract: proportional figures, ≥ the surrounding text.

import React, { useMemo, useState } from 'react';
import { computeDonutAngles, donutSegmentPath } from './arcMath';
import { assignCategoricalColors } from './categoricalColor';
import Legend from './Legend';
import ChartTooltip from './ChartTooltip';

export interface DonutSlice {
    label: string;
    value: number;
    /** Explicit color (e.g. status tokens for pass/fail); auto-assigned categorical if omitted. */
    color?: string;
}

export interface DonutProps {
    slices: DonutSlice[];
    size?: number;
    thickness?: number;
    centerLabel?: string;
    centerValue?: string;
    valueFormat?: (v: number) => string;
}

const Donut: React.FC<DonutProps> = ({
    slices,
    size = 140,
    thickness = 18,
    centerLabel,
    centerValue,
    valueFormat = (v) => `${v}`,
}) => {
    const [hover, setHover] = useState<number | null>(null);
    const autoColors = useMemo(
        () => assignCategoricalColors(slices.filter((s) => !s.color).map((s) => s.label)),
        [slices],
    );
    const colorFor = (s: DonutSlice) => s.color ?? autoColors.get(s.label) ?? 'var(--chart-cat-1)';

    const angles = useMemo(
        () => computeDonutAngles(slices.map((s, i) => ({ id: String(i), value: s.value }))),
        [slices],
    );

    const cx = size / 2;
    const cy = size / 2;
    const rOuter = size / 2 - 2;
    const rInner = rOuter - thickness;

    const legendEntries = slices.map((s) => ({ label: s.label, color: colorFor(s) }));

    return (
        <div style={{ position: 'relative', display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
            <div style={{ position: 'relative', width: size, height: size }}>
                <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
                    {angles.length === 0 && (
                        <circle cx={cx} cy={cy} r={(rOuter + rInner) / 2} fill="none" stroke="var(--color-border)" strokeWidth={thickness} />
                    )}
                    {angles.map((a, i) => (
                        <path
                            key={i}
                            d={donutSegmentPath(cx, cy, rOuter, rInner, a.startAngle, a.endAngle)}
                            fill={colorFor(slices[i])}
                            opacity={hover === null || hover === i ? 1 : 0.35}
                            onMouseEnter={() => setHover(i)}
                            onMouseLeave={() => setHover((h) => (h === i ? null : h))}
                        />
                    ))}
                </svg>
                {(centerValue || centerLabel) && (
                    <div
                        style={{
                            position: 'absolute',
                            inset: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            pointerEvents: 'none',
                        }}
                    >
                        {centerValue && <div style={{ fontSize: 20, fontWeight: 600, color: 'var(--color-text)' }}>{centerValue}</div>}
                        {centerLabel && <div style={{ fontSize: 9, color: 'var(--color-text-muted)' }}>{centerLabel}</div>}
                    </div>
                )}
                {hover != null && slices[hover] && (
                    <ChartTooltip
                        x={size}
                        y={size / 2}
                        containerWidth={size + 160}
                        rows={[{ label: slices[hover].label, value: valueFormat(slices[hover].value), color: colorFor(slices[hover]) }]}
                    />
                )}
            </div>
            <Legend entries={legendEntries} />
        </div>
    );
};

export default Donut;
