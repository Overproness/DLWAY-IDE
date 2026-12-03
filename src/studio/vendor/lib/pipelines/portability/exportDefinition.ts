// Export of a pipeline as a file (plan §13.3, "definition only"). The file holds the steps, their
// settings and how they connect. It does NOT hold the datasets, models or workflows the steps use —
// it names them (`references`) so importing somewhere else can say what is missing — and it never
// holds: the project it came from, the trust given to code, a schedule, run history, or anything
// secret. Deterministic key order makes the file diff-friendly.

import { getAsset } from "@/lib/project-store";
import { stableStringify } from "@/lib/stableStringify";
import { currentGraph } from "../definitions/currentGraph";
import { definitionStatus } from "../definitions/revisionStore";
import { extrasOf } from "../nodeExtras";
import type { CanvasObjects } from "../canvasObjects";
import type { PipelineDefinition, PipelineEdge, PipelineNode, PipelineParameter } from "../types";

export const PIPELINE_EXPORT_FORMAT = "dlway-pipeline";
export const PIPELINE_EXPORT_VERSION = 1;

/** Something a step's settings point at — a dataset, a model, a saved workflow. */
export interface ExportReference {
  step: string;
  /** Where in the step's settings the id was found, e.g. "datasetId" or "sources.source-abc.datasetId". */
  field: string;
  assetId: string;
  assetType: string;
  name: string;
}

export interface PipelineExportFile {
  format: typeof PIPELINE_EXPORT_FORMAT;
  formatVersion: number;
  exportedAt: string;
  contents: "definition-only" | "package";
  pipeline: {
    name: string;
    /** Which version of the pipeline this is: the saved draft, or the published revision. */
    showing: "draft" | "published";
    publishedRevision?: number;
    hasUnpublishedChanges?: boolean;
  };
  nodes: { id: string; operationId: string; operationVersion: number; config: Record<string, unknown>; parameterBindings?: Record<string, string>; timeoutMs?: number; retryPolicy?: { maxAttempts: number; baseDelayMs?: number }; runAfter?: string[]; onFailure?: PipelineNode["onFailure"]; breakpoint?: PipelineNode["breakpoint"]; comment?: string }[];
  edges: PipelineEdge[];
  /** What a run can change (plan §8.4); each step's `parameterBindings` says which of its settings take a parameter's value. */
  parameters: PipelineParameter[];
  layout: Record<string, { x: number; y: number }>;
  /** Annotations and groups of steps on the canvas. */
  canvas?: CanvasObjects;
  references: ExportReference[];
  notice: string;
}

export const EXPORT_NOTICE =
  "Definition only: this file names the datasets, models and workflows its steps use but does not contain them. " +
  "Code steps are never trusted on import, schedules are not exported, database connections are not exported (a step that reads one asks for a " +
  "connection of yours), and nothing here runs until it is imported, reviewed and published.";

/** Settings that belong to one account, by step: a saved database connection is that person's, so a file carrying its id would point
 *  whoever opens it at a connection they don't have (and tell them it exists). The connection's name and the table stay. */
const ACCOUNT_SETTINGS: Record<string, string[]> = { "data.refreshDatabase": ["connectionId"], "data.writeDatabase": ["connectionId"], "files.saveToBucket": ["connectionId"], "data.refreshDrive": ["accountId", "accountLabel"] };

/** Settings with the parts that belong to one project, to one account, or to one person's trust, removed. */
export function scrubConfig(config: unknown, operationId?: string): Record<string, unknown> {
  const { projectId: _projectId, trust: _trust, ...rest } = (config ?? {}) as Record<string, unknown>;
  void _projectId;
  void _trust;
  for (const key of (operationId && ACCOUNT_SETTINGS[operationId]) || []) delete rest[key];
  return rest;
}

/** Every string in the settings that is the id of an asset in the project, with where it was found. */
function findReferences(projectId: string, step: string, value: unknown, path: string, into: ExportReference[]): void {
  if (typeof value === "string") {
    if (value.length < 4) return;
    const asset = getAsset(value, projectId);
    if (asset) into.push({ step, field: path, assetId: asset.id, assetType: asset.type, name: asset.name });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => findReferences(projectId, step, item, `${path}[${i}]`, into));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      findReferences(projectId, step, item, path ? `${path}.${key}` : key, into);
    }
  }
}

export type ExportResult = { ok: true; file: PipelineExportFile } | { ok: false; message: string };

/** The steps and wires an export is made from. */
export interface ExportGraph {
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameters: PipelineParameter[];
  layout: Record<string, { x: number; y: number }>;
  canvas?: CanvasObjects;
}

/** The export file for a graph as it is given, with nothing looked up: what `buildPipelineExport` writes for a saved pipeline, and what
 *  a copy puts on the clipboard for the steps that were selected (clipboard.ts). */
export function exportFileOf(projectId: string, pipeline: PipelineExportFile["pipeline"], graph: ExportGraph, now = new Date()): PipelineExportFile {
  const references: ExportReference[] = [];
  const nodes = graph.nodes.map((node) => {
    const config = scrubConfig(node.config, node.operationId);
    findReferences(projectId, node.id, config, "", references);
    return {
      id: node.id,
      operationId: node.operationId,
      operationVersion: node.operationVersion,
      config,
      ...(node.parameterBindings && Object.keys(node.parameterBindings).length > 0 ? { parameterBindings: node.parameterBindings } : {}),
      ...(node.timeoutMs !== undefined ? { timeoutMs: node.timeoutMs } : {}),
      ...(node.retryPolicy !== undefined ? { retryPolicy: node.retryPolicy } : {}),
      ...extrasOf(node),
    };
  });
  references.sort((a, b) => (a.step + a.field < b.step + b.field ? -1 : 1));

  return {
    format: PIPELINE_EXPORT_FORMAT,
    formatVersion: PIPELINE_EXPORT_VERSION,
    exportedAt: now.toISOString(),
    contents: "definition-only",
    pipeline,
    nodes,
    edges: graph.edges,
    parameters: graph.parameters,
    layout: graph.layout,
    ...(graph.canvas && (graph.canvas.annotations.length > 0 || graph.canvas.groups.length > 0) ? { canvas: graph.canvas } : {}),
    references,
    notice: EXPORT_NOTICE,
  };
}

export async function buildPipelineExport(projectId: string, definition: PipelineDefinition, now = new Date()): Promise<ExportResult> {
  const graph = await currentGraph(definition);
  if (!graph) return { ok: false, message: "This pipeline has nothing saved yet, so there is nothing to export." };

  const unpublished = definitionStatus(definition) === "unpublished-changes";
  const pipeline: PipelineExportFile["pipeline"] = {
    name: definition.name,
    showing: graph.source,
    ...(graph.revisionNumber !== undefined ? { publishedRevision: graph.revisionNumber } : {}),
    ...(unpublished ? { hasUnpublishedChanges: true } : {}),
  };
  return { ok: true, file: exportFileOf(projectId, pipeline, { ...graph, canvas: definition.draft?.canvas }, now) };
}

/** The text of the file: sorted keys, indented for reading. */
export function serializePipelineExport(file: PipelineExportFile): string {
  return `${stableStringify(file, 2)}\n`;
}

/** A file name for the download, from the pipeline's name. */
export function exportFileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "pipeline"}.dlway-pipeline.json`;
}
