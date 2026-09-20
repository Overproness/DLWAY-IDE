// DVC Integration — JobSpec builders for every `dvc` CLI command this
// module drives through the shared module job runner, plus pure helpers
// (dag→layout, byte formatting) used by the panel's views.

import type { JobSpec } from '../../../domain/modules/jobs';
import type { DvcDag } from '../../../domain/modules/dvc';

// --- JobSpec builders --------------------------------------------------

export function buildInitJobSpec(root: string): Omit<JobSpec, 'module_id'> {
    return { label: 'dvc init', program: 'dvc', args: ['init'], cwd: root };
}

export function buildAddJobSpec(root: string, path: string): Omit<JobSpec, 'module_id'> {
    return { label: `dvc add ${path}`, program: 'dvc', args: ['add', path], cwd: root };
}

export function buildPushJobSpec(root: string, remote?: string, target?: string): Omit<JobSpec, 'module_id'> {
    const args = ['push', ...(remote ? ['-r', remote] : []), ...(target ? [target] : [])];
    return { label: target ? `dvc push ${target}` : remote ? `dvc push (${remote})` : 'dvc push', program: 'dvc', args, cwd: root };
}

export function buildPullJobSpec(root: string, remote?: string, target?: string): Omit<JobSpec, 'module_id'> {
    const args = ['pull', ...(remote ? ['-r', remote] : []), ...(target ? [target] : [])];
    return { label: target ? `dvc pull ${target}` : remote ? `dvc pull (${remote})` : 'dvc pull', program: 'dvc', args, cwd: root };
}

export function buildFetchJobSpec(root: string, remote?: string): Omit<JobSpec, 'module_id'> {
    const args = ['fetch', ...(remote ? ['-r', remote] : [])];
    return { label: remote ? `dvc fetch (${remote})` : 'dvc fetch', program: 'dvc', args, cwd: root };
}

export function buildStatusJobSpec(root: string): Omit<JobSpec, 'module_id'> {
    return { label: 'dvc status', program: 'dvc', args: ['status', '--json'], cwd: root };
}

export function buildDataStatusJobSpec(root: string): Omit<JobSpec, 'module_id'> {
    return { label: 'dvc data status', program: 'dvc', args: ['data', 'status', '--json'], cwd: root };
}

export function buildDagJobSpec(root: string): Omit<JobSpec, 'module_id'> {
    return { label: 'dvc dag', program: 'dvc', args: ['dag', '--json'], cwd: root };
}

export function buildMetricsJobSpec(root: string): Omit<JobSpec, 'module_id'> {
    return { label: 'dvc metrics show', program: 'dvc', args: ['metrics', 'show', '--json'], cwd: root };
}

export function buildRemoteAddJobSpec(root: string, name: string, url: string, asDefault: boolean): Omit<JobSpec, 'module_id'> {
    const args = ['remote', 'add', ...(asDefault ? ['-d'] : []), name, url];
    return { label: `dvc remote add ${name}`, program: 'dvc', args, cwd: root };
}

export function buildRemoteDefaultJobSpec(root: string, name: string): Omit<JobSpec, 'module_id'> {
    return { label: `dvc remote default ${name}`, program: 'dvc', args: ['remote', 'default', name], cwd: root };
}

// --- dag -> layout (pure, testable — no reactflow import needed here) --

export interface DagLayoutNode {
    id: string;
    label: string;
    x: number;
    y: number;
}

export interface DagLayoutEdge {
    id: string;
    source: string;
    target: string;
}

export interface DagLayout {
    nodes: DagLayoutNode[];
    edges: DagLayoutEdge[];
}

const COL_WIDTH = 200;
const ROW_HEIGHT = 90;

/** Assigns each stage a column via longest-path leveling (Kahn's algorithm
 * with level-relaxation), so `a -> b -> c` never overlaps `a -> c`. Stages
 * unreachable from a root (a cycle, which `dvc dag` should never produce)
 * default to column 0 rather than being dropped. */
export function layoutDag(dag: DvcDag): DagLayout {
    const nodes = dag.nodes;
    const nodeSet = new Set(nodes);
    const adjacency = new Map<string, string[]>(nodes.map((n) => [n, []]));
    const indegree = new Map<string, number>(nodes.map((n) => [n, 0]));

    for (const [from, to] of dag.edges) {
        if (!nodeSet.has(from) || !nodeSet.has(to)) continue;
        adjacency.get(from)!.push(to);
        indegree.set(to, (indegree.get(to) ?? 0) + 1);
    }

    const level = new Map<string, number>();
    const remaining = new Map(indegree);
    const queue = nodes.filter((n) => (indegree.get(n) ?? 0) === 0);
    queue.forEach((n) => level.set(n, 0));

    while (queue.length > 0) {
        const n = queue.shift()!;
        for (const next of adjacency.get(n) ?? []) {
            const candidate = (level.get(n) ?? 0) + 1;
            if ((level.get(next) ?? -1) < candidate) level.set(next, candidate);
            remaining.set(next, (remaining.get(next) ?? 0) - 1);
            if (remaining.get(next) === 0) queue.push(next);
        }
    }

    const byLevel = new Map<number, string[]>();
    for (const n of nodes) {
        const lv = level.get(n) ?? 0;
        if (!byLevel.has(lv)) byLevel.set(lv, []);
        byLevel.get(lv)!.push(n);
    }

    const outNodes: DagLayoutNode[] = [];
    for (const [lv, names] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
        names.forEach((name, i) => outNodes.push({ id: name, label: name, x: lv * COL_WIDTH, y: i * ROW_HEIGHT }));
    }
    const outEdges: DagLayoutEdge[] = dag.edges
        .filter(([from, to]) => nodeSet.has(from) && nodeSet.has(to))
        .map(([from, to], i) => ({ id: `e-${i}-${from}-${to}`, source: from, target: to }));

    return { nodes: outNodes, edges: outEdges };
}

// --- misc formatting -----------------------------------------------------

export function formatBytes(bytes?: number): string {
    if (bytes === undefined || bytes === null) return '—';
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value.toFixed(1)} ${units[unit]}`;
}
