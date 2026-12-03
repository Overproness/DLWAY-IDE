// Linked components. A "Run pipeline" or "Loop" step calls another pipeline of the project. Left alone it always runs that pipeline's newest published version. Linked to a version (`linkedRevisionId`) it keeps
// running THAT version, however many are published after it, and the editor says when a newer one is there — with a way to take it. This is the notice and the update; the steps run the linked version themselves.
import { getDefinition, getRevision } from "./definitions/revisionStore";
import type { PipelineNode } from "./types";

export const CALLING_OPERATIONS = new Set(["pipeline.run", "control.loop"]);

export interface ComponentUpdate {
  nodeId: string;
  pipelineId: string;
  pipelineName: string;
  /** The revision numbers: the one the step is linked to, and the newest published. */
  linkedNumber: number | undefined;
  currentNumber: number | undefined;
  currentRevisionId: string;
}

/** What a calling step is linked to, or undefined when it follows the newest. */
export function linkedRevisionOf(node: Pick<PipelineNode, "operationId" | "config">): string | undefined {
  if (!CALLING_OPERATIONS.has(node.operationId)) return undefined;
  const id = (node.config as { linkedRevisionId?: unknown } | undefined)?.linkedRevisionId;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** The linked steps whose component has a newer published version than the one they are linked to. A step that follows the newest has nothing to update; one whose component was deleted or has no published version is not listed. */
export async function componentUpdates(nodes: readonly Pick<PipelineNode, "id" | "operationId" | "config">[]): Promise<ComponentUpdate[]> {
  const out: ComponentUpdate[] = [];
  for (const node of nodes) {
    const linked = linkedRevisionOf(node);
    if (!linked) continue;
    const pipelineId = (node.config as { pipelineId?: string }).pipelineId;
    if (!pipelineId) continue;
    const definition = await getDefinition(pipelineId);
    if (!definition?.publishedRevisionId || definition.publishedRevisionId === linked) continue;
    const [current, was] = await Promise.all([getRevision(definition.publishedRevisionId), getRevision(linked)]);
    out.push({ nodeId: node.id, pipelineId, pipelineName: definition.name, linkedNumber: was?.revisionNumber, currentNumber: current?.revisionNumber, currentRevisionId: definition.publishedRevisionId });
  }
  return out;
}

/** The steps with the given ones linked to the version now published (all the out-of-date ones when no ids are given). */
export function withUpdatedLinks(nodes: readonly PipelineNode[], updates: readonly ComponentUpdate[], only?: readonly string[]): PipelineNode[] {
  const byNode = new Map(updates.filter((u) => !only || only.includes(u.nodeId)).map((u) => [u.nodeId, u]));
  return nodes.map((n) => {
    const update = byNode.get(n.id);
    return update ? { ...n, config: { ...(n.config as Record<string, unknown>), linkedRevisionId: update.currentRevisionId } } : n;
  });
}

/** The step linked to the version that is published now (or unlinked, so that it follows the newest again). */
export async function linkStep(node: PipelineNode, link: boolean): Promise<PipelineNode> {
  const config = { ...(node.config as Record<string, unknown>) };
  if (!link) {
    delete config.linkedRevisionId;
    return { ...node, config };
  }
  const definition = await getDefinition(String(config.pipelineId ?? ""));
  if (definition?.publishedRevisionId) config.linkedRevisionId = definition.publishedRevisionId;
  return { ...node, config };
}
