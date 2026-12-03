// What a pipeline's canvas holds besides its steps: annotations (coloured boxes with text, to explain a part of the picture) and groups of steps that can be collapsed into one box. Neither is part of what the pipeline
// does — a revision is the same with or without them, and collapsing a group changes the picture, not the run — so they are kept with the working copy beside the positions of the steps.
import type { PipelineEdge } from "./types";

export const ANNOTATION_COLORS = ["yellow", "blue", "green", "pink", "grey"] as const;
export type AnnotationColor = (typeof ANNOTATION_COLORS)[number];

export interface PipelineAnnotation {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: AnnotationColor;
  text: string;
}

export interface PipelineGroup {
  id: string;
  name: string;
  /** The steps in the group. A step is in one group at most. */
  nodeIds: string[];
  /** Drawn as one box instead of its steps. */
  collapsed?: boolean;
}

export interface CanvasObjects {
  annotations: PipelineAnnotation[];
  groups: PipelineGroup[];
}

export const EMPTY_CANVAS: CanvasObjects = { annotations: [], groups: [] };
export const MAX_ANNOTATIONS = 100;
export const MAX_GROUPS = 50;
export const ANNOTATION_TEXT_MAX = 2000;
export const GROUP_NAME_MAX = 80;

const finite = (n: unknown, fallback: number): number => (typeof n === "number" && Number.isFinite(n) ? n : fallback);

/** Annotations as they are kept: a known colour, a size that can be seen, text of a sensible length, no repeated id. */
export function normalizeAnnotations(list: readonly Partial<PipelineAnnotation>[] | undefined): PipelineAnnotation[] {
  const seen = new Set<string>();
  const out: PipelineAnnotation[] = [];
  for (const a of list ?? []) {
    if (!a || typeof a.id !== "string" || a.id === "" || seen.has(a.id)) continue;
    seen.add(a.id);
    out.push({
      id: a.id,
      x: Math.round(finite(a.x, 0)),
      y: Math.round(finite(a.y, 0)),
      width: Math.max(80, Math.round(finite(a.width, 220))),
      height: Math.max(40, Math.round(finite(a.height, 120))),
      color: (ANNOTATION_COLORS as readonly string[]).includes(a.color ?? "") ? (a.color as AnnotationColor) : "yellow",
      text: String(a.text ?? "").slice(0, ANNOTATION_TEXT_MAX),
    });
    if (out.length >= MAX_ANNOTATIONS) break;
  }
  return out;
}

/** Groups as they are kept: only steps that exist, a step in one group at most (the first to claim it), and at least two steps (one step is not a group). */
export function normalizeGroups(list: readonly Partial<PipelineGroup>[] | undefined, existing: ReadonlySet<string> | readonly string[]): PipelineGroup[] {
  const alive = existing instanceof Set ? existing : new Set(existing);
  const claimed = new Set<string>();
  const seen = new Set<string>();
  const out: PipelineGroup[] = [];
  for (const g of list ?? []) {
    if (!g || typeof g.id !== "string" || g.id === "" || seen.has(g.id)) continue;
    const ids = [...new Set(g.nodeIds ?? [])].filter((id) => alive.has(id) && !claimed.has(id));
    if (ids.length < 2) continue;
    seen.add(g.id);
    ids.forEach((id) => claimed.add(id));
    out.push({ id: g.id, name: String(g.name ?? "").trim().slice(0, GROUP_NAME_MAX) || "Group", nodeIds: ids, ...(g.collapsed ? { collapsed: true } : {}) });
    if (out.length >= MAX_GROUPS) break;
  }
  return out;
}

export function normalizeCanvas(canvas: Partial<CanvasObjects> | undefined, existing: ReadonlySet<string> | readonly string[]): CanvasObjects {
  return { annotations: normalizeAnnotations(canvas?.annotations), groups: normalizeGroups(canvas?.groups, existing) };
}

/** The groups with these steps made into a new one (the steps leave any group they were in; a group left with one step is dissolved). */
export function groupSteps(groups: readonly PipelineGroup[], nodeIds: readonly string[], id: string, name: string): { groups: PipelineGroup[]; ok: boolean; message: string } {
  const ids = [...new Set(nodeIds)];
  if (ids.length < 2) return { groups: [...groups], ok: false, message: "Select at least two steps to group." };
  if (groups.length >= MAX_GROUPS) return { groups: [...groups], ok: false, message: `A pipeline can have at most ${MAX_GROUPS} groups.` };
  const chosen = new Set(ids);
  const rest = groups.map((g) => ({ ...g, nodeIds: g.nodeIds.filter((n) => !chosen.has(n)) })).filter((g) => g.nodeIds.length >= 2);
  return { groups: [...rest, { id, name: name.trim().slice(0, GROUP_NAME_MAX) || "Group", nodeIds: ids }], ok: true, message: `Grouped ${ids.length} steps.` };
}

/** The group without its box: its steps are on the canvas again, on their own. */
export function ungroup(groups: readonly PipelineGroup[], id: string): PipelineGroup[] {
  return groups.filter((g) => g.id !== id);
}

export function setCollapsed(groups: readonly PipelineGroup[], id: string, collapsed: boolean): PipelineGroup[] {
  return groups.map((g) => (g.id === id ? { ...g, collapsed: collapsed || undefined } : g));
}

/** A port of a collapsed group's box: one of the wires that cross its edge. */
export interface BoxPort {
  /** The handle's id on the box: in:step:port or out:step:port. */
  handle: string;
  /** The step inside and its port, and what the wire runs to. */
  nodeId: string;
  port: string;
}

export interface CollapsedBox {
  groupId: string;
  name: string;
  size: number;
  inputs: BoxPort[];
  outputs: BoxPort[];
}

export interface ViewEdge {
  /** The wire it stands for. */
  edgeKey: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}

export interface CollapsedView {
  /** The steps drawn inside a box and so not drawn themselves. */
  hidden: Set<string>;
  boxes: CollapsedBox[];
  /** Every wire as it is drawn: wires inside a collapsed group are gone, and wires that cross its edge run to its box. */
  edges: ViewEdge[];
}

export const boxId = (groupId: string): string => `group:${groupId}`;
export const edgeKeyOf = (e: Pick<PipelineEdge, "sourceNodeId" | "sourcePort" | "targetNodeId" | "targetPort">): string => [e.sourceNodeId, e.sourcePort, e.targetNodeId, e.targetPort].join("\u0000");

/** What the canvas draws when some groups are collapsed: the boxes (with only the ports that wires use), the steps they hide, and the wires re-run to the boxes. */
export function collapsedView(groups: readonly PipelineGroup[], edges: readonly Pick<PipelineEdge, "sourceNodeId" | "sourcePort" | "targetNodeId" | "targetPort">[]): CollapsedView {
  const collapsed = groups.filter((g) => g.collapsed);
  const groupOf = new Map<string, PipelineGroup>();
  for (const g of collapsed) for (const id of g.nodeIds) groupOf.set(id, g);
  const boxes = new Map<string, CollapsedBox>(collapsed.map((g) => [g.id, { groupId: g.id, name: g.name, size: g.nodeIds.length, inputs: [], outputs: [] }]));
  const viewEdges: ViewEdge[] = [];
  for (const e of edges) {
    const from = groupOf.get(e.sourceNodeId);
    const to = groupOf.get(e.targetNodeId);
    if (from && to && from.id === to.id) continue; // inside the box
    let source = e.sourceNodeId;
    let sourceHandle = e.sourcePort;
    let target = e.targetNodeId;
    let targetHandle = e.targetPort;
    if (from) {
      const handle = `out:${e.sourceNodeId}:${e.sourcePort}`;
      const box = boxes.get(from.id)!;
      if (!box.outputs.some((p) => p.handle === handle)) box.outputs.push({ handle, nodeId: e.sourceNodeId, port: e.sourcePort });
      source = boxId(from.id);
      sourceHandle = handle;
    }
    if (to) {
      const handle = `in:${e.targetNodeId}:${e.targetPort}`;
      const box = boxes.get(to.id)!;
      if (!box.inputs.some((p) => p.handle === handle)) box.inputs.push({ handle, nodeId: e.targetNodeId, port: e.targetPort });
      target = boxId(to.id);
      targetHandle = handle;
    }
    viewEdges.push({ edgeKey: edgeKeyOf(e), source, sourceHandle, target, targetHandle });
  }
  return { hidden: new Set(groupOf.keys()), boxes: [...boxes.values()], edges: viewEdges };
}

/** Where a collapsed group's box is drawn: the middle of its steps. */
export function boxPosition(group: PipelineGroup, positions: Readonly<Record<string, { x: number; y: number }>>): { x: number; y: number } {
  const points = group.nodeIds.map((id) => positions[id]).filter((p): p is { x: number; y: number } => !!p);
  if (points.length === 0) return { x: 0, y: 0 };
  return { x: Math.round(points.reduce((s, p) => s + p.x, 0) / points.length), y: Math.round(points.reduce((s, p) => s + p.y, 0) / points.length) };
}

/** The rectangle around an expanded group's steps, with room for its name. */
export function groupFrame(group: PipelineGroup, positions: Readonly<Record<string, { x: number; y: number }>>, nodeSize = { width: 200, height: 110 }, margin = 24): { x: number; y: number; width: number; height: number } | null {
  const points = group.nodeIds.map((id) => positions[id]).filter((p): p is { x: number; y: number } => !!p);
  if (points.length === 0) return null;
  const left = Math.min(...points.map((p) => p.x)) - margin;
  const top = Math.min(...points.map((p) => p.y)) - margin - 22;
  const right = Math.max(...points.map((p) => p.x)) + nodeSize.width + margin;
  const bottom = Math.max(...points.map((p) => p.y)) + nodeSize.height + margin;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
