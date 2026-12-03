// A dendrogram from the merge table of a hierarchical clustering: where each leaf stands along the bottom, and the three strokes (two stems and a bar) that join the two clusters of each merge at the
// height they merged. The layout is plain numbers, so a chart can draw it or dendrogramSvg can.
import type { Merge } from "./clustering";

export interface DendrogramSegment {
  /** The merge (0-based) the stroke belongs to. */
  merge: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface DendrogramLayout {
  /** The leaves (row numbers) from left to right. */
  order: number[];
  /** For each leaf by its row number: where it stands (its position in `order`). */
  position: number[];
  segments: DendrogramSegment[];
  /** The height of the root (the last merge). */
  height: number;
}

export function dendrogramLayout(merges: readonly Merge[], n: number): DendrogramLayout {
  if (merges.length !== n - 1) throw new Error(`A merge table of ${n} rows has ${n - 1} merges, not ${merges.length}.`);
  const total = n + merges.length;
  // Leaves in the order of a walk from the root down, left child first.
  const order: number[] = [];
  const walk = (id: number): void => {
    if (id < n) order.push(id);
    else {
      const m = merges[id - n];
      walk(m.a);
      walk(m.b);
    }
  };
  if (merges.length > 0) walk(total - 1);
  else order.push(0);
  const position = new Array<number>(n).fill(0);
  order.forEach((leaf, i) => (position[leaf] = i));
  const x = new Array<number>(total).fill(0);
  const y = new Array<number>(total).fill(0);
  for (let i = 0; i < n; i++) x[i] = position[i];
  const segments: DendrogramSegment[] = [];
  merges.forEach((m, i) => {
    const id = n + i;
    x[id] = (x[m.a] + x[m.b]) / 2;
    y[id] = m.distance;
    segments.push(
      { merge: i, x1: x[m.a], y1: y[m.a], x2: x[m.a], y2: m.distance },
      { merge: i, x1: x[m.a], y1: m.distance, x2: x[m.b], y2: m.distance },
      { merge: i, x1: x[m.b], y1: y[m.b], x2: x[m.b], y2: m.distance },
    );
  });
  return { order, position, segments, height: merges.length ? merges[merges.length - 1].distance : 0 };
}

/** The dendrogram as an SVG picture (leaf labels along the bottom when given). */
export function dendrogramSvg(layout: DendrogramLayout, options: { labels?: readonly string[]; width?: number; height?: number; cutAt?: number } = {}): string {
  const width = options.width ?? 640;
  const height = options.height ?? 320;
  const pad = { left: 36, right: 12, top: 12, bottom: options.labels ? 56 : 24 };
  const leaves = layout.order.length;
  const px = (v: number): number => pad.left + (leaves <= 1 ? 0 : (v / (leaves - 1)) * (width - pad.left - pad.right));
  const py = (v: number): number => height - pad.bottom - (layout.height === 0 ? 0 : (v / layout.height) * (height - pad.top - pad.bottom));
  const lines = layout.segments.map((s) => `<line x1="${px(s.x1).toFixed(1)}" y1="${py(s.y1).toFixed(1)}" x2="${px(s.x2).toFixed(1)}" y2="${py(s.y2).toFixed(1)}" stroke="currentColor" stroke-width="1"/>`);
  const cut = options.cutAt !== undefined ? [`<line x1="${pad.left}" y1="${py(options.cutAt).toFixed(1)}" x2="${width - pad.right}" y2="${py(options.cutAt).toFixed(1)}" stroke="#e11d48" stroke-dasharray="4 3"/>`] : [];
  const labels = options.labels
    ? layout.order.map((leaf, i) => `<text x="${px(i).toFixed(1)}" y="${height - pad.bottom + 12}" font-size="9" text-anchor="end" transform="rotate(-60 ${px(i).toFixed(1)} ${height - pad.bottom + 12})">${escapeXml(options.labels![leaf] ?? String(leaf))}</text>`)
    : [];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Dendrogram of ${leaves} rows">${lines.join("")}${cut.join("")}${labels.join("")}</svg>`;
}

const escapeXml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
