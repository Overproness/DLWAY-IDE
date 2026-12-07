// A project's model designs: the graphs drawn in the Model Builder, each one a `modelGraph` asset.
//
// The Builder shows one design at a time (`active.modelGraphId`) and autosaves it. Everything that
// reads or writes the set of designs lives here, apart from the React hook that edits the open one, so
// it can be used from a menu, a run's record, or a test, and so a save can be aimed at a project that
// is no longer the open one (a save that finishes after the person has switched project).
//
// Nothing here changes a design except to save it (`saveModelGraph`) or remove it.

import { DEFAULT_TRAINING, type ModelGraph, type PersistedModelGraph, type TrainingSettings } from "@/components/studio/builder/types";
import { createAssetId, getAsset, getProjectAssets, peekProject, removeAsset, setActiveAsset, upsertAsset, type ProjectAsset, type StudioProject } from "@/lib/project-store";

/** Comments and group boxes are drawn on the canvas but are not part of the model (see nodeMeta.isAnnotation). */
const ANNOTATION_TYPES = new Set(["comment", "group_box"]);

/** The active graph is a Research architecture whose source code is authoritative: shown, never saved back. */
export function activeGraphIsPinned(project: StudioProject | null): boolean {
  const id = project?.active.modelGraphId;
  return !!id && project?.assets[id]?.metadata.researchAuthority === "code";
}

export interface GraphSnapshot {
  graph: ModelGraph;
  training: TrainingSettings;
  gridSnap: boolean;
  viewport?: { x: number; y: number; zoom: number };
}

export interface SaveOptions {
  /** Make the saved design the project's open one. */
  activate: boolean;
  /** The id for a design that does not exist yet. Without it a design with no `existingId` is saved over the
   *  project's open one, or as a new one if none is open. */
  newId?: string;
}

/** Writes a design into `projectId` as a model graph asset: `existingId`'s when there is one, else a new one.
 *
 *  It reads the project it is writing to, not the open one, so it can finish a save for a project that has
 *  just been left. Null, with nothing written, when the project is gone, the design is a pinned Research
 *  architecture, or `existingId` was deleted (a save must never bring a deleted design back). */
export function saveModelGraph(projectId: string, existingId: string | null, snapshot: GraphSnapshot, { activate, newId }: SaveOptions): ProjectAsset | null {
  const project = peekProject(projectId);
  if (!project) return null;
  const id = existingId ?? newId ?? project.active.modelGraphId ?? createAssetId("modelGraph");
  if (project.assets[id]?.metadata.researchAuthority === "code") return null;
  if (existingId && !project.assets[existingId]) return null;
  const datasetId = project.active.datasetId;
  const asset = upsertAsset(
    {
      id,
      type: "modelGraph",
      name: snapshot.training.modelName.trim() || "Untitled model graph",
      status: "ready",
      module: "modelBuilder",
      inputs: datasetId ? [datasetId] : [],
      metadata: {
        graph: {
          nodes: snapshot.graph.nodes,
          connections: snapshot.graph.connections,
          viewport: { pan: { x: snapshot.viewport?.x ?? 0, y: snapshot.viewport?.y ?? 0 }, zoom: snapshot.viewport?.zoom ?? 1, gridSnap: snapshot.gridSnap },
          training: snapshot.training,
          datasetId,
        } satisfies PersistedModelGraph,
      },
    },
    projectId,
  );
  if (asset && activate && project.active.modelGraphId !== asset.id) setActiveAsset("modelGraphId", asset.id, projectId);
  return asset;
}

// ── The set of designs ──────────────────────────────────────────────────────

export interface ModelDesignSummary {
  id: string;
  name: string;
  /** Layers in the design, not counting comments and group boxes. */
  layers: number;
  updatedAt: number;
  /** The one the Builder has open. */
  active: boolean;
  /** A Research architecture: it can be opened but not edited here. */
  pinned: boolean;
  /** Training runs recorded for this design. */
  runs: number;
}

function graphOf(asset: ProjectAsset): Partial<PersistedModelGraph> | undefined {
  return asset.metadata.graph as Partial<PersistedModelGraph> | undefined;
}

/** The project's designs, the open one first and then the most recently changed. */
export function listModelDesigns(projectId: string): ModelDesignSummary[] {
  const project = peekProject(projectId);
  if (!project) return [];
  const runs = new Map<string, number>();
  for (const asset of getProjectAssets(projectId)) {
    const graphId = asset.type === "trainingRun" ? asset.metadata.modelGraphId : undefined;
    if (typeof graphId === "string") runs.set(graphId, (runs.get(graphId) ?? 0) + 1);
  }
  return getProjectAssets(projectId)
    .filter((asset) => asset.type === "modelGraph" && asset.status !== "archived")
    .map((asset) => {
      const nodes = graphOf(asset)?.nodes;
      return {
        id: asset.id,
        name: asset.name,
        layers: Array.isArray(nodes) ? nodes.filter((node) => !ANNOTATION_TYPES.has(String((node as { type?: unknown }).type))).length : 0,
        updatedAt: asset.updatedAt,
        active: project.active.modelGraphId === asset.id,
        pinned: asset.metadata.researchAuthority === "code",
        runs: runs.get(asset.id) ?? 0,
      };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt - a.updatedAt);
}

/** `base`, or `base 2`, `base 3`… — the first name no design of the project already has. */
export function uniqueDesignName(projectId: string, base: string): string {
  const taken = new Set(getProjectAssets(projectId).filter((asset) => asset.type === "modelGraph").map((asset) => asset.name.trim().toLowerCase()));
  if (!taken.has(base.trim().toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function emptyTraining(modelName: string): TrainingSettings {
  return { ...DEFAULT_TRAINING, modelName };
}

/** Adds a design to the project and opens it (`activate: false` leaves the open one open). Starts empty, or from `from`. */
export function createModelDesign(projectId: string, options: { name?: string; from?: { graph: ModelGraph; training: TrainingSettings; gridSnap?: boolean }; activate?: boolean } = {}): ProjectAsset | null {
  if (!peekProject(projectId)) return null;
  const name = uniqueDesignName(projectId, options.name?.trim() || options.from?.training.modelName.trim() || "Untitled model");
  const training = { ...(options.from?.training ?? emptyTraining(name)), modelName: name };
  const graph = options.from ? structuredClone(options.from.graph) : { nodes: [], connections: [] };
  // A design of its own, so it gets an id of its own rather than being saved over the open one.
  return saveModelGraph(projectId, null, { graph, training, gridSnap: options.from?.gridSnap ?? true }, { activate: options.activate !== false, newId: createAssetId("modelGraph") });
}

/** A copy of a design, opened. The copy starts with the original's layers and settings under a new name. */
export function duplicateModelDesign(projectId: string, id: string): ProjectAsset | null {
  const source = getAsset(id, projectId);
  const stored = source ? graphOf(source) : undefined;
  if (!source || !stored || !Array.isArray(stored.nodes) || !Array.isArray(stored.connections)) return null;
  const training: TrainingSettings = { ...DEFAULT_TRAINING, ...(stored.training ?? {}), modelName: source.name };
  return createModelDesign(projectId, {
    name: `${source.name} copy`,
    from: { graph: { nodes: stored.nodes, connections: stored.connections }, training, gridSnap: stored.viewport?.gridSnap },
  });
}

/** Opens a design in the Builder. */
export function openModelDesignById(projectId: string, id: string): boolean {
  if (!getAsset(id, projectId)) return false;
  setActiveAsset("modelGraphId", id, projectId);
  return true;
}

/** Removes a design. Models and runs made from it stay; they just no longer have a design to open. When it
 *  was the open one, the most recently changed other design is opened in its place.
 *
 *  The other design is opened FIRST and the removed one dropped after. The other way round, the project is for a moment
 *  left with no open design while the Builder still holds the removed design's layers; the Builder takes that as "a graph
 *  with no asset yet", and when the next design is opened an instant later it saves those layers into it, over the design
 *  that was there (saveModelGraph without an id writes to the project's open design). */
export function deleteModelDesign(projectId: string, id: string): boolean {
  const project = peekProject(projectId);
  if (!project || project.assets[id]?.type !== "modelGraph") return false;
  const wasOpen = project.active.modelGraphId === id;
  const next = wasOpen ? listModelDesigns(projectId).find((design) => design.id !== id) : undefined;
  if (next) setActiveAsset("modelGraphId", next.id, projectId);
  return removeAsset(id, projectId);
}
