// Pure Database Query Optimizer helpers: plan-tree flattening (depth/order
// for the reactflow layout, cost-relative heat color), a client-side
// statement-classifier mirror (pre-disables Analyze before the backend's
// authoritative sqlparser check even runs), and recommendation sorting.

import type { IndexRec, PlanNode } from '../../../domain/modules/dbOptimizer';

export function formatMs(ms: number): string {
    if (ms < 1) return `${(ms * 1000).toFixed(0)}µs`;
    if (ms < 1000) return `${ms.toFixed(ms < 10 ? 2 : 1)}ms`;
    return `${(ms / 1000).toFixed(2)}s`;
}

export function formatRows(rows: number): string {
    if (rows < 1000) return rows.toFixed(0);
    if (rows < 1_000_000) return `${(rows / 1000).toFixed(1)}K`;
    return `${(rows / 1_000_000).toFixed(1)}M`;
}

export interface PlanLayoutNode {
    id: string;
    parentId: string | null;
    depth: number;
    order: number;
    label: string;
    relation: string | null;
    costTotal: number;
    rows: number;
    actualMs: number | null;
    actualRows: number | null;
    heat: number;
    warnings: string[];
    hasWarnings: boolean;
}

function maxCostIn(node: PlanNode): number {
    return Math.max(node.cost.total, ...node.children.map(maxCostIn), 0);
}

/** Flattens a plan tree into layout-ready nodes: `depth` picks the column,
 * `order` (a pre-order visit index) picks the row, and `heat` is the
 * node's cost relative to the most expensive node in the whole tree. */
export function flattenPlan(root: PlanNode): PlanLayoutNode[] {
    const maxCost = maxCostIn(root);
    const out: PlanLayoutNode[] = [];
    let orderCounter = 0;

    function visit(node: PlanNode, parentId: string | null, depth: number): void {
        const heat = maxCost > 0 ? Math.min(1, node.cost.total / maxCost) : 0;
        out.push({
            id: node.id,
            parentId,
            depth,
            order: orderCounter++,
            label: node.node_type,
            relation: node.relation ?? null,
            costTotal: node.cost.total,
            rows: node.rows,
            actualMs: node.actual_ms ?? null,
            actualRows: node.actual_rows ?? null,
            heat,
            warnings: node.warnings,
            hasWarnings: node.warnings.length > 0,
        });
        for (const child of node.children) visit(child, node.id, depth + 1);
    }

    visit(root, null, 0);
    return out;
}

/** Parent->children edges implied by `flattenPlan`'s output, for a
 * reactflow-style edge list. */
export function planEdges(nodes: PlanLayoutNode[]): Array<{ id: string; source: string; target: string }> {
    return nodes.filter((n) => n.parentId != null).map((n) => ({ id: `${n.parentId}->${n.id}`, source: n.parentId as string, target: n.id }));
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

const GREEN: [number, number, number] = [0x4a, 0xde, 0x80];
const YELLOW: [number, number, number] = [0xfb, 0xbf, 0x24];
const RED: [number, number, number] = [0xf8, 0x71, 0x71];

/** Cost-relative heat color: green (cheap) -> yellow -> red (most
 * expensive node in the plan). Matches the app's status palette stops
 * (--color-accent-green/yellow/red) rather than a generic rainbow ramp. */
export function heatColor(heat: number): string {
    const clamped = Math.max(0, Math.min(1, heat));
    const [from, to, t] = clamped < 0.5 ? [GREEN, YELLOW, clamped * 2] : [YELLOW, RED, (clamped - 0.5) * 2];
    const r = Math.round(lerp(from[0], to[0], t));
    const g = Math.round(lerp(from[1], to[1], t));
    const b = Math.round(lerp(from[2], to[2], t));
    return `rgb(${r}, ${g}, ${b})`;
}

/** Best-effort client-side mirror of the backend's sqlparser-based
 * single-SELECT classifier — used only to pre-disable the Analyze button
 * before the round-trip. The backend's AST check is the real guard; this
 * is deliberately conservative (rejects on any ambiguity) since being
 * wrong here only costs a disabled button, never a safety bypass. */
export function looksLikeSingleSelect(sql: string): boolean {
    const trimmed = sql.trim();
    if (!trimmed) return false;
    const withoutTrailingSemi = trimmed.replace(/;\s*$/, '');
    if (withoutTrailingSemi.includes(';')) return false;
    const upper = withoutTrailingSemi.toUpperCase();
    return upper.startsWith('SELECT') || upper.startsWith('WITH');
}

const SEVERITY_RANK: Record<IndexRec['severity'], number> = { high: 3, medium: 2, low: 1 };

export function sortRecommendations(recs: IndexRec[]): IndexRec[] {
    return [...recs].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
}
