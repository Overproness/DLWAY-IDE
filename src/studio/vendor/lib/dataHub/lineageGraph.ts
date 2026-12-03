// Real lineage-graph + impact-analysis computation — design artboard 13a ("sources → transform →
// consumers · impact before a breaking change"). Built entirely over the ProjectAsset DAG that
// already exists (project-store.ts's `inputs`/`outputs` arrays, maintained bidirectionally by
// upsertAsset/recordLineage since chunk 2) — no new lineage-tracking system, no separate edge
// table. `markDependentsStale` already does a reachability walk over `outputs` for its own
// purpose (flipping dependent status to "stale"), but it's a mutator with side effects, not a
// pure query — this module is the read-only equivalent, walking both directions.
//
// Scope, disclosed directly rather than silently narrowed:
//  - Dataset-level only. This app has no per-column lineage tracking (which transform step read
//    or wrote which specific column) — that's a genuinely different, larger system to build, not
//    a small addition here. The design's own "Dataset level / Column level" toggle is real for
//    the first tab and honestly disabled for the second.
//  - "Sources" (ancestors) are whatever this dataset's own ProjectAsset chain actually has as
//    real `inputs` — mostly its own parent version(s)/originating transformRecipe, since this app
//    has no separate "connections"/upstream-database ProjectAsset type yet (that's the still-open
//    M3 "connections v2" item). The design's own upload/postgres source-card examples are
//    mockup flavor this app's real DAG doesn't have equivalents for.
//  - "Consumers" (descendants) are real: prepFlow flows, modelGraph graphs, generatedCode,
//    trainingRun runs, and modelArtifact outputs all record real `inputs` pointing at a dataset
//    today (see BuilderCanvas.tsx, FineTune.tsx, PrepFlowPanel/index.tsx). Dashboards
//    (`visualReport`) do NOT — `saveDashboardDocument` records no lineage inputs at all today, a
//    real, disclosed gap this module can't paper over: a dataset's dashboard usage is invisible
//    to this graph until that's fixed separately.
//  - No "notify me"/"auto-rerun"/scheduled re-run actions — this is a local-first, browser-only
//    app with no background scheduling (see the plan's own "Honest limits of local-first": "do
//    not ship anything that reads as cron"). What IS real and surfaced instead:
//    `ProjectAsset.status === "stale"` — a fact `markDependentsStale` already sets for real when a
//    new version supersedes what a dependent was built from.

import { getAsset } from "@/lib/project-store";
import type { ProjectAssetType, ProjectAssetStatus } from "@/lib/project-store";

export type LineageNodeKind = "ancestor" | "target" | "descendant";

export interface LineageNode {
  id: string;
  type: ProjectAssetType;
  name: string;
  status: ProjectAssetStatus;
  kind: LineageNodeKind;
  /** Distance from the target: negative for ancestors, 0 for the target, positive for descendants. */
  depth: number;
}

export interface LineageEdge {
  id: string;
  from: string;
  to: string;
}

export interface ImpactGroup {
  type: ProjectAssetType;
  label: string;
  count: number;
  names: string[];
}

export interface LineageGraph {
  targetId: string;
  nodes: LineageNode[];
  edges: LineageEdge[];
  /** Real downstream impact, grouped by asset type — empty when nothing depends on this asset. */
  impact: ImpactGroup[];
  /** Names of real descendants whose own `status` is genuinely "stale" right now (per
   *  markDependentsStale's own convention) — a fact, not a prediction. */
  staleDescendantNames: string[];
}

const TYPE_LABELS: Record<ProjectAssetType, string> = {
  researchSession: "Research session", researchDocument: "Paper", researchSpec: "Reproduction specification", researchGeneration: "Research generation", researchFigure: "Research figure",
  sourceFile: "Source file",
  dataSource: "Dataset",
  dataset: "Materialized dataset",
  prepFlow: "PrepFlow flow",
  semanticModel: "Semantic model",
  visualReport: "Dashboard",
  visualPage: "Dashboard page",
  visualTile: "Dashboard tile",
  modelGraph: "Model graph",
  generatedCode: "Generated code",
  trainingRun: "Training run",
  modelArtifact: "Model artifact",
  evaluationRun: "Evaluation run",
  predictionDataset: "Prediction dataset",
  deploymentConfig: "Deployment config",
  datasetVersion: "Version",
  transformRecipe: "Transform recipe",
  fittedPreprocessing: "Fitted preprocessing",
  gateDecision: "Quality gate decision",
  fineTuneRecipe: "Fine-tune recipe",
  exportBundle: "Export bundle",
  reportSnapshot: "Dashboard refresh",
  validationReport: "Validation report",
  explanation: "Explanation",
  tuningStudy: "Tuning study",
  commentThreads: "Comments",
  projectGovernance: "Governance settings",
};

export function labelForAssetType(type: ProjectAssetType): string {
  return TYPE_LABELS[type] ?? type;
}

/** A plain BFS over one direction of the DAG from `startId`, excluding archived assets (matching
 *  markDependentsStale's own "skip already-archived dependents" convention) and never revisiting
 *  a node — real DAGs in this app don't cycle, but a defensive visited-set costs nothing. */
function walk(startId: string, direction: "inputs" | "outputs", projectId: string | undefined): LineageNode[] {
  const visited = new Set<string>([startId]);
  const result: LineageNode[] = [];
  let frontier = [startId];
  let depth = 0;
  while (frontier.length > 0) {
    depth += direction === "inputs" ? -1 : 1;
    const next: string[] = [];
    for (const id of frontier) {
      const asset = getAsset(id, projectId);
      if (!asset) continue;
      for (const neighborId of asset[direction]) {
        if (visited.has(neighborId)) continue;
        visited.add(neighborId);
        const neighbor = getAsset(neighborId, projectId);
        if (!neighbor || neighbor.status === "archived") continue;
        result.push({
          id: neighbor.id,
          type: neighbor.type,
          name: neighbor.name,
          status: neighbor.status,
          kind: direction === "inputs" ? "ancestor" : "descendant",
          depth,
        });
        next.push(neighborId);
      }
    }
    frontier = next;
  }
  return result;
}

/** Real lineage graph + impact analysis for one dataset (or any ProjectAsset id, though this is
 *  built for a Dataset's own top-level asset — `Dataset.id === ProjectAsset.id`, per the model's
 *  own chunk-2 design). Returns null only when the asset itself can't be found. */
export function buildLineageGraph(targetId: string, projectId?: string): LineageGraph | null {
  const target = getAsset(targetId, projectId);
  if (!target) return null;

  const ancestors = walk(targetId, "inputs", projectId);
  const descendants = walk(targetId, "outputs", projectId);

  const nodes: LineageNode[] = [
    ...ancestors,
    { id: target.id, type: target.type, name: target.name, status: target.status, kind: "target", depth: 0 },
    ...descendants,
  ];
  const nodeIds = new Set(nodes.map((n) => n.id));

  // Re-derived from each node's own real `outputs`, not accumulated during the walk — this also
  // picks up any real edge between two nodes already in the set (e.g. a shared ancestor) that a
  // pure tree walk would otherwise miss.
  const edges: LineageEdge[] = [];
  for (const node of nodes) {
    const asset = getAsset(node.id, projectId);
    if (!asset) continue;
    for (const outId of asset.outputs) {
      if (nodeIds.has(outId)) edges.push({ id: `${node.id}->${outId}`, from: node.id, to: outId });
    }
  }

  const groups = new Map<ProjectAssetType, { count: number; names: string[] }>();
  for (const d of descendants) {
    const g = groups.get(d.type) ?? { count: 0, names: [] };
    g.count += 1;
    g.names.push(d.name);
    groups.set(d.type, g);
  }
  const impact: ImpactGroup[] = Array.from(groups.entries()).map(([type, g]) => ({
    type,
    label: labelForAssetType(type),
    count: g.count,
    names: g.names,
  }));

  const staleDescendantNames = descendants.filter((d) => d.status === "stale").map((d) => d.name);

  return { targetId, nodes, edges, impact, staleDescendantNames };
}
