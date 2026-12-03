// Copy and paste of pipeline steps. A copy is the text Export would write for the steps that were selected — the same file format,
// so what is copied can be pasted into this pipeline, another pipeline or another project, kept as a file, or imported as a pipeline
// of its own. A paste reads such text with the checks an import makes (size, shape, format version, steps this DLWAY has) and adds
// its steps to the pipeline being edited, unsaved.
//
// Trust follows the definition view's rule: code from text is not trusted, except that a pasted step whose original is still in this
// pipeline keeps the original's trust — which is a hash of the code, so it applies only if the code is unchanged.

import { offsetForPaste, type Area } from "@/lib/studio/canvasPlacement";
import type { PipelineEdge, PipelineNode, PipelineParameter } from "../types";
import { exportFileOf, serializePipelineExport } from "./exportDefinition";
import { nodesFromFile, readPipelineFile } from "./importDefinition";

export interface StepsWorkingCopy {
  name: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameters: PipelineParameter[];
  layout: Record<string, { x: number; y: number }>;
}

/** Room a step takes on the canvas, near enough. */
const STEP_SIZE = { width: 200, height: 96 };
/** Where steps go that came with no positions: in a row, left to right. */
const COLUMN_WIDTH = 260;

/** The chosen steps, the wires between them and the parameters they are bound to, as text. Null with nothing chosen. */
export function copyStepsText(projectId: string, working: StepsWorkingCopy, ids: ReadonlySet<string>): string | null {
  const nodes = working.nodes.filter((node) => ids.has(node.id));
  if (nodes.length === 0) return null;
  const bound = new Set(nodes.flatMap((node) => Object.values(node.parameterBindings ?? {})));
  const file = exportFileOf(
    projectId,
    { name: working.name.trim() || "Untitled pipeline", showing: "draft" },
    {
      nodes,
      edges: working.edges.filter((edge) => ids.has(edge.sourceNodeId) && ids.has(edge.targetNodeId)),
      parameters: working.parameters.filter((parameter) => bound.has(parameter.name)),
      layout: Object.fromEntries(Object.entries(working.layout).filter(([id]) => ids.has(id))),
    },
  );
  return serializePipelineExport(file);
}

export interface PastePlace {
  center: { x: number; y: number };
  within?: Area | null;
  /** A new step id, one per call. */
  newId: () => string;
}

export type PastedSteps =
  | {
      ok: true;
      /** The steps to add, under new ids. */
      nodes: PipelineNode[];
      /** The wires between them. */
      edges: PipelineEdge[];
      /** Where each new step goes. */
      layout: Record<string, { x: number; y: number }>;
      /** The pipeline's parameters after the paste: its own, plus the ones the pasted steps brought. */
      parameters: PipelineParameter[];
      notes: string[];
    }
  | { ok: false; message: string };

/** Reads clipboard text and works out what adding its steps to `working` means. Nothing is changed or saved. */
export async function pasteStepsText(projectId: string, text: string, working: StepsWorkingCopy, place: PastePlace): Promise<PastedSteps> {
  const read = await readPipelineFile(text);
  if (!read.ok) return read;
  const notes: string[] = [];
  const fresh = nodesFromFile(read.file, projectId, notes);

  const originals = new Map(working.nodes.map((node) => [node.id, node]));
  const idMap = new Map<string, string>();
  const nodes = fresh.map((node) => {
    const id = place.newId();
    idMap.set(node.id, id);
    const original = originals.get(node.id);
    const trust = (original?.config as { trust?: unknown } | undefined)?.trust;
    const keepsTrust = trust !== undefined && original?.operationId === node.operationId;
    return { ...node, id, config: keepsTrust ? { ...(node.config as Record<string, unknown>), trust } : node.config };
  });
  const edges: PipelineEdge[] = read.file.edges.map((edge) => ({ ...edge, sourceNodeId: idMap.get(edge.sourceNodeId)!, targetNodeId: idMap.get(edge.targetNodeId)! }));

  // A parameter the pasted steps are bound to comes along, unless this pipeline has one by that name: then the steps use this one.
  const parameters = [...working.parameters];
  for (const parameter of (read.file.parameters ?? []) as PipelineParameter[]) {
    const mine = parameters.find((own) => own.name === parameter.name);
    if (!mine) parameters.push(parameter);
    else if (mine.type !== parameter.type) notes.push(`This pipeline already has a parameter "${parameter.name}" of another type (${mine.type}); the pasted steps are bound to it, check their settings.`);
  }
  const known = new Set(parameters.map((parameter) => parameter.name));
  for (const node of nodes) {
    const missing = Object.values(node.parameterBindings ?? {}).filter((name) => !known.has(name));
    if (missing.length > 0) notes.push(`A pasted step is bound to ${missing.map((name) => `"${name}"`).join(", ")}, which this pipeline does not have.`);
  }

  const copied = read.file.layout ?? {};
  const boxes = fresh.map((node, index) => ({ ...(copied[node.id] ?? { x: index * COLUMN_WIDTH, y: 0 }), ...STEP_SIZE }));
  const { dx, dy } = offsetForPaste(boxes, place.center, { within: place.within, taken: Object.values(working.layout) });
  const layout = Object.fromEntries(nodes.map((node, index) => [node.id, { x: Math.round(boxes[index].x + dx), y: Math.round(boxes[index].y + dy) }]));

  return { ok: true, nodes, edges, layout, parameters, notes };
}
