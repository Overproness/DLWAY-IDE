// Export helpers for the Architecture Visualizer. toJson/toMermaid are pure
// (unit-tested); viewportToPng is DOM-dependent (canvas rasterization) and
// verified manually — it draws a schematic re-creation of the graph from
// the same node/edge data the panel already has, not a screenshot of the
// live interactive reactflow DOM (which mixes an SVG edge layer with HTML
// node divs and can't be serialized as one tree).

import type { ArchitectureFileNode, ArchitectureImportEdge } from '../../infrastructure/workspaceArchitecture';

export interface ArchExportModel {
    files: ArchitectureFileNode[];
    imports: ArchitectureImportEdge[];
    cycles: string[][];
}

export function toJson(model: ArchExportModel): string {
    return JSON.stringify(model, null, 2);
}

function mermaidId(path: string): string {
    const safe = path.replace(/[^a-zA-Z0-9_]/g, '_');
    return safe.length > 0 && /^[0-9]/.test(safe) ? `n_${safe}` : safe || 'n';
}

/** Renders the import graph as a Mermaid `graph LR` diagram (clipboard-friendly). */
export function toMermaid(model: ArchExportModel): string {
    const lines = ['graph LR'];
    const cyclePairs = new Set<string>();
    for (const cycle of model.cycles) {
        for (let i = 0; i < cycle.length - 1; i++) {
            cyclePairs.add(`${cycle[i]}->${cycle[i + 1]}`);
        }
    }

    for (const f of model.files) {
        lines.push(`  ${mermaidId(f.path)}["${f.path.replace(/"/g, "'")}"]`);
    }
    for (const imp of model.imports) {
        const arrow = cyclePairs.has(`${imp.from}->${imp.to}`) ? '-. cycle .->' : '-->';
        lines.push(`  ${mermaidId(imp.from)} ${arrow} ${mermaidId(imp.to)}`);
    }
    return lines.join('\n');
}

export interface SchematicNode {
    id: string;
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
    color: string;
}

export interface SchematicEdge {
    fromId: string;
    toId: string;
    color: string;
}

/** Builds a standalone SVG string for the current schematic layout. */
export function toSvgString(nodes: SchematicNode[], edges: SchematicEdge[], width: number, height: number): string {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const rects = nodes
        .map(
            (n) =>
                `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="6" fill="#141414" stroke="${n.color}" stroke-width="1"/>` +
                `<text x="${n.x + 8}" y="${n.y + 18}" font-size="11" fill="#ffffff" font-family="sans-serif">${escapeXml(n.label)}</text>`,
        )
        .join('');
    const lines = edges
        .map((e) => {
            const from = byId.get(e.fromId);
            const to = byId.get(e.toId);
            if (!from || !to) return '';
            const x1 = from.x + from.width;
            const y1 = from.y + from.height / 2;
            const x2 = to.x;
            const y2 = to.y + to.height / 2;
            return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${e.color}" stroke-width="1.5" opacity="0.6"/>`;
        })
        .join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#1e1e1e"/>${lines}${rects}</svg>`;
}

function escapeXml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Rasterizes an SVG string to a PNG Blob via an offscreen canvas. DOM-dependent. */
export async function svgStringToPngBlob(svgString: string, width: number, height: number): Promise<Blob> {
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(svgBlob);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = reject;
            image.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas 2d context unavailable');
        ctx.drawImage(img, 0, 0, width, height);
        return await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))), 'image/png');
        });
    } finally {
        URL.revokeObjectURL(url);
    }
}
