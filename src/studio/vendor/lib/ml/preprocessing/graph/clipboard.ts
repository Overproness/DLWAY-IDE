// Copy and paste for the PrepFlow canvas: a selection of nodes as text, and that text set down in a
// graph again — the same one, or another project's. Pure; the canvas (PrepFlowCanvas.tsx) and the
// store (prepFlowStore.ts) apply the result.
//
// A step or an output is copied as itself and pasted as a new node. A source node is not a thing of
// its own but a dataset attached to the workflow, so it is pasted by what it stands for: onto the
// same dataset's source when that is attached here already, as a newly attached source when the
// project has the dataset, and not at all otherwise (the wires from it go with it).

import type { Edge } from "@xyflow/react";
import { offsetForPaste, type Area } from "@/lib/studio/canvasPlacement";
import type { PrepFlowNode } from "./types";

export const PREPFLOW_CLIP_FORMAT = "dlway-prepflow";
export const PREPFLOW_CLIP_VERSION = 1;

type ClipNode =
  | { id: string; kind: "source"; x: number; y: number; datasetId: string; datasetName: string }
  | { id: string; kind: "step"; x: number; y: number; transformId: string; params: Record<string, unknown>; enabled: boolean; label?: string; configured: boolean }
  | { id: string; kind: "output"; x: number; y: number; name: string };

interface ClipEdge {
  source: string;
  sourceHandle: string | null;
  target: string;
  targetHandle: string | null;
}

export interface PrepFlowClip {
  format: typeof PREPFLOW_CLIP_FORMAT;
  formatVersion: number;
  nodes: ClipNode[];
  edges: ClipEdge[];
}

/** Room a node takes on the canvas when React Flow has not measured it. */
const NODE_SIZE = { width: 190, height: 72 };

/** The given nodes and the wires between them, as clipboard text. Null with nothing to copy. */
export function copyNodesText(nodes: readonly PrepFlowNode[], edges: readonly Edge[], ids: ReadonlySet<string>): string | null {
  const picked = nodes.filter((node) => ids.has(node.id));
  if (picked.length === 0) return null;
  const clip: PrepFlowClip = {
    format: PREPFLOW_CLIP_FORMAT,
    formatVersion: PREPFLOW_CLIP_VERSION,
    nodes: picked.map((node): ClipNode => {
      const at = { id: node.id, x: Math.round(node.position.x), y: Math.round(node.position.y) };
      const data = node.data;
      if (data.kind === "source") return { ...at, kind: "source", datasetId: data.datasetId, datasetName: data.datasetName };
      if (data.kind === "output") return { ...at, kind: "output", name: data.name };
      return {
        ...at,
        kind: "step",
        transformId: data.transformId,
        params: data.params,
        enabled: data.enabled,
        ...(data.label ? { label: data.label } : {}),
        configured: data.status !== "not_configured",
      };
    }),
    edges: edges
      .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
      .map((edge) => ({ source: edge.source, sourceHandle: edge.sourceHandle ?? null, target: edge.target, targetHandle: edge.targetHandle ?? null })),
  };
  return JSON.stringify(clip, null, 2);
}

export type ParsedClip = { ok: true; clip: PrepFlowClip } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const finite = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Reads clipboard text back into a clip, keeping only what is well formed. */
export function parseClipText(text: string): ParsedClip {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "The clipboard does not hold PrepFlow nodes." };
  }
  if (!isRecord(parsed) || parsed.format !== PREPFLOW_CLIP_FORMAT || !Array.isArray(parsed.nodes)) {
    return { ok: false, error: "The clipboard does not hold PrepFlow nodes." };
  }
  if (typeof parsed.formatVersion === "number" && parsed.formatVersion > PREPFLOW_CLIP_VERSION) {
    return { ok: false, error: "These nodes were copied from a newer version of DLWAY." };
  }
  const nodes: ClipNode[] = [];
  const ids = new Set<string>();
  for (const raw of parsed.nodes) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id || ids.has(raw.id)) continue;
    const at = { id: raw.id, x: finite(raw.x), y: finite(raw.y) };
    if (raw.kind === "source" && typeof raw.datasetId === "string" && raw.datasetId) {
      nodes.push({ ...at, kind: "source", datasetId: raw.datasetId, datasetName: typeof raw.datasetName === "string" ? raw.datasetName : raw.datasetId });
    } else if (raw.kind === "step" && typeof raw.transformId === "string" && raw.transformId) {
      nodes.push({
        ...at,
        kind: "step",
        transformId: raw.transformId,
        params: isRecord(raw.params) ? raw.params : {},
        enabled: raw.enabled !== false,
        ...(typeof raw.label === "string" && raw.label ? { label: raw.label } : {}),
        configured: raw.configured === true,
      });
    } else if (raw.kind === "output") {
      nodes.push({ ...at, kind: "output", name: typeof raw.name === "string" ? raw.name : "Output" });
    } else {
      continue;
    }
    ids.add(raw.id);
  }
  if (nodes.length === 0) return { ok: false, error: "There are no nodes in what was copied." };
  const edges: ClipEdge[] = [];
  for (const raw of Array.isArray(parsed.edges) ? parsed.edges : []) {
    if (!isRecord(raw) || typeof raw.source !== "string" || typeof raw.target !== "string" || !ids.has(raw.source) || !ids.has(raw.target) || raw.source === raw.target) continue;
    edges.push({
      source: raw.source,
      sourceHandle: typeof raw.sourceHandle === "string" ? raw.sourceHandle : null,
      target: raw.target,
      targetHandle: typeof raw.targetHandle === "string" ? raw.targetHandle : null,
    });
  }
  return { ok: true, clip: { format: PREPFLOW_CLIP_FORMAT, formatVersion: PREPFLOW_CLIP_VERSION, nodes, edges } };
}

export interface PasteTarget {
  nodes: readonly PrepFlowNode[];
  attachedDatasetIds: readonly string[];
  /** The datasets this project has, by id. */
  datasetNames: ReadonlyMap<string, string>;
  /** Whether a transform is one this DLWAY has. */
  knownTransform: (transformId: string) => boolean;
}

export interface PastePlace {
  center: { x: number; y: number };
  within?: Area | null;
  /** A new unique id fragment, one per call. */
  newId: () => string;
}

export interface PasteResult {
  /** New step and output nodes. */
  nodes: PrepFlowNode[];
  edges: Edge[];
  /** Datasets to attach, each becoming a source node at its position. */
  attach: { datasetId: string; datasetName: string; position: { x: number; y: number } }[];
  /** Every node the paste put on the canvas or connected to, to select: the new ones and the sources it used. */
  placed: string[];
  /** Names of copied datasets this project does not have. */
  missingDatasets: string[];
  /** Kinds of step this DLWAY does not have. */
  unknownSteps: string[];
}

const sourceNodeId = (datasetId: string) => `source-${datasetId}`;

/** What setting `clip` down in a graph adds to it. Nothing here changes the graph. */
export function pasteClip(clip: PrepFlowClip, target: PasteTarget, place: PastePlace): PasteResult {
  const attached = new Set(target.attachedDatasetIds);
  const idMap = new Map<string, string>();
  const missingDatasets: string[] = [];
  const unknownSteps: string[] = [];
  const reused: string[] = [];
  /** Clip nodes that become something new on the canvas, with the id they will have. */
  const incoming: { node: ClipNode; id: string }[] = [];

  for (const node of clip.nodes) {
    if (node.kind === "source") {
      if (attached.has(node.datasetId)) {
        idMap.set(node.id, sourceNodeId(node.datasetId));
        reused.push(sourceNodeId(node.datasetId));
      } else if (target.datasetNames.has(node.datasetId)) {
        idMap.set(node.id, sourceNodeId(node.datasetId));
        attached.add(node.datasetId);
        incoming.push({ node, id: sourceNodeId(node.datasetId) });
      } else {
        missingDatasets.push(node.datasetName);
      }
      continue;
    }
    if (node.kind === "step" && !target.knownTransform(node.transformId)) {
      if (!unknownSteps.includes(node.transformId)) unknownSteps.push(node.transformId);
      continue;
    }
    const id = `${node.kind}-${place.newId()}`;
    idMap.set(node.id, id);
    incoming.push({ node, id });
  }

  const { dx, dy } = offsetForPaste(
    incoming.map(({ node }) => ({ x: node.x, y: node.y, ...NODE_SIZE })),
    place.center,
    { within: place.within, taken: target.nodes.map((node) => node.position) },
  );

  const nodes: PrepFlowNode[] = [];
  const attach: PasteResult["attach"] = [];
  for (const { node, id } of incoming) {
    const position = { x: node.x + dx, y: node.y + dy };
    if (node.kind === "source") {
      attach.push({ datasetId: node.datasetId, datasetName: target.datasetNames.get(node.datasetId) ?? node.datasetName, position });
    } else if (node.kind === "output") {
      nodes.push({ id, type: "output", position, data: { kind: "output", name: node.name } });
    } else {
      nodes.push({
        id,
        type: "step",
        position,
        data: {
          kind: "step",
          transformId: node.transformId,
          params: node.params,
          enabled: node.enabled,
          ...(node.label ? { label: node.label } : {}),
          // A pasted step has not run here; whether it was set up carries over.
          status: node.configured ? "configured" : "not_configured",
        },
      });
    }
  }

  const edges: Edge[] = [];
  for (const edge of clip.edges) {
    const source = idMap.get(edge.source);
    const targetId = idMap.get(edge.target);
    if (!source || !targetId) continue;
    edges.push({ id: `edge-${place.newId()}`, source, target: targetId, sourceHandle: edge.sourceHandle, targetHandle: edge.targetHandle, animated: false });
  }

  return { nodes, edges, attach, placed: [...incoming.map(({ id }) => id), ...reused], missingDatasets, unknownSteps };
}
