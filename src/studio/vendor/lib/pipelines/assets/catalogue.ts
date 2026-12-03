// The P0 "asset catalogue" spike (ticket PIPE-001): classify every real ProjectAsset into one of
// four buckets so a future pipeline editor can distinguish "reusable executable configuration"
// from "historical evidence," an unavailable asset, or a type with no adapter yet — rather than
// treating every historical artifact in project lineage as an executable step (plan §4.1).
//
// This only classifies existing assets; it does not resolve versions or execute anything.

import { getProjectAssets, type ProjectAsset, type ProjectAssetType } from "@/lib/project-store";
import type { AssetCatalogueBucket, AssetCatalogueEntry } from "../types";

/** Per-type default. Overridden per-instance by classifyAsset() for an archived/failed asset,
 *  regardless of type. */
const TYPE_BUCKET: Record<ProjectAssetType, AssetCatalogueBucket> = {
  researchSession: "historical-evidence-only", researchDocument: "historical-evidence-only", researchSpec: "unsupported-no-adapter-yet", researchGeneration: "historical-evidence-only", researchFigure: "historical-evidence-only",
  dataSource: "reusable-executable",
  datasetVersion: "reusable-executable",
  transformRecipe: "reusable-executable",
  // serializePrepFlow's output is a directly-runnable PreprocessingPipeline, but today only ever
  // the *flattened linear chain* — flatten.ts throws on any multiInput node, and nothing persists
  // the full PreprocessingGraph yet (see graph/graphSerialization.ts's own spike). Still counts as
  // reusable-executable: what's saved does run, it just can't represent a join/union today.
  prepFlow: "reusable-executable",

  trainingRun: "historical-evidence-only",
  evaluationRun: "historical-evidence-only",

  // Dead legacy tag — confirmed zero construction sites in current code (lib/project-store.ts's
  // own ProjectAssetType comment: only reachable pre-migration, via lib/dataHub/model/migrate.ts).
  dataset: "unavailable",

  // Real asset types with no pipeline adapter yet (plan §2.2: "evaluationRun, predictionDataset,
  // and deploymentConfig exist as asset types, but a complete unified pipeline-ready
  // implementation is not established by those declarations" — modelArtifact and the rest below
  // are the same situation, no adapter built in P0).
  semanticModel: "unsupported-no-adapter-yet",
  visualReport: "unsupported-no-adapter-yet",
  visualPage: "unsupported-no-adapter-yet",
  visualTile: "unsupported-no-adapter-yet",
  // A saved Model Builder graph is a training recipe: ml.trainModelGraph trains it (tabular
  // neural-network graphs) and ml.trainClassical scores a classical-ML one; each refuses the other's kind with a message.
  modelGraph: "reusable-executable",
  generatedCode: "unsupported-no-adapter-yet",
  // A trained model kept in browser storage becomes a ml.readModel source node; one saved only on disk
  // is listed but must be imported first (the asset panel greys it out).
  modelArtifact: "reusable-executable",
  // Fitted statistics kept from a Fit preprocessing step; ml.readFitted hands them to Apply preprocessing.
  fittedPreprocessing: "reusable-executable",
  // A quality gate's recorded decision: evidence of what was approved or rejected, not a step.
  gateDecision: "historical-evidence-only",
  // A named set of fine-tuning settings; dropped on the canvas it becomes an ml.fineTuneModel step.
  fineTuneRecipe: "reusable-executable",
  // Files generated for use outside DLWAY (ml.exportFineTuneScript); a result, not a step.
  exportBundle: "historical-evidence-only",
  // A dashboard refresh recorded by report.refreshDashboard; evidence of what fed the report, not a step.
  reportSnapshot: "historical-evidence-only",
  // The record a Validate data step leaves of what it checked; evidence, not a step.
  validationReport: "historical-evidence-only",
  // What explains a model (SHAP values, permutation importance) and the record of a settings search; results, not steps.
  explanation: "historical-evidence-only",
  tuningStudy: "historical-evidence-only",
  // The notes and comment threads people left on cells, visuals and pages; conversation, not a step.
  commentThreads: "historical-evidence-only",
  projectGovernance: "historical-evidence-only",
  // What ml.batchPredict produces (registered with the predictions' lineage); a result, not a step.
  predictionDataset: "historical-evidence-only",
  // What deploy.buildPackage produces (a generated package's files and manifest); a result, not a step.
  deploymentConfig: "historical-evidence-only",
  // Speculative: zero observed construction sites for this type anywhere in the current codebase
  // (only referenced in label/icon lookup maps) — classified for completeness, not from a real,
  // observed instance the way every other row here is.
  sourceFile: "unsupported-no-adapter-yet",
};

const REASON: Record<AssetCatalogueBucket, string> = {
  "reusable-executable": "Has enough saved configuration to become a pipeline node.",
  "historical-evidence-only": "Informative provenance, not itself a re-executable step.",
  unavailable: "Archived, failed, or a dead/legacy asset type.",
  "unsupported-no-adapter-yet": "No pipeline adapter exists for this asset type yet.",
};

export function classifyAssetType(type: ProjectAssetType): AssetCatalogueBucket {
  return TYPE_BUCKET[type];
}

/** Per-instance status overrides the type default: an archived or failed asset is unavailable
 *  regardless of what its type would otherwise suggest. */
export function classifyAsset(asset: ProjectAsset): AssetCatalogueEntry {
  if (asset.status === "archived" || asset.status === "failed") {
    return { assetId: asset.id, type: asset.type, bucket: "unavailable", reason: `Asset status is "${asset.status}".` };
  }
  const bucket = classifyAssetType(asset.type);
  return { assetId: asset.id, type: asset.type, bucket, reason: REASON[bucket] };
}

export function classifyProjectAssets(projectId?: string): AssetCatalogueEntry[] {
  return getProjectAssets(projectId).map(classifyAsset);
}
