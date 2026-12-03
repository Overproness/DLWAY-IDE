// Putting a Hugging Face fine-tune on the Model Builder's canvas from somewhere else: the Fine-Tune
// screen's settings become a model graph asset of the project — the blocks a person would have drawn —
// which is made the active one, and the builder is opened on it.

import { getActiveProject, getAsset, setActiveAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import { requestOpenView } from "@/lib/studioNavigation";
import { autoLayout } from "./graph";
import type { ModelGraph } from "./types";

export interface OpenHubGraphOptions {
  /** The graph's name, which is also what the script's output folder is called. */
  name: string;
  epochs: number;
  batchSize: number;
  /** Stop when validation loss has not improved for this many epochs; omitted leaves early stopping off. */
  earlyStopPatience?: number;
  /** The dataset the script is written for; made the active one so the builder shows it. */
  datasetAssetId?: string | null;
}

/** Saves `graph` as a model graph of the project and opens the builder on it. Null when no project is open. */
export function openHubGraphInBuilder(graph: ModelGraph, options: OpenHubGraphOptions): ProjectAsset | null {
  const project = getActiveProject();
  if (!project) return null;
  const dataset = options.datasetAssetId && getAsset(options.datasetAssetId, project.id) ? options.datasetAssetId : null;
  const laidOut = autoLayout(graph);
  const asset = upsertAsset(
    {
      type: "modelGraph",
      name: options.name,
      status: "ready",
      module: "modelBuilder",
      inputs: dataset ? [dataset] : [],
      // No viewport is stored, so the builder brings the whole graph into view when it opens it.
      metadata: {
        graph: {
          nodes: laidOut.nodes,
          connections: laidOut.connections,
          training: {
            modelName: options.name,
            checkpointFrequency: 0,
            resume: false,
            epochs: options.epochs,
            batchSize: options.batchSize,
            ...(options.earlyStopPatience ? { earlyStoppingEnabled: true, earlyStoppingPatience: options.earlyStopPatience } : null),
          },
          ...(dataset ? { datasetId: dataset } : null),
        },
      },
    },
    project.id,
  );
  if (!asset) return null;
  if (dataset) setActiveAsset("datasetId", dataset);
  setActiveAsset("modelGraphId", asset.id);
  requestOpenView({ view: "model" });
  return asset;
}
