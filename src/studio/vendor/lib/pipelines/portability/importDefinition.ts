// Import of a pipeline file (plan §13.3). What it guarantees, whatever the file says:
//   - it only ever creates a NEW DRAFT in the open project — nothing is published, run or scheduled;
//   - every step's settings are pointed at THIS project (the file's own project is never trusted), and
//     any `trust` in a code step is dropped, so imported code has to be reviewed and trusted here;
//   - a file that is too large, malformed, from a newer format, or uses steps this DLWAY doesn't have
//     is refused with a plain reason, before anything is written.
// What the steps point at (datasets, models…) is checked, not copied: missing ones are listed so they
// can be replaced in the editor.

import { z } from "zod";
import { getAsset } from "@/lib/project-store";
import { getOperationAdapter } from "../adapters/registry";
import { remapAssetSlots } from "../assets/references";
import { getDefinition, listDefinitionsByProject, saveDraft } from "../definitions/revisionStore";
import { operationLabel } from "../operations/operationInfo";
import { extrasOf, nodeExtrasSchema } from "../nodeExtras";
import { ANNOTATION_TEXT_MAX, GROUP_NAME_MAX, MAX_ANNOTATIONS, MAX_GROUPS, normalizeCanvas, type CanvasObjects } from "../canvasObjects";
import { resolveRunParameters, validateParameterDefinitions } from "../parameters";
import type { PipelineDefinition, PipelineEdge, PipelineNode, PipelineParameter } from "../types";
import { PIPELINE_EXPORT_FORMAT, PIPELINE_EXPORT_VERSION } from "./exportDefinition";

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_CONFIG_DEPTH = 40;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_REPORTED_ISSUES = 20;

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "must be 1-64 letters, digits, _ or -");
const portSchema = z.string().min(1).max(64);

const parameterSchema = z.object({
  name: z.string().max(80),
  type: z.enum(["string", "number", "boolean", "enum"]),
  default: z.union([z.string().max(1000), z.number().finite(), z.boolean()]),
  label: z.string().max(200).optional(),
  description: z.string().max(1000).optional(),
  options: z.array(z.string().max(200)).max(100).optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  integer: z.boolean().optional(),
  order: z.number().int().min(0).max(1000).optional(),
  group: z.string().max(60).optional(),
  showWhen: z.object({ parameter: z.string().max(80), equals: z.union([z.string().max(1000), z.number().finite(), z.boolean()]) }).optional(),
});

const pipelineFileSchema = z.object({
  format: z.literal(PIPELINE_EXPORT_FORMAT),
  formatVersion: z.number().int().min(1),
  pipeline: z.object({ name: z.string().trim().min(1).max(200) }),
  nodes: z
    .array(
      z.object({
        id: idSchema,
        operationId: z.string().min(1).max(120),
        operationVersion: z.number().int().min(1).max(1000),
        config: z.record(z.string(), z.unknown()),
        parameterBindings: z.record(z.string().max(200), z.string().max(80)).optional(),
        timeoutMs: z.number().int().min(1).max(86_400_000).optional(),
        retryPolicy: z.object({ maxAttempts: z.number().int().min(1).max(5), baseDelayMs: z.number().int().min(0).max(60_000).optional() }).optional(),
        ...nodeExtrasSchema,
      }),
    )
    .min(1)
    .max(200),
  edges: z.array(z.object({ sourceNodeId: idSchema, sourcePort: portSchema, targetNodeId: idSchema, targetPort: portSchema, kind: z.enum(["data", "control"]) })).max(1000),
  parameters: z.array(parameterSchema).max(100).optional(),
  layout: z.record(z.string(), z.object({ x: z.number().finite(), y: z.number().finite() })).optional(),
  canvas: z
    .object({
      annotations: z.array(z.object({ id: idSchema, x: z.number().finite(), y: z.number().finite(), width: z.number().finite(), height: z.number().finite(), color: z.string().max(20), text: z.string().max(ANNOTATION_TEXT_MAX) })).max(MAX_ANNOTATIONS),
      groups: z.array(z.object({ id: idSchema, name: z.string().max(GROUP_NAME_MAX), nodeIds: z.array(idSchema).max(200), collapsed: z.boolean().optional() })).max(MAX_GROUPS),
    })
    .optional(),
  references: z
    .array(z.object({ step: idSchema, field: z.string().max(300), assetId: z.string().max(200), assetType: z.string().max(60), name: z.string().max(300) }))
    .max(2000)
    .optional(),
});

export interface MissingReference {
  step: string;
  field: string;
  name: string;
  assetType: string;
}

export interface ImportReport {
  definition: PipelineDefinition;
  stepCount: number;
  /** Datasets, models and workflows the steps point at that this project doesn't have. */
  missing: MissingReference[];
  /** Code steps — they are untrusted until someone reviews and trusts them in the editor. */
  codeSteps: string[];
  /** Other things to look at before running: validation findings, steps from another version. */
  notes: string[];
}

export type ImportResult = { ok: true; report: ImportReport } | { ok: false; message: string };

type PipelineFile = z.infer<typeof pipelineFileSchema>;

/** A key that could change an object's prototype, or nesting deep enough to be an attack, anywhere in the file. */
export function unsafeConfigProblem(value: unknown, depth = 0): string | null {
  if (depth > MAX_CONFIG_DEPTH) return "it is nested too deeply";
  if (Array.isArray(value)) {
    for (const item of value) {
      const problem = unsafeConfigProblem(item, depth + 1);
      if (problem) return problem;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key)) return `it contains a "${key}" key`;
      const problem = unsafeConfigProblem(item, depth + 1);
      if (problem) return problem;
    }
  }
  return null;
}

function refuse(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

/** Everything that can be checked about a pipeline file without saving anything: size, JSON, format, safety, structure and
 *  that this DLWAY has every step it uses. */
export async function readPipelineFile(text: string): Promise<{ ok: true; file: PipelineFile } | { ok: false; message: string }> {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    return { ok: false, message: `This file is larger than ${MAX_IMPORT_BYTES / (1024 * 1024)} MB, which is more than a pipeline definition should be.` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return refuse("This isn't a pipeline file: it isn't valid JSON.");
  }
  if (raw && typeof raw === "object" && (raw as { format?: unknown }).format !== PIPELINE_EXPORT_FORMAT) {
    return refuse(`This isn't a DLWAY pipeline file (it should say format "${PIPELINE_EXPORT_FORMAT}").`);
  }
  // Checked on the raw document: the schema parser below silently drops such keys, which would hide them.
  const unsafe = unsafeConfigProblem(raw);
  if (unsafe) return refuse(`This file can't be imported: ${unsafe}.`);
  const parsed = pipelineFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return refuse(`This isn't a readable pipeline file: ${where}${issue.message}.`);
  }
  const file = parsed.data;
  if (file.formatVersion > PIPELINE_EXPORT_VERSION) {
    return refuse(`This pipeline file was made by a newer version of DLWAY (file format ${file.formatVersion}); this version reads format ${PIPELINE_EXPORT_VERSION}. Update DLWAY to import it.`);
  }

  const parameterProblems = validateParameterDefinitions(file.parameters as PipelineParameter[] | undefined);
  if (parameterProblems.length > 0) return refuse(`This file's parameters aren't valid: ${parameterProblems.join(" ")}`);

  const ids = new Set<string>();
  for (const node of file.nodes) {
    if (ids.has(node.id)) return refuse(`Two steps in this file share the id "${node.id}".`);
    ids.add(node.id);
  }
  for (const edge of file.edges) {
    if (!ids.has(edge.sourceNodeId) || !ids.has(edge.targetNodeId)) {
      return refuse(`A connection in this file (${edge.sourceNodeId} → ${edge.targetNodeId}) refers to a step that isn't in it.`);
    }
  }

  await import("../adapters");
  const unknown = [...new Set(file.nodes.filter((n) => !getOperationAdapter(n.operationId)).map((n) => n.operationId))];
  if (unknown.length > 0) {
    return refuse(`This pipeline uses steps this version of DLWAY doesn't have: ${unknown.join(", ")}. Nothing was imported.`);
  }
  return { ok: true, file };
}

/** The steps of a validated file as steps of THIS project: the file's own project is never trusted and any `trust` it claims is dropped, so
 *  imported code has to be reviewed and trusted here. `notes` collects what to check (a step made for another version of an operation). */
export function nodesFromFile(file: PipelineFile, projectId: string, notes: string[]): PipelineNode[] {
  return file.nodes.map((n) => {
    const { projectId: _fromFile, trust: _trust, ...config } = n.config;
    void _fromFile;
    void _trust;
    const adapter = getOperationAdapter(n.operationId)!;
    if (n.operationVersion !== adapter.operationVersion) {
      notes.push(
        `"${n.id}" (${operationLabel(n.operationId)}) was made for version ${n.operationVersion} of this step and this DLWAY has version ${adapter.operationVersion}, check its settings before running.`,
      );
    }
    return {
      id: n.id,
      operationId: n.operationId,
      operationVersion: n.operationVersion,
      config: { ...config, projectId },
      ...(n.parameterBindings && Object.keys(n.parameterBindings).length > 0 ? { parameterBindings: n.parameterBindings } : {}),
      ...(n.timeoutMs !== undefined ? { timeoutMs: n.timeoutMs } : {}),
      ...(n.retryPolicy !== undefined ? { retryPolicy: n.retryPolicy } : {}),
      ...extrasOf(n),
      inputs: [],
      outputs: [],
    };
  });
}

/** `definitionId` keeps a pipeline's own id when it is restored from the project folder, so it goes on mirroring to the
 *  same place; it is refused when that pipeline is already in the project. `remap` points the steps' datasets, models and
 *  workflows at copies made in this project (importing a package): asset ids are replaced only where a step holds one. */
export async function importPipelineDefinition(
  projectId: string,
  text: string,
  options: { definitionId?: string; remap?: { assetIds: ReadonlyMap<string, string>; versionIds?: ReadonlyMap<string, string> } } = {},
): Promise<ImportResult> {
  if (options.definitionId && (await getDefinition(options.definitionId))) return refuse("This pipeline is already in the project.");
  const read = await readPipelineFile(text);
  if (!read.ok) return read;
  const file = read.file;
  const parameters = file.parameters as PipelineParameter[] | undefined;
  const ids = new Set(file.nodes.map((n) => n.id));

  const notes: string[] = [];
  let nodes: PipelineNode[] = nodesFromFile(file, projectId, notes);
  if (options.remap) nodes = remapAssetSlots(nodes, options.remap.assetIds, options.remap.versionIds);
  const edges: PipelineEdge[] = file.edges.map((e) => ({ ...e }));
  const layout = Object.fromEntries(Object.entries(file.layout ?? {}).filter(([id]) => ids.has(id)));

  const existing = (await listDefinitionsByProject(projectId)).filter((d) => !d.archived).map((d) => d.name.trim().toLowerCase());
  let name = file.pipeline.name;
  for (let n = 1; existing.includes(name.trim().toLowerCase()); n++) name = `${file.pipeline.name} (imported${n > 1 ? ` ${n}` : ""})`;

  const definition = await saveDraft({ projectId, definitionId: options.definitionId, name, nodes, edges, parameters, layout, canvas: normalizeCanvas(file.canvas as Partial<CanvasObjects> | undefined, ids) });

  const missing: MissingReference[] = (file.references ?? [])
    .filter((ref) => !getAsset(options.remap?.assetIds.get(ref.assetId) ?? options.remap?.versionIds?.get(ref.assetId) ?? ref.assetId, projectId))
    .map((ref) => ({ step: ref.step, field: ref.field, name: ref.name, assetType: ref.assetType }));

  // Whatever else is wrong with the imported graph, so it can be fixed before the first run.
  const { validatePipelineGraph } = await import("../graph/validate");
  const { validateNodeConfigs } = await import("../graph/validateNodes");
  const graph = validatePipelineGraph({ id: "preview", projectId, definitionId: definition.id, revisionNumber: 0, contentHash: "", nodes, edges, dependencySnapshots: [], requiredCapabilities: [], createdAt: 0 });
  const found = [...graph.issues, ...(await validateNodeConfigs(nodes, edges))].map((issue) => `${issue.severity}: ${issue.message}`);
  // A step bound to a setting or parameter this pipeline doesn't have would stop every run.
  const bound = resolveRunParameters({ nodes, parameterSchema: parameters }, undefined);
  if (!bound.ok) found.push(...bound.issues.map((message) => `error: ${message}`));
  notes.push(...found.slice(0, MAX_REPORTED_ISSUES));
  if (found.length > MAX_REPORTED_ISSUES) notes.push(`…and ${found.length - MAX_REPORTED_ISSUES} more.`);

  return {
    ok: true,
    report: {
      definition,
      stepCount: nodes.length,
      missing,
      codeSteps: nodes.filter((n) => n.operationId === "code.runScript").map((n) => n.id),
      notes,
    },
  };
}
