"use client";
import { memo, type ReactNode } from "react";
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Circle,
  Trash2,
  HardDriveDownload,
} from "lucide-react";
import { ScrollArea } from "../../../ui/scroll-area";
import { Switch } from "../../../ui/switch";
import { usePrepFlowStore } from "../../../../lib/ml/preprocessing/prepFlowStore";
import {
  presentationFor,
  configurationSummary,
} from "@/lib/ml/preprocessing/nodePresentation";
import { getTransform } from "../../../../lib/ml/preprocessing/registry";
import { topologicalSort } from "../../../../lib/ml/preprocessing/graph/graphUtils";
import { CATEGORY_COLORS } from "../categoryColors";

interface OutlinePanelProps {
  onOpenNodeConfig: (nodeId: string) => void;
}

const STATUS_ICON: Record<string, ReactNode> = {
  not_configured: <Circle className="h-3 w-3 flex-shrink-0 text-destructive" />,
  configured: <AlertTriangle className="h-3 w-3 flex-shrink-0 text-warning" />,
  executed: <CheckCircle2 className="h-3 w-3 flex-shrink-0 text-success" />,
  error: <XCircle className="h-3 w-3 flex-shrink-0 text-destructive" />,
};

/**
 * "Applied Steps", re-scoped for the graph canvas (PLAN §5 + the explicit ask to keep an Applied
 * Steps list users can delete from): a READ-ONLY outline mirroring the canvas graph's steps and
 * outputs, in topological order. Source nodes are deliberately excluded — they're datasets, not
 * "applied steps", and now have their own management surface (DatasetBrowserPanel's checkbox/drag
 * and the Source node's own trash icon on canvas); listing them here just duplicated that with no
 * way to act on them. Clicking a row selects + centers that node on the canvas
 * (PrepFlowCanvas.tsx reacts to selectedNodeId) and opens its config panel for step nodes. It
 * never *adds* anything — that's the palette's job now, not this list's.
 */
export const OutlinePanel = memo(function OutlinePanel({
  onOpenNodeConfig,
}: OutlinePanelProps) {
  const graph = usePrepFlowStore((s) => s.graph);
  const selectedNodeId = usePrepFlowStore((s) => s.selectedNodeId);
  const focusNode = usePrepFlowStore((s) => s.focusNode);
  const removeNode = usePrepFlowStore((s) => s.removeNode);
  const updateNodeData = usePrepFlowStore((s) => s.updateNodeData);

  let sorted = graph?.nodes ?? [];
  try {
    if (graph) sorted = topologicalSort(graph.nodes, graph.edges);
  } catch {
    // cycle shouldn't be reachable via the UI's connection rules — fall back to insertion order
  }
  const ordered = sorted.filter((n) => n.data.kind !== "source");

  return (
    <aside className="flex w-full h-full flex-col overflow-hidden bg-studio-sidebar">
      <div className="flex items-center justify-between border-b border-studio-border px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Applied Steps{ordered.length ? ` (${ordered.length})` : ""}
        </span>
      </div>
      <ScrollArea className="min-w-0 flex-1 p-2">
        {ordered.length === 0 ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            <p>No steps yet.</p>
            <p className="mt-1 text-xs">
              Choose a step from the library, or use Add step after this on a
              dataset.
            </p>
          </div>
        ) : (
          ordered.map((node) => {
            const isSelected = node.id === selectedNodeId;
            if (node.data.kind === "source") {
              // Excluded from `ordered` above — sources aren't "applied steps" and are managed
              // from DatasetBrowserPanel / the Source node's own trash icon instead. Kept as an
              // exhaustiveness fallback only.
              return null;
            }
            if (node.data.kind === "output") {
              return (
                <div
                  key={node.id}
                  className={`mb-1 flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 ${isSelected ? "border-primary" : "border-studio-border"}`}
                >
                  <HardDriveDownload className="h-3 w-3 flex-shrink-0 text-emerald-600" />
                  <span
                    className="min-w-0 flex-1 truncate text-xs"
                    title={node.data.name}
                  >
                    {node.data.name}
                  </span>
                  <button
                    onClick={() => removeNode(node.id)}
                    className="flex-shrink-0 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            }
            const transform = getTransform(node.data.transformId);
            if (!transform) return null;
            const colorClass =
              CATEGORY_COLORS[transform.category] ??
              "bg-gray-100 text-gray-800";
            return (
              <div
                key={node.id}
                className={`mb-1 min-w-0 rounded-lg border px-2 py-1.5 ${isSelected ? "border-primary" : "border-studio-border"} ${!node.data.enabled ? "opacity-50" : ""}`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  {STATUS_ICON[node.data.status]}
                  <button
                    onClick={() => {
                      focusNode(node.id);
                      onOpenNodeConfig(node.id);
                    }}
                    className="min-w-0 flex-1 truncate text-left text-xs font-medium"
                    title={node.data.label ?? presentationFor(transform).name}
                  >
                    {node.data.label ?? presentationFor(transform).name}
                  </button>
                  <Switch
                    checked={node.data.enabled}
                    onCheckedChange={(v) =>
                      updateNodeData(node.id, { enabled: v })
                    }
                    className="scale-75 flex-shrink-0"
                  />
                  <button
                    onClick={() => removeNode(node.id)}
                    className="flex-shrink-0 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
                <span
                  className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[9px] font-medium ${colorClass}`}
                >
                  {configurationSummary(transform, node.data.params)}
                </span>
              </div>
            );
          })
        )}
      </ScrollArea>
    </aside>
  );
});
