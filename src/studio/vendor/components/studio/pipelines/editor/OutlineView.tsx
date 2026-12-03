"use client";
import { useMemo } from "react";
import type { Edge, Node } from "@xyflow/react";
import { Settings2, Trash2 } from "lucide-react";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import { validatePipelineGraph } from "@/lib/pipelines/graph/validate";
import { ConnectionsEditor } from "./ConnectionsEditor";
import { toPipelineGraph, type OperationNodeData } from "./graphMapping";
import { nodeDisplayNames, summarizeNode } from "./nodeSummary";

interface OutlineViewProps {
  projectId: string;
  nodes: Node<OperationNodeData>[];
  edges: Edge[];
  onOpenSettings: (nodeId: string) => void;
  onRemove: (nodeId: string) => void;
  onWire: (nodeId: string, port: string, source: { nodeId: string; port: string } | null) => void;
}

/** The pipeline as a list, in the order the steps run: what each step is, what it is set to, what feeds it, where it goes. For a long pipeline, for working without a pointer,
 *  and for a screen reader — everything the canvas does is here as plain buttons and fields. */
export function OutlineView({ projectId, nodes, edges, onOpenSettings, onRemove, onWire }: OutlineViewProps) {
  const names = useMemo(() => nodeDisplayNames(nodes), [nodes]);
  // Steps in the order they run (the validator's own order), then any a broken graph leaves out.
  const ordered = useMemo(() => {
    const graph = toPipelineGraph(nodes, edges);
    const result = validatePipelineGraph({ id: "outline", projectId, definitionId: "outline", revisionNumber: 0, contentHash: "", nodes: graph.nodes, edges: graph.edges, dependencySnapshots: [], requiredCapabilities: [], createdAt: 0 });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const first = (result.topoOrder ?? []).map((id) => byId.get(id)).filter((n): n is Node<OperationNodeData> => !!n);
    const seen = new Set(first.map((n) => n.id));
    return [...first, ...nodes.filter((n) => !seen.has(n.id))];
  }, [nodes, edges, projectId]);

  if (nodes.length === 0) {
    return <p className="p-6 text-xs text-muted-foreground">No steps yet. Add one from the panel on the left. Each item has an Add button.</p>;
  }

  return (
    <ol className="h-full space-y-2 overflow-y-auto p-3" aria-label="Pipeline steps in running order" data-testid="outline-view">
      {ordered.map((node, index) => {
        const summary = summarizeNode(node.data, edges.filter((e) => e.target === node.id).map((e) => e.targetHandle ?? "primary"));
        return (
          <li key={node.id} className="rounded-lg border border-studio-border bg-studio-panel p-3" data-testid={`outline-step-${node.id}`}>
            <div className="flex items-start gap-2">
              <span className="mt-0.5 w-5 shrink-0 text-right font-mono text-[11px] text-muted-foreground">{index + 1}.</span>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-semibold" title={names.get(node.id)}>
                  {operationLabel(node.data.operationId)}
                </h3>
                {summary.map((line, i) => (
                  <p key={i} className={i === 0 ? "truncate text-xs" : "truncate text-[11px] text-muted-foreground"} title={line}>
                    {line}
                  </p>
                ))}
              </div>
              <button type="button" onClick={() => onOpenSettings(node.id)} aria-label={`Open settings for ${names.get(node.id) ?? node.id}`} className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] hover:bg-muted">
                <Settings2 className="h-3 w-3" /> Settings
              </button>
              <button type="button" onClick={() => onRemove(node.id)} aria-label={`Remove ${names.get(node.id) ?? node.id}`} className="rounded-md border border-border p-1 text-muted-foreground hover:bg-muted hover:text-destructive">
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
            <div className="mt-2 pl-7">
              <ConnectionsEditor node={node} nodes={nodes} edges={edges} names={names} onWire={(port, source) => onWire(node.id, port, source)} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
