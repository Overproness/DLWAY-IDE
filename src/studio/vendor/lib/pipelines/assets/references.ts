// The assets a step's settings point at, and putting another one in place of a missing one — what an
// imported (or copied-between-projects) pipeline needs before it can run. Each operation names the
// settings that hold an asset id and what kind of asset belongs there; nothing is guessed from the
// shape of a value.

import { getProjectAssets, getAsset, type ProjectAsset } from "@/lib/project-store";
import type { PipelineNode } from "../types";

interface SlotDef {
  /** Where in the step's settings the id is; a `*` stands for any key of an object (one per source, say). */
  path: string;
  /** The kinds of project asset that can go there. */
  types: string[];
  label: string;
  /** Where the dataset version choice for this dataset is, when the slot is a dataset. Shares the `*` key. */
  pinPath?: string;
  /** Only when this returns true for the step's settings. */
  when?: (config: Record<string, unknown>) => boolean;
}

const DATASET = ["dataSource"];

const BY_OPERATION: Record<string, SlotDef[]> = {
  "dataHub.readDataset": [{ path: "datasetId", types: DATASET, label: "Dataset", pinPath: "policy" }],
  "dataHub.applyRecipe": [
    { path: "datasetId", types: DATASET, label: "Dataset", pinPath: "primary" },
    { path: "recipeAssetId", types: ["transformRecipe"], label: "Recipe" },
  ],
  "prepFlow.runGraph": [
    { path: "prepFlowAssetId", types: ["prepFlow"], label: "PrepFlow workflow" },
    { path: "sources.*.datasetId", types: DATASET, label: "Dataset", pinPath: "sources.*.policy" },
  ],
  "ml.fitPreprocessing": [{ path: "prepFlowAssetId", types: ["prepFlow"], label: "PrepFlow workflow" }],
  "ml.readModel": [{ path: "modelAssetId", types: ["modelArtifact"], label: "Model" }],
  "ml.readFitted": [{ path: "fittedAssetId", types: ["fittedPreprocessing"], label: "Fitted preprocessing" }],
  "ml.trainModelGraph": [{ path: "modelGraphAssetId", types: ["modelGraph"], label: "Model graph" }],
  "ml.trainClassical": [{ path: "modelGraphAssetId", types: ["modelGraph"], label: "Model graph" }],
  "ml.tuneClassical": [{ path: "modelGraphAssetId", types: ["modelGraph"], label: "Model graph" }],
  "ml.tuneNeural": [{ path: "modelGraphAssetId", types: ["modelGraph"], label: "Model graph" }],
  "report.refreshDashboard": [{ path: "datasetId", types: DATASET, label: "Dashboard dataset" }],
};

/** Every step that writes a dataset can be told to append to an existing one. */
const OUTPUT_SLOT: SlotDef = {
  path: "output.datasetId",
  types: DATASET,
  label: "Output dataset",
  when: (config) => (config.output as { mode?: string } | undefined)?.mode === "existing",
};

export interface Unresolved {
  nodeId: string;
  operationId: string;
  /** The concrete path in the step's settings (`*` already replaced). */
  path: string;
  /** What is there now (empty when nothing was chosen). */
  currentId: string;
  types: string[];
  label: string;
  /** "asset": a project asset is missing. "pin": the dataset is fine but the version it was pinned to is gone. */
  kind: "asset" | "pin";
  /** For an asset slot: where its version choice is, so a replacement can reset it. */
  pinPath?: string;
}

function childOf(value: unknown, key: string): unknown {
  return value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

/** The concrete paths a pattern matches in `config`, each with the key a `*` matched (if any). */
function expand(config: unknown, pattern: string): { path: string; wildcard?: string }[] {
  const segments = pattern.split(".");
  let frontier: { path: string[]; value: unknown; wildcard?: string }[] = [{ path: [], value: config }];
  for (const segment of segments) {
    const next: typeof frontier = [];
    for (const item of frontier) {
      if (segment === "*") {
        if (item.value && typeof item.value === "object") for (const key of Object.keys(item.value as object)) next.push({ path: [...item.path, key], value: childOf(item.value, key), wildcard: key });
      } else if (childOf(item.value, segment) !== undefined) {
        next.push({ path: [...item.path, segment], value: childOf(item.value, segment), wildcard: item.wildcard });
      }
    }
    frontier = next;
  }
  return frontier.map((f) => ({ path: f.path.join("."), wildcard: f.wildcard }));
}

function valueAt(config: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => childOf(value, key), config);
}

const usable = (projectId: string, id: unknown, types: string[]): boolean => {
  if (typeof id !== "string" || id === "") return false;
  const asset = getAsset(id, projectId);
  return !!asset && types.includes(asset.type) && asset.status !== "archived";
};

/** The settings of these steps that point at something this project doesn't have. */
export function findUnresolved(projectId: string, nodes: Pick<PipelineNode, "id" | "operationId" | "config">[]): Unresolved[] {
  const found: Unresolved[] = [];
  for (const node of nodes) {
    const config = (node.config ?? {}) as Record<string, unknown>;
    const slots = [...(BY_OPERATION[node.operationId] ?? []), OUTPUT_SLOT].filter((s) => !s.when || s.when(config));
    for (const slot of slots) {
      for (const { path, wildcard } of expand(config, slot.path)) {
        const pinPath = slot.pinPath && (wildcard !== undefined ? slot.pinPath.replace("*", wildcard) : slot.pinPath);
        const current = valueAt(config, path);
        if (!usable(projectId, current, slot.types)) {
          found.push({ nodeId: node.id, operationId: node.operationId, path, currentId: typeof current === "string" ? current : "", types: slot.types, label: slot.label, kind: "asset", pinPath });
          continue;
        }
        // The dataset is there; is the version it was pinned to?
        const pin = pinPath ? (valueAt(config, pinPath) as { policy?: string; versionId?: string } | undefined) : undefined;
        if (pinPath && pin?.policy === "pinned" && !usable(projectId, pin.versionId, ["datasetVersion"])) {
          found.push({ nodeId: node.id, operationId: node.operationId, path: `${pinPath}.versionId`, currentId: pin.versionId ?? "", types: ["datasetVersion"], label: "Dataset version", kind: "pin", pinPath });
        }
      }
    }
  }
  return found;
}

export interface AssetSlot {
  nodeId: string;
  /** The concrete path in the step's settings. */
  path: string;
  /** The asset id that is there now. */
  assetId: string;
  types: string[];
  label: string;
  /** Where this dataset's version choice is, and the version it is pinned to (only when it is pinned). */
  pinPath?: string;
  pinnedVersionId?: string;
}

/** Every setting of these steps that holds an asset id — whether or not the asset exists — for what needs to
 *  travel with a pipeline (an export package) or be pointed somewhere else (importing one). */
export function listAssetSlots(nodes: Pick<PipelineNode, "id" | "operationId" | "config">[]): AssetSlot[] {
  const found: AssetSlot[] = [];
  for (const node of nodes) {
    const config = (node.config ?? {}) as Record<string, unknown>;
    const slots = [...(BY_OPERATION[node.operationId] ?? []), OUTPUT_SLOT].filter((s) => !s.when || s.when(config));
    for (const slot of slots) {
      for (const { path, wildcard } of expand(config, slot.path)) {
        const assetId = valueAt(config, path);
        if (typeof assetId !== "string" || assetId === "") continue;
        const pinPath = slot.pinPath && (wildcard !== undefined ? slot.pinPath.replace("*", wildcard) : slot.pinPath);
        const pin = pinPath ? (valueAt(config, pinPath) as { policy?: string; versionId?: string } | undefined) : undefined;
        found.push({
          nodeId: node.id,
          path,
          assetId,
          types: slot.types,
          label: slot.label,
          pinPath,
          pinnedVersionId: pin?.policy === "pinned" && typeof pin.versionId === "string" ? pin.versionId : undefined,
        });
      }
    }
  }
  return found;
}

/** The project's assets that could take the place of a missing one, most recently changed first. */
export function candidatesFor(projectId: string, types: string[], accepts?: (asset: ProjectAsset) => boolean): { id: string; name: string }[] {
  return getProjectAssets(projectId)
    .filter((a) => types.includes(a.type) && a.status !== "archived" && (!accepts || accepts(a)))
    .map((a) => ({ id: a.id, name: a.name }));
}

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

function setAt(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  if (keys.some((k) => FORBIDDEN.has(k))) return;
  let container: Record<string, unknown> = target;
  for (const key of keys.slice(0, -1)) {
    const next = container[key];
    if (!next || typeof next !== "object") return; // the path isn't in these settings: nothing to replace
    container = next as Record<string, unknown>;
  }
  container[keys[keys.length - 1]] = value;
}

/** The step with a replacement in the missing setting. For a missing asset, `choice` is the id of the
 *  replacement, and any version choice for that dataset goes back to "latest" (a pin to the old dataset's
 *  version would be wrong for the new one). For a missing pin there is nothing to choose: the step goes back to "latest". */
export function applyReplacement<T extends Pick<PipelineNode, "config">>(node: T, missing: Unresolved, choice?: string): T {
  const config = structuredClone(node.config) as Record<string, unknown>;
  if (missing.kind === "pin") {
    setAt(config, missing.pinPath ?? missing.path.replace(/\.versionId$/, ""), { policy: "latestReady" });
  } else {
    if (!choice) return node;
    setAt(config, missing.path, choice);
    if (missing.pinPath && (valueAt(config, missing.pinPath) as { policy?: string } | undefined)?.policy === "pinned") setAt(config, missing.pinPath, { policy: "latestReady" });
  }
  return { ...node, config };
}

/** The steps with every asset id at a slot replaced through `idMap`. A step that pinned a version of a replaced dataset keeps
 *  the pin when `versionMap` knows the same version's new id, and otherwise goes back to "latest" — the old version doesn't
 *  exist for the new dataset. */
export function remapAssetSlots<T extends Pick<PipelineNode, "id" | "operationId" | "config">>(
  nodes: T[],
  idMap: ReadonlyMap<string, string>,
  versionMap: ReadonlyMap<string, string> = new Map(),
): T[] {
  return nodes.map((node) => {
    const slots = listAssetSlots([node]).filter((s) => idMap.has(s.assetId));
    if (slots.length === 0) return node;
    const config = structuredClone(node.config) as Record<string, unknown>;
    // The datasets a recipe joins with are read from the recipe itself; a version pinned for one of the old ones doesn't exist in the copy.
    if (node.operationId === "dataHub.applyRecipe" && config.secondary && typeof config.secondary === "object") {
      for (const [stepId, policy] of Object.entries(config.secondary as Record<string, { policy?: string }>)) {
        if (policy?.policy === "pinned") (config.secondary as Record<string, unknown>)[stepId] = { policy: "latestReady" };
      }
    }
    for (const slot of slots) {
      setAt(config, slot.path, idMap.get(slot.assetId));
      if (slot.pinPath && slot.pinnedVersionId !== undefined) {
        const carried = versionMap.get(slot.pinnedVersionId);
        if (carried) setAt(config, `${slot.pinPath}.versionId`, carried);
        else setAt(config, slot.pinPath, { policy: "latestReady" });
      }
    }
    return { ...node, config };
  });
}
