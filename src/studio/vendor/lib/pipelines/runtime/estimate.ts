// A heads-up before a run, in numbers that can be measured: which datasets the pipeline's source steps read (version, rows, size), which
// steps use TensorFlow.js or run your own code, and a warning when a source holds more rows than a step after it accepts. It does not guess
// how long anything takes or how much memory it needs — those depend on the machine — and a source's row count is an UPPER bound for the
// steps after it only when nothing before them adds rows, so the warning says "could".

import { getAsset } from "@/lib/project-store";
import { ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { resolveDatasetVersion, type DatasetVersionPolicy } from "../assets/resolveDatasetVersion";
import { operationLabel } from "../operations/operationInfo";
import type { PipelineEdge, PipelineNode } from "../types";

export interface SourceRead {
  nodeId: string;
  datasetId: string;
  datasetName: string;
  versionNumber?: number;
  rows?: number;
  bytes?: number;
  /** Why nothing is known (a removed dataset, a version that isn't ready). */
  problem?: string;
}

export interface HeavyStep {
  nodeId: string;
  operationId: string;
  label: string;
  /** What makes it heavy, in a few words. */
  why: string;
}

export interface RunEstimate {
  reads: SourceRead[];
  heavy: HeavyStep[];
  warnings: string[];
}

/** Steps that load the rows into the browser's memory and refuse more than ML_MAX_ROWS. */
export const ROW_CAPPED_OPERATIONS = new Set([
  "ml.splitDataset",
  "ml.trainModelGraph",
  "ml.trainClassical",
  "ml.tuneClassical",
  "ml.tuneNeural",
  "ml.evaluateModel",
  "ml.batchPredict",
  "ml.fitPreprocessing",
  "ml.applyPreprocessing",
  "ml.fineTuneModel",
  "ml.exportFineTuneScript",
  "report.refreshDashboard",
]);

const HEAVY: Record<string, string> = {
  "ml.trainModelGraph": "trains with TensorFlow.js, one step at a time",
  "ml.trainClassical": "runs a classical algorithm in a worker",
  "ml.tuneClassical": "trains a classical algorithm many times in workers",
  "ml.tuneNeural": "trains the network many times with TensorFlow.js, one trial at a time",
  "ml.fineTuneModel": "trains with TensorFlow.js, one step at a time",
  "ml.evaluateModel": "scores with TensorFlow.js, one step at a time",
  "ml.batchPredict": "scores every row with TensorFlow.js, one step at a time",
  "deploy.buildPackage": "smoke-checks the model in TensorFlow.js",
  "deploy.publish": "builds the page and checks it with TensorFlow.js, then sends it to another service",
  "code.runScript": "runs your own code",
};

/** Every step that can be reached from `from` by following wires. */
function reachable(from: string, edges: PipelineEdge[]): Set<string> {
  const next = new Map<string, string[]>();
  for (const e of edges) if (e.kind === "data") next.set(e.sourceNodeId, [...(next.get(e.sourceNodeId) ?? []), e.targetNodeId]);
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length > 0) {
    for (const id of next.get(queue.shift()!) ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }
  return seen;
}

/** The datasets a step's own settings make it read, with the policy for each version. */
function datasetsRead(node: PipelineNode): { datasetId: string; policy: DatasetVersionPolicy }[] {
  const config = (node.config ?? {}) as Record<string, unknown>;
  const policyOf = (value: unknown): DatasetVersionPolicy => {
    const p = value as { policy?: string; versionId?: string } | undefined;
    return p?.policy === "pinned" && typeof p.versionId === "string" ? { policy: "pinned", versionId: p.versionId } : { policy: "latestReady" };
  };
  if (node.operationId === "dataHub.readDataset" && typeof config.datasetId === "string" && config.datasetId) return [{ datasetId: config.datasetId, policy: policyOf(config.policy) }];
  if (node.operationId === "prepFlow.runGraph" && config.sources && typeof config.sources === "object") {
    return Object.values(config.sources as Record<string, { datasetId?: unknown; policy?: unknown }>)
      .filter((s) => typeof s?.datasetId === "string" && s.datasetId)
      .map((s) => ({ datasetId: s.datasetId as string, policy: policyOf(s.policy) }));
  }
  return [];
}

/** Pure: the estimate from what the sources hold. */
export function buildEstimate(nodes: PipelineNode[], edges: PipelineEdge[], reads: SourceRead[]): RunEstimate {
  const nameOfStep = (id: string) => {
    const node = nodes.find((n) => n.id === id);
    return node ? operationLabel(node.operationId) : id;
  };
  const heavy = nodes.filter((n) => HEAVY[n.operationId]).map((n) => ({ nodeId: n.id, operationId: n.operationId, label: nameOfStep(n.id), why: HEAVY[n.operationId] }));
  const warnings: string[] = [];
  for (const read of reads) {
    if (read.rows === undefined || read.rows <= ML_MAX_ROWS) continue;
    const downstream = reachable(read.nodeId, edges);
    const capped = nodes.filter((n) => downstream.has(n.id) && ROW_CAPPED_OPERATIONS.has(n.operationId));
    if (capped.length === 0) continue;
    warnings.push(
      `“${read.datasetName}” has ${read.rows.toLocaleString()} rows. ${capped.map((n) => nameOfStep(n.id)).join(", ")} accept${capped.length === 1 ? "s" : ""} up to ${ML_MAX_ROWS.toLocaleString()}, so this run could stop there unless the rows are reduced first (a recipe that filters or samples, before them).`,
    );
  }
  for (const read of reads) if (read.problem) warnings.push(`${read.datasetName}: ${read.problem}`);
  return { reads, heavy, warnings };
}

/** Looks up each source step's dataset version and builds the estimate. Reads only; nothing is loaded or changed. */
export async function estimateRun(projectId: string, nodes: PipelineNode[], edges: PipelineEdge[]): Promise<RunEstimate> {
  const reads: SourceRead[] = [];
  for (const node of nodes) {
    for (const { datasetId, policy } of datasetsRead(node)) {
      const datasetName = getAsset(datasetId, projectId)?.name ?? datasetId;
      const resolved = await resolveDatasetVersion(projectId, datasetId, policy).catch(() => null);
      if (!resolved) {
        reads.push({ nodeId: node.id, datasetId, datasetName, problem: "couldn't be looked up" });
      } else if (!resolved.ok) {
        reads.push({ nodeId: node.id, datasetId, datasetName, problem: resolved.message });
      } else {
        const { stats } = resolved.version;
        reads.push({ nodeId: node.id, datasetId, datasetName, versionNumber: resolved.version.versionNumber, rows: stats.rowCount ?? undefined, bytes: stats.totalBytes ?? undefined });
      }
    }
  }
  return buildEstimate(nodes, edges, reads);
}
