// The editor's working copy as text, and text back into the editor. The definition view shows exactly what Export would write for
// what is on the canvas right now (saved or not), and lets it be edited: applying the text puts the result on the canvas, UNSAVED,
// after the same checks an import makes — a file that is too large, malformed, from a newer format or using steps this DLWAY doesn't have
// is refused with the reason and the canvas is left as it was.
//
// The one difference from an import is trust. An import drops every code step's trust (code from a file must be read and trusted
// here). Here the code is the person's own, so a step that was trusted keeps its trust — but the trust is a hash of the code,
// the runtime, the files and the packages, so ANY change to them in the text makes it untrusted again by itself.

import type { PipelineDefinition, PipelineEdge, PipelineNode, PipelineParameter } from "../types";
import { buildPipelineExport, serializePipelineExport } from "./exportDefinition";
import { nodesFromFile, readPipelineFile } from "./importDefinition";
import { normalizeCanvas, type CanvasObjects } from "../canvasObjects";

export interface WorkingCopy {
  name: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameters: PipelineParameter[];
  layout: Record<string, { x: number; y: number }>;
  canvas?: CanvasObjects;
}

/** What Export would write for the canvas as it is, as text. */
export async function workingCopyText(projectId: string, working: WorkingCopy): Promise<string> {
  const definition: PipelineDefinition = {
    id: "working-copy",
    projectId,
    name: working.name,
    schemaVersion: 1,
    draft: { nodes: working.nodes, edges: working.edges, parameters: working.parameters, layout: working.layout, ...(working.canvas ? { canvas: working.canvas } : {}), contentHash: "", savedAt: 0 },
    createdAt: 0,
    updatedAt: 0,
    archived: false,
  };
  const built = await buildPipelineExport(projectId, definition, new Date(0));
  if (!built.ok) throw new Error(built.message);
  return serializePipelineExport(built.file);
}

export type AppliedText =
  | { ok: true; name: string; nodes: PipelineNode[]; edges: PipelineEdge[]; parameters: PipelineParameter[]; layout: Record<string, { x: number; y: number }>; canvas: CanvasObjects; notes: string[] }
  | { ok: false; message: string };

/** Reads text written by `workingCopyText` (or an Export file) as a replacement working copy. Nothing is saved; `current` is only for keeping trust. */
export async function applyDefinitionText(projectId: string, text: string, current: Pick<WorkingCopy, "nodes">): Promise<AppliedText> {
  const read = await readPipelineFile(text);
  if (!read.ok) return read;
  const notes: string[] = [];
  const fresh = nodesFromFile(read.file, projectId, notes);
  const before = new Map(current.nodes.map((n) => [n.id, n]));
  const nodes = fresh.map((node) => {
    const earlier = before.get(node.id);
    const trust = (earlier?.config as { trust?: unknown } | undefined)?.trust;
    // Only the same step (same id, same kind) keeps it; whether it still APPLIES is decided by the hash it carries.
    if (trust === undefined || !earlier || earlier.operationId !== node.operationId) return node;
    return { ...node, config: { ...(node.config as Record<string, unknown>), trust } };
  });
  const ids = new Set(nodes.map((n) => n.id));
  const layout = Object.fromEntries(Object.entries(read.file.layout ?? {}).filter(([id]) => ids.has(id)));

  // The same whole-graph checks an import reports, so a mistake is found before it is saved.
  const { validatePipelineGraph } = await import("../graph/validate");
  const { validateNodeConfigs } = await import("../graph/validateNodes");
  const edges: PipelineEdge[] = read.file.edges.map((e) => ({ ...e }));
  const parameters = (read.file.parameters ?? []) as PipelineParameter[];
  const graph = validatePipelineGraph({ id: "preview", projectId, definitionId: "preview", revisionNumber: 0, contentHash: "", nodes, edges, dependencySnapshots: [], requiredCapabilities: [], createdAt: 0 });
  const found = [...graph.issues, ...(await validateNodeConfigs(nodes, edges))].map((issue) => `${issue.severity}: ${issue.message}`);
  notes.push(...found.slice(0, 20));
  if (found.length > 20) notes.push(`…and ${found.length - 20} more.`);

  return { ok: true, name: read.file.pipeline.name, nodes, edges, parameters, layout, canvas: normalizeCanvas(read.file.canvas as Partial<CanvasObjects> | undefined, ids), notes };
}
