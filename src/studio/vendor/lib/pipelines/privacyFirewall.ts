// The privacy firewall for a pipeline (lib/governance/privacy.ts): follows the level of the data along the wires — a dataset's own level, or a connection's, the strictest of what a step is fed — and refuses what would carry
// data to a place with a lower level (rows of a Private dataset into an Organizational database). Steps that combine sources of different levels are allowed, with a warning that the result takes the strictest.
import { connectionPrivacyOf } from "../governance/connectionPrivacy";
import { PRIVACY_INFO, combineNotice, flowProblem, strictestPrivacy, type PrivacyLevel } from "../governance/privacy";
import type { PipelineEdge, PipelineNode, ValidateIssue } from "./types";

export interface PrivacyLookup {
  /** The level of a saved dataset, with what it was made from taken into account. */
  datasetLevel(datasetId: string): PrivacyLevel;
  datasetName?(datasetId: string): string | undefined;
  connectionLevel(connectionId: string): PrivacyLevel;
}

/** Steps that read a saved dataset, by the setting that names it. */
const DATASET_READERS: Record<string, (config: Record<string, unknown>) => string | undefined> = {
  "dataHub.readDataset": (c) => (typeof c.datasetId === "string" ? c.datasetId : undefined),
  "dataHub.applyRecipe": (c) => (typeof c.datasetId === "string" ? c.datasetId : undefined),
};
/** Steps that read from a database connection. */
const DATABASE_READERS = new Set(["data.refreshDatabase"]);
/** Steps that write to a database connection: the only steps that put rows outside the project. */
const DATABASE_WRITERS = new Set(["data.writeDatabase", "files.saveToBucket"]);

const nameOf = (node: PipelineNode, config: Record<string, unknown>, fallback: string): string => (typeof config.connectionName === "string" && config.connectionName !== "" ? config.connectionName : typeof config.label === "string" && config.label !== "" ? config.label : fallback);

export function pipelinePrivacyIssues(nodes: readonly PipelineNode[], edges: readonly PipelineEdge[], lookup: PrivacyLookup): ValidateIssue[] {
  const issues: ValidateIssue[] = [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const feeders = new Map<string, string[]>();
  for (const e of edges) {
    if (e.kind !== "data") continue;
    const list = feeders.get(e.targetNodeId) ?? [];
    list.push(e.sourceNodeId);
    feeders.set(e.targetNodeId, list);
  }
  const memo = new Map<string, { level: PrivacyLevel; parts: { name: string; level: PrivacyLevel }[] }>();
  const visiting = new Set<string>();
  const sourcesOf = (id: string): { level: PrivacyLevel; parts: { name: string; level: PrivacyLevel }[] } => {
    const known = memo.get(id);
    if (known) return known;
    if (visiting.has(id)) return { level: "organizational", parts: [] };
    visiting.add(id);
    const node = byId.get(id);
    const config = ((node?.config ?? {}) as Record<string, unknown>) ?? {};
    const parts: { name: string; level: PrivacyLevel }[] = [];
    if (node) {
      const datasetId = DATASET_READERS[node.operationId]?.(config);
      if (datasetId) parts.push({ name: lookup.datasetName?.(datasetId) ?? `dataset ${datasetId}`, level: lookup.datasetLevel(datasetId) });
      if (DATABASE_READERS.has(node.operationId) && typeof config.connectionId === "string") parts.push({ name: nameOf(node, config, "the database"), level: lookup.connectionLevel(config.connectionId) });
    }
    for (const from of feeders.get(id) ?? []) parts.push(...sourcesOf(from).parts);
    // sources that reach a step by several wires count once
    const unique = [...new Map(parts.map((p) => [`${p.name}|${p.level}`, p])).values()];
    const result = { level: strictestPrivacy(unique.map((p) => p.level)) ?? ("organizational" as PrivacyLevel), parts: unique };
    visiting.delete(id);
    memo.set(id, result);
    return result;
  };
  for (const node of nodes) {
    const config = ((node.config ?? {}) as Record<string, unknown>) ?? {};
    const fed = (feeders.get(node.id) ?? []).map((from) => sourcesOf(from));
    // several wires into one step: sources of different levels meet here
    if (fed.length > 1) {
      const notice = combineNotice(fed.flatMap((f) => f.parts));
      if (notice.mixed && notice.message) issues.push({ severity: "warning", message: `Step ${node.id}: ${notice.message}` });
    }
    if (DATABASE_WRITERS.has(node.operationId) && typeof config.connectionId === "string") {
      const data = strictestPrivacy(fed.map((f) => f.level)) ?? "organizational";
      const strictest = fed.flatMap((f) => f.parts).filter((p) => p.level === data)[0];
      const problem = flowProblem({ name: strictest?.name ?? "The rows", level: data }, { name: nameOf(node, config, "the database"), level: lookup.connectionLevel(config.connectionId) });
      if (problem) issues.push({ severity: "error", message: `Step ${node.id}: ${problem}` });
    }
  }
  return issues;
}

/** The lookups from the project: dataset assets carry their level (with what they were made from), connections their remembered one. */
export async function projectPrivacyLookup(projectId: string): Promise<PrivacyLookup> {
  const { effectivePrivacyOf } = await import("../governance/assets");
  const { getAsset } = await import("../project-store");
  return {
    datasetLevel: (id) => effectivePrivacyOf(projectId, id),
    datasetName: (id) => getAsset(id, projectId)?.name,
    connectionLevel: (id) => connectionPrivacyOf(id),
  };
}

export const privacyLabel = (level: PrivacyLevel): string => PRIVACY_INFO[level].label;
