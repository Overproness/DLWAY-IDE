// What differs between two runs (M5, §4.4): the settings that changed, the layers added, removed or changed, the data, the environment, the script and the results. Pure: two descriptions in,
// the differences out.

import type { RunRow } from "./index";

export interface SettingChange {
  key: string;
  a: string | number | boolean | null;
  b: string | number | boolean | null;
}

/** The settings whose value is not the same in the two, with `null` where one side has none. */
export function diffParams(a: RunRow["params"], b: RunRow["params"]): SettingChange[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return keys.filter((key) => a[key] !== b[key]).map((key) => ({ key, a: a[key] ?? null, b: b[key] ?? null }));
}

interface GraphNode {
  id?: unknown;
  type?: unknown;
  config?: Record<string, unknown>;
}

export interface GraphDiff {
  added: { id: string; type: string }[];
  removed: { id: string; type: string }[];
  changed: { id: string; type: string; fields: SettingChange[] }[];
  /** Layers whose id is the same but whose type is not. */
  retyped: { id: string; a: string; b: string }[];
}

/** The layers of two designs, matched by id: added, removed and changed (with the fields that changed). */
export function diffGraphs(a: readonly GraphNode[], b: readonly GraphNode[]): GraphDiff {
  const read = (nodes: readonly GraphNode[]) => new Map(nodes.filter((n) => typeof n.id === "string").map((n) => [n.id as string, n]));
  const left = read(a);
  const right = read(b);
  const out: GraphDiff = { added: [], removed: [], changed: [], retyped: [] };
  for (const [id, node] of right) if (!left.has(id)) out.added.push({ id, type: String(node.type) });
  for (const [id, node] of left) {
    const other = right.get(id);
    if (!other) {
      out.removed.push({ id, type: String(node.type) });
      continue;
    }
    if (node.type !== other.type) {
      out.retyped.push({ id, a: String(node.type), b: String(other.type) });
      continue;
    }
    const fields = diffParams(flat(node.config), flat(other.config));
    if (fields.length > 0) out.changed.push({ id, type: String(node.type), fields });
  }
  return out;
}

function flat(config: Record<string, unknown> | undefined): RunRow["params"] {
  const out: RunRow["params"] = {};
  for (const [key, value] of Object.entries(config ?? {})) if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") out[key] = value;
  return out;
}

export interface MetricDelta {
  metric: string;
  a: number | null;
  b: number | null;
  /** B minus A. */
  delta: number | null;
}

export function diffMetrics(a: RunRow["metrics"], b: RunRow["metrics"]): MetricDelta[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().map((metric) => ({ metric, a: a[metric] ?? null, b: b[metric] ?? null, delta: a[metric] !== undefined && b[metric] !== undefined ? b[metric] - a[metric] : null }));
}

export interface LineChange {
  kind: "same" | "added" | "removed";
  text: string;
}

/** A line diff of two texts (the longest common run of lines kept, the rest added or removed). For the stored scripts of two runs. */
export function diffLines(a: string, b: string): LineChange[] {
  const x = a.split("\n");
  const y = b.split("\n");
  const rows = x.length + 1;
  const cols = y.length + 1;
  // the longest common subsequence of lines, by length from the end
  const lcs = Array.from({ length: rows }, () => new Uint32Array(cols));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: LineChange[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      out.push({ kind: "same", text: x[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ kind: "removed", text: x[i++] });
    else out.push({ kind: "added", text: y[j++] });
  }
  while (i < x.length) out.push({ kind: "removed", text: x[i++] });
  while (j < y.length) out.push({ kind: "added", text: y[j++] });
  return out;
}

export interface EnvironmentChange {
  field: "backend" | "device";
  a: string | null;
  b: string | null;
}

export function diffRuntime(a: RunRow["runtime"], b: RunRow["runtime"]): EnvironmentChange[] {
  const out: EnvironmentChange[] = [];
  if ((a?.backend ?? null) !== (b?.backend ?? null)) out.push({ field: "backend", a: a?.backend ?? null, b: b?.backend ?? null });
  if ((a?.device ?? null) !== (b?.device ?? null)) out.push({ field: "device", a: a?.device ?? null, b: b?.device ?? null });
  return out;
}
