import type { DataSource } from "@/lib/dataHub/types";
import type { PreprocessingGraph } from "./graph/types";
import { getDescendantIds } from "./graph/graphUtils";
import { getTransform } from "./registry";
import { presentationFor } from "./nodePresentation";

export function nodeInputOptions(
  graph: PreprocessingGraph | null,
  nodeId: string,
  datasets: DataSource[],
) {
  const excluded = new Set([
    nodeId,
    ...getDescendantIds(graph?.edges ?? [], nodeId),
  ]);
  const choices = datasets.map((dataset) => ({
    id: `source-${dataset.id}`,
    label: `Dataset · ${dataset.name}`,
  }));
  for (const node of graph?.nodes ?? []) {
    if (node.data.kind === "step") {
      const transform = getTransform(node.data.transformId);
      choices.push({
        id: node.id,
        label: `Step · ${node.data.label ?? (transform ? presentationFor(transform).name : node.data.transformId)}`,
      });
    } else if (
      node.data.kind === "source" &&
      !choices.some((c) => c.id === node.id)
    )
      choices.push({
        id: node.id,
        label: `Dataset · ${node.data.datasetName}`,
      });
  }
  return choices.filter((choice) => !excluded.has(choice.id));
}
