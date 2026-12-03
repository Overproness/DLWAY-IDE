// Flow diagrams over an edge list (Source on Columns, Target on Color, Weight as the measure): Sankey and chord. The layout that does not depend on the
// size of the chart — which column a node belongs in, which order the nodes go in — is worked out here; the emitted code only scales it to the frame.
import { TEXT_DIM, TEXT_MED, DARK_BG } from "../shared/theme";
import type { ChartDataRow, VisualChartConfig } from "../types";
import { exportSnippet, needs, plainFrame } from "./common";

export interface FlowEdge {
  source: string;
  target: string;
  value: number;
}

/** The edges a pivoted table holds: one per source row and target column with a positive weight (a node linking to itself is not a flow). */
export function edgesOf(data: readonly ChartDataRow[], keys: readonly string[]): FlowEdge[] {
  const merged = new Map<string, FlowEdge>();
  for (const row of data) {
    for (const key of keys) {
      const value = Number(row[key]);
      const source = String(row.name);
      if (!(value > 0) || source === key) continue;
      const id = `${source}\u0000${key}`;
      const edge = merged.get(id);
      if (edge) edge.value += value;
      else merged.set(id, { source, target: key, value });
    }
  }
  return [...merged.values()];
}

export interface SankeyNode {
  id: string;
  layer: number;
  /** Position within its layer, top to bottom. */
  order: number;
  value: number;
}

export interface SankeyLayout {
  nodes: SankeyNode[];
  links: FlowEdge[];
  layers: number;
  /** Edges left out because they close a loop (a flow back to a node it came from). */
  dropped: number;
}

/** Columns for the nodes (a node sits one column to the right of everything that flows into it; nodes that flow nowhere go in the last column) and an order
 *  within each column that keeps the links from crossing as far as a few sweeps can. A link that would close a loop is left out and counted. */
export function layoutSankey(edges: readonly FlowEdge[]): SankeyLayout {
  const ids = [...new Set(edges.flatMap((e) => [e.source, e.target]))];
  const out = new Map<string, FlowEdge[]>(ids.map((id) => [id, []]));
  for (const e of edges) out.get(e.source)!.push(e);
  const outTotal = new Map(ids.map((id) => [id, out.get(id)!.reduce((s, e) => s + e.value, 0)]));
  const inTotal = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const e of edges) inTotal.set(e.target, (inTotal.get(e.target) ?? 0) + e.value);

  // drop the edges that close a loop: a depth-first walk, starting from the nodes that send out more than they take in
  const state = new Map<string, 0 | 1 | 2>(ids.map((id) => [id, 0]));
  const kept: FlowEdge[] = [];
  let dropped = 0;
  const walk = (id: string): void => {
    state.set(id, 1);
    for (const e of out.get(id)!) {
      const s = state.get(e.target);
      if (s === 1) { dropped++; continue; }
      kept.push(e);
      if (s === 0) walk(e.target);
    }
    state.set(id, 2);
  };
  [...ids].sort((a, b) => (outTotal.get(b)! - inTotal.get(b)!) - (outTotal.get(a)! - inTotal.get(a)!)).forEach((id) => { if (state.get(id) === 0) walk(id); });

  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  const incoming = new Map<string, FlowEdge[]>(ids.map((id) => [id, []]));
  const outgoing = new Map<string, FlowEdge[]>(ids.map((id) => [id, []]));
  for (const e of kept) { incoming.get(e.target)!.push(e); outgoing.get(e.source)!.push(e); }
  // longest path from the sources, in rounds (the graph has no loop now, so ids.length rounds is enough)
  for (let round = 0; round < ids.length; round++) {
    let changed = false;
    for (const e of kept) {
      if (layer.get(e.target)! < layer.get(e.source)! + 1) { layer.set(e.target, layer.get(e.source)! + 1); changed = true; }
    }
    if (!changed) break;
  }
  const last = Math.max(0, ...layer.values());
  for (const id of ids) if (outgoing.get(id)!.length === 0 && incoming.get(id)!.length > 0) layer.set(id, last);

  const value = (id: string): number => Math.max(outgoing.get(id)!.reduce((s, e) => s + e.value, 0), incoming.get(id)!.reduce((s, e) => s + e.value, 0));
  const columns: string[][] = Array.from({ length: last + 1 }, () => []);
  for (const id of ids) columns[layer.get(id)!].push(id);
  columns.forEach((col) => col.sort((a, b) => value(b) - value(a) || a.localeCompare(b)));
  const position = new Map<string, number>();
  const place = () => columns.forEach((col) => col.forEach((id, i) => position.set(id, col.length > 1 ? i / (col.length - 1) : 0.5)));
  place();
  const barycenter = (id: string, links: FlowEdge[], other: (e: FlowEdge) => string): number => {
    const weight = links.reduce((s, e) => s + e.value, 0);
    return weight ? links.reduce((s, e) => s + e.value * position.get(other(e))!, 0) / weight : position.get(id)!;
  };
  for (let sweep = 0; sweep < 6; sweep++) {
    const forward = sweep % 2 === 0;
    const order = forward ? columns.map((_, i) => i).slice(1) : columns.map((_, i) => i).slice(0, -1).reverse();
    for (const c of order) {
      const score = new Map(columns[c].map((id) => [id, forward ? barycenter(id, incoming.get(id)!, (e) => e.source) : barycenter(id, outgoing.get(id)!, (e) => e.target)]));
      columns[c].sort((a, b) => score.get(a)! - score.get(b)! || value(b) - value(a));
      place();
    }
  }
  const nodes: SankeyNode[] = [];
  columns.forEach((col, c) => col.forEach((id, order) => nodes.push({ id, layer: c, order, value: value(id) })));
  return { nodes, links: kept, layers: last + 1, dropped };
}

export function buildSankeyCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 40);
  const edges = edgesOf(data, keys);
  if (edges.length === 0) return needs("A Sankey diagram needs a Source on Columns, a Target on Color and a Weight measure with positive values.");
  const layout = layoutSankey(edges);
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 320, minHeight: 220 })}
const layout = ${JSON.stringify(layout)};
const nodeW = 14, labelPad = 120;
const top = titleH + 10, bottom = svgHeight - 10;
const left = 10, right = svgWidth - labelPad;
const x = layer => layout.layers === 1 ? left : left + layer * ((right - left - nodeW) / (layout.layers - 1));
const columns = d3.range(layout.layers).map(l => layout.nodes.filter(n => n.layer === l).sort((a, b) => a.order - b.order));
const pad = Math.max(4, Math.min(14, (bottom - top) / (Math.max(...columns.map(c => c.length)) * 3 + 1)));
const ky = Math.min(...columns.map(c => (bottom - top - (c.length - 1) * pad) / (d3.sum(c, n => n.value) || 1)));
const nodeById = new Map(layout.nodes.map(n => [n.id, n]));
columns.forEach(col => {
  const used = d3.sum(col, n => n.value) * ky + (col.length - 1) * pad;
  let y = top + (bottom - top - used) / 2;
  col.forEach(n => { n.x = x(n.layer); n.y = y; n.h = Math.max(1, n.value * ky); y += n.h + pad; });
});
const order = (a, b) => a - b;
layout.nodes.forEach(n => { n.outOffset = 0; n.inOffset = 0; });
const links = layout.links.map((l, i) => ({ ...l, i }));
links.sort((a, b) => order(nodeById.get(a.target).order, nodeById.get(b.target).order) || order(a.i, b.i));
links.forEach(l => { const s = nodeById.get(l.source); l.w = Math.max(1, l.value * ky); l.y0 = s.y + s.outOffset + l.w / 2; s.outOffset += l.value * ky; });
links.sort((a, b) => order(nodeById.get(a.source).order, nodeById.get(b.source).order) || order(a.i, b.i));
links.forEach(l => { const t = nodeById.get(l.target); l.y1 = t.y + t.inOffset + l.w / 2; t.inOffset += l.value * ky; });
const g = svg_.append("g").attr("class", "sankey");
const linkPath = l => { const s = nodeById.get(l.source), t = nodeById.get(l.target), x0 = s.x + nodeW, x1 = t.x, xm = (x0 + x1) / 2; return "M" + x0 + "," + l.y0 + "C" + xm + "," + l.y0 + " " + xm + "," + l.y1 + " " + x1 + "," + l.y1; };
const colorOf = id => COLORS[layout.nodes.findIndex(n => n.id === id) % COLORS.length];
const paths = g.selectAll(".sankey-link").data(links).join("path").attr("class", "sankey-link interactive-mark")
  .attr("d", linkPath).attr("fill", "none").attr("stroke", l => colorOf(l.source)).attr("stroke-width", l => l.w).attr("stroke-opacity", ${op} * 0.4);
hover(paths, l => tipHtml(l.source + " → " + l.target, [["Flow", fmt(l.value)]]));
select(paths, l => l.source, true);
const nodes = g.selectAll(".sankey-node").data(layout.nodes).join("rect").attr("class", "sankey-node interactive-mark")
  .attr("x", n => n.x).attr("y", n => n.y).attr("width", nodeW).attr("height", n => n.h).attr("rx", 2)
  .attr("fill", n => colorOf(n.id)).attr("opacity", ${op});
hover(nodes, n => tipHtml(n.id, [["Total", fmt(n.value)]]));
select(nodes, n => n.id);
g.selectAll(".sankey-label").data(layout.nodes).join("text").attr("class", "sankey-label")
  .attr("x", n => n.x + nodeW + 6).attr("y", n => n.y + n.h / 2).attr("dy", "0.32em").style("pointer-events", "none")
  .style("font-size", fontSize + "px").style("fill", "${TEXT_MED}").style("stroke", "${DARK_BG}").style("stroke-width", 3).style("paint-order", "stroke").text(n => n.id + " " + fmt(n.value));
${layout.dropped ? `svg_.append("text").attr("class", "sankey-note").attr("x", 10).attr("y", svgHeight - 2).style("font-size", "9px").style("fill", "${TEXT_DIM}").text(${JSON.stringify(`${layout.dropped} flow${layout.dropped === 1 ? "" : "s"} back to an earlier step left out`)});` : ""}
${exportSnippet("sankey-diagram.svg", `"source", "target", "value"`, "layout.links.map(l => [l.source, l.target, l.value])")}
svg_.attr("role", "img").attr("aria-label", "Sankey diagram of " + layout.links.length + " flows between " + layout.nodes.length + " nodes");
`.trim();
}

// ── chord ──────────────────────────────────────────────────────────────────────────

export interface ChordLayout {
  names: string[];
  /** matrix[i][j] is the flow from names[i] to names[j]. */
  matrix: number[][];
}

export function chordMatrix(edges: readonly FlowEdge[]): ChordLayout {
  const names = [...new Set(edges.flatMap((e) => [e.source, e.target]))];
  const index = new Map(names.map((n, i) => [n, i]));
  const matrix = names.map(() => names.map(() => 0));
  for (const e of edges) matrix[index.get(e.source)!][index.get(e.target)!] += e.value;
  return { names, matrix };
}

export function buildChordCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 40);
  const edges = edgesOf(data, keys);
  if (edges.length === 0) return needs("A chord diagram needs a Source on Columns, a Target on Color and a Weight measure with positive values.");
  const chord = chordMatrix(edges);
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 260, minHeight: 260 })}
const names = ${JSON.stringify(chord.names)};
const matrix = ${JSON.stringify(chord.matrix)};
const n = names.length;
const cx = svgWidth / 2, cy = titleH + (svgHeight - titleH) / 2;
const R = Math.max(40, Math.min(svgWidth, svgHeight - titleH) / 2 - 56), band = 12;
// each node's arc is as long as everything that leaves it plus everything that arrives; its slots are laid along it, outgoing flows then incoming
const sizes = names.map((_, i) => d3.sum(matrix[i]) + d3.sum(matrix, row => row[i]));
const total = d3.sum(sizes) || 1;
const gap = Math.min(0.04, (Math.PI * 2) / n / 4);
const unit = (Math.PI * 2 - gap * n) / total;
const groups = [];
let at = 0;
names.forEach((name, i) => { groups.push({ name, i, start: at, end: at + sizes[i] * unit, value: sizes[i] }); at += sizes[i] * unit + gap; });
const cursor = groups.map(gr => gr.start);
const slots = [];
names.forEach((_, i) => names.forEach((__, j) => {
  if (matrix[i][j] > 0) slots.push({ i, j, value: matrix[i][j], s0: 0, s1: 0, t0: 0, t1: 0 });
}));
slots.forEach(s => { s.s0 = cursor[s.i]; cursor[s.i] += s.value * unit; s.s1 = cursor[s.i]; });
slots.forEach(s => { s.t0 = cursor[s.j]; cursor[s.j] += s.value * unit; s.t1 = cursor[s.j]; });
const point = (a, r) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
const ribbon = s => {
  const [a, b, c, d] = [point(s.s0, R - band), point(s.s1, R - band), point(s.t0, R - band), point(s.t1, R - band)];
  const big = x => x > Math.PI ? 1 : 0;
  return "M" + a + " A" + (R - band) + "," + (R - band) + " 0 " + big(s.s1 - s.s0) + " 1 " + b + " Q" + cx + "," + cy + " " + c + " A" + (R - band) + "," + (R - band) + " 0 " + big(s.t1 - s.t0) + " 1 " + d + " Q" + cx + "," + cy + " " + a + "Z";
};
const arc = d3.arc().innerRadius(R - band).outerRadius(R).startAngle(d => d.start).endAngle(d => d.end);
const g = svg_.append("g").attr("class", "chord");
const ribbons = g.selectAll(".chord-ribbon").data(slots).join("path").attr("class", "chord-ribbon interactive-mark")
  .attr("d", ribbon).attr("fill", s => COLORS[s.i % COLORS.length]).attr("fill-opacity", ${op} * 0.55).attr("stroke", s => COLORS[s.i % COLORS.length]).attr("stroke-width", 0.5);
hover(ribbons, s => tipHtml(names[s.i] + " → " + names[s.j], [["Flow", fmt(s.value)]]));
select(ribbons, s => names[s.i], true);
const arcs = g.selectAll(".chord-arc").data(groups).join("path").attr("class", "chord-arc interactive-mark")
  .attr("transform", "translate(" + cx + "," + cy + ")").attr("d", arc).attr("fill", d => COLORS[d.i % COLORS.length]);
hover(arcs, d => tipHtml(d.name, [["Out", fmt(d3.sum(matrix[d.i]))], ["In", fmt(d3.sum(matrix, row => row[d.i]))]]));
select(arcs, d => d.name);
g.selectAll(".chord-label").data(groups).join("text").attr("class", "chord-label")
  .attr("transform", d => { const a = (d.start + d.end) / 2, deg = a * 180 / Math.PI - 90, p = point(a, R + 8); return "translate(" + p + ") rotate(" + deg + ") rotate(" + (deg > 90 ? 180 : 0) + ")"; })
  .attr("text-anchor", d => ((d.start + d.end) / 2) > Math.PI ? "end" : "start").attr("dy", "0.32em")
  .style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}").text(d => d.name);
${exportSnippet("chord-diagram.svg", `"source", "target", "value"`, "slots.map(s => [names[s.i], names[s.j], s.value])")}
svg_.attr("role", "img").attr("aria-label", "Chord diagram of flows between " + n + " nodes");
`.trim();
}
