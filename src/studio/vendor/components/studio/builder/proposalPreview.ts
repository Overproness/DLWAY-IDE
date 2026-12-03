// What the canvas draws while a proposal from the command bar is waiting to be applied: the graph the edit WOULD leave, with the layers it adds drawn as ghosts (dashed, marked
// "new") and the layers whose settings it changes marked "changed". The real canvas is not touched; the preview is only what is drawn in its place until Apply or Discard.

import { compactShape, inferGraphShapes, shapeContextFor } from "./shapes";
import { isAnnotation, nodeSummary, nodeTitle } from "./nodeMeta";
import type { Proposal } from "./canvasProposal";
import type { NodeView } from "./FlowCanvas";
import type { SharedDataset } from "./types";

export function proposalNodeViews(proposal: Proposal, dataset: SharedDataset | null = null): NodeView[] {
  const added = new Set(proposal.added);
  const before = new Map(proposal.before.nodes.map((n) => [n.id, n]));
  const report = inferGraphShapes(proposal.graph, shapeContextFor(dataset, proposal.graph.nodes));
  return proposal.graph.nodes.map((node) => {
    const was = before.get(node.id);
    const changed = !!was && Object.keys(node.config).some((key) => was.config[key] !== node.config[key]);
    const annotation = isAnnotation(node.type);
    const output = report.nodes.get(node.id)?.output;
    return {
      id: node.id,
      kind: node.type === "comment" ? "note" : node.type === "group_box" ? "frame" : "layer",
      x: node.x,
      y: node.y,
      selected: false,
      data: {
        nodeType: node.type,
        title: nodeTitle(node),
        summary: nodeSummary(node.type, node.config),
        shape: annotation || !output ? null : compactShape(output),
        params: null,
        problem: null,
        ...(added.has(node.id) ? { ghost: true } : null),
        ...(changed ? { changed: true } : null),
        ...(node.type === "group_box" ? { width: Math.max(100, Math.min(2000, Number(node.config.width) || 400)), height: Math.max(100, Math.min(2000, Number(node.config.height) || 300)) } : null),
      },
    } satisfies NodeView;
  });
}
