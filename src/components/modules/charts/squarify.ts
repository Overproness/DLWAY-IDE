// Squarified treemap layout (Bruls/Huizing/van Wijk) — pure function so
// it's unit-testable independent of the SVG rendering in Treemap.tsx.
//
// Layout rule: the remaining rectangle is sliced along its *shorter* side —
// a wide remaining rect (width >= height) gets a full-height column (the
// column's thickness grows rightward); a tall remaining rect gets a
// full-width row (thickness grows downward). This is what keeps cells
// roughly square instead of degenerating into slivers.

export interface TreemapInput {
    id: string;
    value: number;
}

export interface TreemapRect {
    id: string;
    value: number;
    x: number;
    y: number;
    width: number;
    height: number;
}

function worst(row: number[], rowSum: number, side: number): number {
    const rowMax = Math.max(...row);
    const rowMin = Math.min(...row);
    const s2 = rowSum * rowSum;
    const side2 = side * side;
    return Math.max((side2 * rowMax) / s2, s2 / (side2 * rowMin));
}

/**
 * Lays out `items` into a `width`×`height` rectangle starting at (x, y).
 * Items with value <= 0 are dropped. Values are normalized to the
 * rectangle's area, so callers can pass raw byte counts, row counts, etc.
 */
export function squarify(items: TreemapInput[], x: number, y: number, width: number, height: number): TreemapRect[] {
    const positive = items.filter((i) => i.value > 0);
    if (positive.length === 0 || width <= 0 || height <= 0) return [];

    const total = positive.reduce((s, i) => s + i.value, 0);
    const area = width * height;
    const scale = area / total;
    let remaining = [...positive]
        .sort((a, b) => b.value - a.value)
        .map((i) => ({ id: i.id, value: i.value * scale }));

    const out: TreemapRect[] = [];
    let rx = x;
    let ry = y;
    let rw = width;
    let rh = height;

    while (remaining.length > 0) {
        // Wide remaining rect → lay out a column (spans full height).
        // Tall remaining rect → lay out a row (spans full width).
        const asColumn = rw >= rh;
        const side = asColumn ? rh : rw;

        let row: number[] = [];
        let rowIds: string[] = [];
        let rowSum = 0;
        let i = 0;

        while (i < remaining.length) {
            const candidateRow = [...row, remaining[i].value];
            const candidateSum = rowSum + remaining[i].value;
            if (row.length === 0 || worst(row, rowSum, side) >= worst(candidateRow, candidateSum, side)) {
                row = candidateRow;
                rowIds = [...rowIds, remaining[i].id];
                rowSum = candidateSum;
                i += 1;
            } else {
                break;
            }
        }

        const thickness = side === 0 ? 0 : rowSum / side;
        let offset = 0;
        for (let k = 0; k < row.length; k++) {
            const length = thickness === 0 ? 0 : row[k] / thickness;
            if (asColumn) {
                // Column spans full height (rh); thickness grows rightward.
                out.push({ id: rowIds[k], value: row[k], x: rx, y: ry + offset, width: thickness, height: length });
            } else {
                // Row spans full width (rw); thickness grows downward.
                out.push({ id: rowIds[k], value: row[k], x: rx + offset, y: ry, width: length, height: thickness });
            }
            offset += length;
        }

        remaining = remaining.slice(i);
        if (asColumn) {
            rx += thickness;
            rw -= thickness;
        } else {
            ry += thickness;
            rh -= thickness;
        }
        if (rw <= 0 || rh <= 0) break;
    }

    return out;
}
