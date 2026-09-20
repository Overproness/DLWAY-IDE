// Pure arc/angle math for the Donut chart — kept separate from the SVG
// component so it's unit-testable.

export interface DonutSliceInput {
    id: string;
    value: number;
}

export interface DonutSliceAngles {
    id: string;
    value: number;
    startAngle: number; // radians, 0 = top (12 o'clock), clockwise
    endAngle: number;
}

/** Converts slice values (any positive numbers) into a full 360° donut, starting at the top. */
export function computeDonutAngles(slices: DonutSliceInput[]): DonutSliceAngles[] {
    const positive = slices.filter((s) => s.value > 0);
    const total = positive.reduce((sum, s) => sum + s.value, 0);
    if (total <= 0) return [];
    let angle = 0;
    const out: DonutSliceAngles[] = [];
    for (const s of positive) {
        const sweep = (s.value / total) * Math.PI * 2;
        out.push({ id: s.id, value: s.value, startAngle: angle, endAngle: angle + sweep });
        angle += sweep;
    }
    return out;
}

function polarToCartesian(cx: number, cy: number, r: number, angle: number): { x: number; y: number } {
    // angle: 0 = top, clockwise (matches computeDonutAngles's convention).
    const a = angle - Math.PI / 2;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

/** SVG path `d` for a donut segment between two radii and two angles. */
export function donutSegmentPath(cx: number, cy: number, rOuter: number, rInner: number, startAngle: number, endAngle: number): string {
    const sweep = endAngle - startAngle;
    const largeArc = sweep > Math.PI ? 1 : 0;
    const fullCircle = sweep >= Math.PI * 2 - 1e-6;
    // A perfect full circle needs two arcs (a single arc command can't span 360°).
    if (fullCircle) {
        const mid = startAngle + Math.PI;
        const o1 = polarToCartesian(cx, cy, rOuter, startAngle);
        const o2 = polarToCartesian(cx, cy, rOuter, mid);
        const i1 = polarToCartesian(cx, cy, rInner, mid);
        const i2 = polarToCartesian(cx, cy, rInner, startAngle);
        return [
            `M ${o1.x} ${o1.y}`,
            `A ${rOuter} ${rOuter} 0 1 1 ${o2.x} ${o2.y}`,
            `A ${rOuter} ${rOuter} 0 1 1 ${o1.x} ${o1.y}`,
            `M ${i1.x} ${i1.y}`,
            `A ${rInner} ${rInner} 0 1 0 ${i2.x} ${i2.y}`,
            `A ${rInner} ${rInner} 0 1 0 ${i1.x} ${i1.y}`,
            'Z',
        ].join(' ');
    }
    const startOuter = polarToCartesian(cx, cy, rOuter, startAngle);
    const endOuter = polarToCartesian(cx, cy, rOuter, endAngle);
    const startInner = polarToCartesian(cx, cy, rInner, endAngle);
    const endInner = polarToCartesian(cx, cy, rInner, startAngle);
    return [
        `M ${startOuter.x} ${startOuter.y}`,
        `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${endOuter.x} ${endOuter.y}`,
        `L ${startInner.x} ${startInner.y}`,
        `A ${rInner} ${rInner} 0 ${largeArc} 0 ${endInner.x} ${endInner.y}`,
        'Z',
    ].join(' ');
}
