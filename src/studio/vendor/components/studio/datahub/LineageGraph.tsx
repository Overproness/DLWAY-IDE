"use client";

// Lineage & impact — design artboard 13a ("sources → transform → consumers · impact before a
// breaking change"), rendered as the profile screen's Lineage tab. Built over the real ProjectAsset
// DAG (lib/dataHub/lineageGraph.ts — see its header for what is and isn't recorded, e.g. dashboards
// record no lineage today). A read-only React Flow diagram laid out by hop distance; clicking a
// node focuses its subgraph, "View affected" focuses everything downstream.
//
// "Column level" traces columns through this dataset's recipe versions (lineage/ColumnLineageView).
// Upstream "notify me / auto-rerun" from the mockup isn't offered — there is no scheduler;
// what is real, and shown instead, is ProjectAsset.status === "stale" on dependents built from an
// older version.

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  Handle,
  Position,
  type Edge as RFEdge,
  type Node as RFNode,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { getActiveProject, type ProjectAssetType } from "@/lib/project-store";
import { buildLineageGraph, labelForAssetType, type LineageNode } from "@/lib/dataHub/lineageGraph";
import { cn } from "@/lib/utils";
import { Hint, HubButton, Panel, SectionLabel, Segmented } from "./ui/hub";
import { ZoomPill } from "./ui/ZoomPill";
import { ColumnLineageView } from "./lineage/ColumnLineageView";
import { VersionTrail } from "./lineage/VersionTrail";

const COLUMN_WIDTH = 360;
const ROW_HEIGHT = 140;

const TYPE_GLYPH: Partial<Record<ProjectAssetType, string>> = {
  sourceFile: "▤",
  dataSource: "⛁",
  dataset: "▦",
  datasetVersion: "⑂",
  transformRecipe: "⇄",
  prepFlow: "⇄",
  semanticModel: "⧉",
  visualReport: "▥",
  visualPage: "▥",
  visualTile: "▥",
  modelGraph: "◇",
  generatedCode: "{ }",
  trainingRun: "▶",
  modelArtifact: "◆",
  evaluationRun: "✓",
  predictionDataset: "▦",
  deploymentConfig: "◈",
};

interface CardData extends Record<string, unknown> {
  node: LineageNode;
  dimmed: boolean;
  selected: boolean;
  /** Marked by "View affected": this asset would be hit by a change to the dataset. */
  affected: boolean;
  onSelect: () => void;
}

interface LabelData extends Record<string, unknown> {
  label: string;
}

function subtitleFor(node: LineageNode): string {
  if (node.kind === "target") return `this dataset · ${node.status}`;
  const hops = Math.abs(node.depth);
  if (node.kind === "ancestor") return hops === 1 ? `direct input · ${node.status}` : `${hops} hops upstream`;
  if (node.status === "stale") return "built from an earlier version";
  return hops === 1 ? `reads this dataset · ${node.status}` : `${hops} hops downstream`;
}

function LineageCard({ data }: NodeProps & { data: CardData }) {
  const { node, dimmed, selected, affected, onSelect } = data;
  const isTarget = node.kind === "target";
  const stale = node.status === "stale";
  return (
    <div
      onClick={onSelect}
      style={{ width: isTarget ? 228 : 210, opacity: dimmed ? 0.28 : 1 }}
      className={cn(
        "flex cursor-pointer flex-col gap-[3px] rounded-[11px] border px-[13px] py-[11px] text-foreground transition-opacity",
        isTarget
          ? "border-primary/55 bg-card bg-gradient-to-b from-primary/15 to-transparent shadow-[0_12px_40px_hsl(var(--primary)/0.18)]"
          : affected
            ? "border-hub-danger/70 bg-card bg-gradient-to-b from-hub-danger/10 to-transparent shadow-[0_12px_32px_color-mix(in_oklch,var(--hub-danger)_22%,transparent)]"
            : stale
            ? "border-hub-warn/45 bg-card shadow-[0_12px_32px_hsl(0_0%_0%/0.22)]"
            : "border-border bg-card shadow-[0_12px_32px_hsl(0_0%_0%/0.22)]",
        selected && "ring-1 ring-primary/60",
      )}
    >
      <Handle type="target" position={Position.Left} className="!h-1.5 !min-h-0 !w-1.5 !min-w-0 !border-0 !bg-muted-foreground/60" isConnectable={false} />
      <span className={cn("truncate font-mono text-[9.5px] uppercase tracking-[0.1em]", isTarget ? "text-primary" : "text-muted-foreground")}>
        {TYPE_GLYPH[node.type] ?? "◦"} {labelForAssetType(node.type)}
      </span>
      <span className={cn("truncate font-semibold", isTarget ? "text-sm" : "text-[13px]")} title={node.name}>
        {node.name}
      </span>
      <span className={cn("truncate font-mono text-[10.5px]", affected ? "text-hub-danger" : stale ? "text-hub-warn" : "text-muted-foreground")}>
        {affected ? `affected · ${subtitleFor(node)}` : subtitleFor(node)}
      </span>
      <Handle type="source" position={Position.Right} className="!h-1.5 !min-h-0 !w-1.5 !min-w-0 !border-0 !bg-primary" isConnectable={false} />
    </div>
  );
}

function ColumnLabel({ data }: NodeProps & { data: LabelData }) {
  return <span className="pointer-events-none whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground/70">{data.label}</span>;
}

const nodeTypes: NodeTypes = { lineage: LineageCard, columnLabel: ColumnLabel };

type Focus = { kind: "node"; id: string } | { kind: "downstream" } | null;

function LineageCanvas({ datasetId }: { datasetId: string }) {
  const [focus, setFocus] = useState<Focus>(null);
  const graph = useMemo(() => buildLineageGraph(datasetId, getActiveProject()?.id ?? undefined), [datasetId]);
  const { fitView } = useReactFlow();

  /** Everything a change to this dataset would reach: the descendants, nearest first. */
  const affectedNodes = useMemo(() => (graph ? graph.nodes.filter((n) => n.kind === "descendant").sort((a, b) => a.depth - b.depth) : []), [graph]);
  const showingAffected = focus?.kind === "downstream";
  const affectedIds = useMemo(() => new Set(showingAffected ? affectedNodes.map((n) => n.id) : []), [showingAffected, affectedNodes]);

  // "View affected" brings the affected assets into frame (with the dataset itself, for context),
  // and clearing it returns to the whole graph. Without this the button changed nothing visible
  // whenever every node was already on screen.
  useEffect(() => {
    if (!graph) return;
    const frame = requestAnimationFrame(() => {
      if (showingAffected) {
        void fitView({ nodes: [{ id: graph.targetId }, ...affectedNodes.map((n) => ({ id: n.id }))], padding: 0.35, maxZoom: 1.1, duration: 350 });
      } else {
        void fitView({ padding: 0.3, maxZoom: 1, duration: 350 });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [showingAffected, graph, affectedNodes, fitView]);

  const highlighted = useMemo(() => {
    const set = new Set<string>();
    if (!graph || !focus) return set;
    if (focus.kind === "downstream") {
      for (const n of graph.nodes) if (n.kind !== "ancestor") set.add(n.id);
      return set;
    }
    set.add(focus.id);
    for (const e of graph.edges) {
      if (e.from === focus.id) set.add(e.to);
      if (e.to === focus.id) set.add(e.from);
    }
    return set;
  }, [graph, focus]);

  const { nodes, edges } = useMemo(() => {
    if (!graph) return { nodes: [] as RFNode[], edges: [] as RFEdge[] };
    const byDepth = new Map<number, LineageNode[]>();
    for (const n of graph.nodes) byDepth.set(n.depth, [...(byDepth.get(n.depth) ?? []), n]);
    const rfNodes: RFNode[] = [];
    const minDepth = Math.min(...byDepth.keys());
    for (const [depth, group] of byDepth) {
      const top = -((group.length - 1) * ROW_HEIGHT) / 2;
      const label = depth === 0 ? "this dataset" : depth < 0 ? (depth === minDepth ? "sources" : "upstream") : depth === 1 ? "consumers" : "downstream";
      rfNodes.push({
        id: `label:${depth}`,
        type: "columnLabel",
        position: { x: depth * COLUMN_WIDTH + 2, y: top - 36 },
        data: { label } satisfies LabelData,
        draggable: false,
        selectable: false,
        connectable: false,
      });
      group.forEach((n, i) => {
        rfNodes.push({
          id: n.id,
          type: "lineage",
          position: { x: depth * COLUMN_WIDTH, y: top + i * ROW_HEIGHT },
          data: {
            node: n,
            dimmed: focus !== null && !highlighted.has(n.id),
            selected: focus?.kind === "node" && focus.id === n.id,
            affected: affectedIds.has(n.id),
            onSelect: () => setFocus((cur) => (cur?.kind === "node" && cur.id === n.id ? null : { kind: "node", id: n.id })),
          } satisfies CardData,
          draggable: false,
          connectable: false,
        });
      });
    }
    const depthById = new Map(graph.nodes.map((n) => [n.id, n.depth]));
    const rfEdges: RFEdge[] = graph.edges.map((e) => {
      const downstream = (depthById.get(e.from) ?? 0) >= 0;
      const active = focus === null || (highlighted.has(e.from) && highlighted.has(e.to));
      const hit = affectedIds.has(e.to) && (affectedIds.has(e.from) || e.from === graph.targetId);
      return {
        id: e.id,
        source: e.from,
        target: e.to,
        animated: hit,
        style: {
          stroke: hit ? "var(--hub-danger)" : downstream ? "hsl(var(--primary))" : "hsl(var(--muted-foreground))",
          strokeWidth: 1.5,
          opacity: active ? (downstream ? 0.9 : 0.55) : 0.1,
        },
      };
    });
    return { nodes: rfNodes, edges: rfEdges };
  }, [graph, focus, highlighted, affectedIds]);

  if (!graph) return <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Couldn&apos;t find this dataset&apos;s project asset record.</div>;

  const selectedNode = focus?.kind === "node" ? (graph.nodes.find((n) => n.id === focus.id) ?? null) : null;
  const impactTotal = graph.impact.reduce((sum, g) => sum + g.count, 0);
  const lonely = graph.nodes.length === 1;

  return (
    <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
      <div className="hub-dots relative min-w-0 flex-1" onClick={(e) => e.target === e.currentTarget && setFocus(null)}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          nodesDraggable={false}
          nodesConnectable={false}
          panOnScroll
          onPaneClick={() => setFocus(null)}
          fitView
          fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
          proOptions={{ hideAttribution: true }}
          className="!bg-transparent"
        >
          <ZoomPill floating />
        </ReactFlow>
        {lonely && (
          <div className="pointer-events-none absolute inset-x-0 top-[62%] text-center text-[11.5px] text-muted-foreground">
            No inputs or consumers recorded yet. PrepFlow flows, model graphs and training runs that read this dataset show up here.
          </div>
        )}
        <span className="pointer-events-none absolute bottom-3.5 left-5 font-mono text-[10.5px] text-muted-foreground/70">
          click a node to focus its subgraph · violet edges flow downstream from this dataset
        </span>
      </div>

      <aside className="flex w-[300px] shrink-0 flex-col gap-[9px] overflow-y-auto border-l border-border/70 p-3.5">
        <VersionTrail datasetId={datasetId} />
        <SectionLabel>Impact · if this dataset changes</SectionLabel>
        {impactTotal === 0 ? (
          <Panel className="px-[13px] py-[11px] text-[12px] text-muted-foreground">Nothing depends on this dataset yet, changing it breaks nothing downstream.</Panel>
        ) : (
          <Panel tone="danger" className="flex flex-col gap-2 px-[13px] py-[11px]">
            <span className="text-[12.5px] font-semibold text-hub-danger">
              Affects {impactTotal} thing{impactTotal === 1 ? "" : "s"} downstream:
            </span>
            <div className="flex flex-col gap-[5px] font-mono text-[11px] text-foreground/75">
              {graph.impact.map((g) => (
                <span key={g.type} className="truncate" title={g.names.join(", ")}>
                  {g.count} {g.label.toLowerCase()}
                  {g.count === 1 ? "" : "s"} <span className="text-muted-foreground">· {g.names.join(", ")}</span>
                </span>
              ))}
            </div>
            <HubButton variant={showingAffected ? "outline" : "solid"} size="sm" className="self-start" aria-pressed={showingAffected} onClick={() => setFocus(showingAffected ? null : { kind: "downstream" })}>
              {showingAffected ? "Clear highlight" : "View affected →"}
            </HubButton>
          </Panel>
        )}

        {showingAffected && (
          <>
            <SectionLabel className="mt-2">Affected · nearest first</SectionLabel>
            <div className="flex flex-col gap-1">
              {affectedNodes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => setFocus({ kind: "node", id: n.id })}
                  className="flex flex-col rounded-md border border-hub-danger/30 bg-hub-danger/[0.06] px-2.5 py-1.5 text-left hover:border-hub-danger/60"
                >
                  <span className="truncate text-[12.5px] font-medium">{n.name}</span>
                  <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                    {labelForAssetType(n.type)} · {n.depth === 1 ? "reads this dataset directly" : `${n.depth} hops downstream`}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        {graph.staleDescendantNames.length > 0 && (
          <>
            <SectionLabel className="mt-2">Stale dependents</SectionLabel>
            <Panel tone="warn" className="flex flex-col gap-2 px-[13px] py-[11px] text-[12.5px] text-foreground/90">
              <span>
                {graph.staleDescendantNames.length} built from an earlier version, re-run {graph.staleDescendantNames.length === 1 ? "it" : "them"} to pick up the current data.
              </span>
              <span className="font-mono text-[11px] text-hub-warn">{graph.staleDescendantNames.join(", ")}</span>
            </Panel>
          </>
        )}

        {selectedNode && (
          <>
            <SectionLabel className="mt-2">Selected · {selectedNode.name}</SectionLabel>
            <div className="flex flex-col gap-[5px] text-xs text-muted-foreground">
              <span>
                type <span className="text-foreground/90">{labelForAssetType(selectedNode.type)}</span>
              </span>
              <span>
                status <span className={selectedNode.status === "stale" ? "text-hub-warn" : "text-foreground/90"}>{selectedNode.status}</span>
              </span>
              <span>
                relation{" "}
                <span className="text-foreground/90">
                  {selectedNode.kind === "target" ? "this dataset" : `${Math.abs(selectedNode.depth)} hop${Math.abs(selectedNode.depth) === 1 ? "" : "s"} ${selectedNode.kind === "ancestor" ? "upstream" : "downstream"}`}
                </span>
              </span>
            </div>
          </>
        )}

        <Hint className="mt-auto">Edges here are dataset-to-asset. Switch to Column level to trace individual columns through recipes.</Hint>
      </aside>
    </div>
  );
}

export function LineageGraph({
  datasetId,
  currentVersionId,
  initialColumn,
  controlsSlot,
}: {
  datasetId: string;
  currentVersionId: string;
  /** Opens straight on Column level, tracing this column of the current version. */
  initialColumn?: string | null;
  controlsSlot?: HTMLElement | null;
}) {
  const [level, setLevel] = useState<"dataset" | "column">(initialColumn ? "column" : "dataset");
  const control = (
    <Segmented
      value={level}
      onChange={setLevel}
      options={[
        { value: "dataset", label: "Dataset level" },
        { value: "column", label: "Column level", title: "Trace columns through this dataset's recipes" },
      ]}
    />
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {controlsSlot ? createPortal(control, controlsSlot) : <div className="flex items-center border-b border-border/70 px-4 py-2">{control}</div>}
      {level === "column" ? (
        <ColumnLineageView key={initialColumn ?? ""} datasetId={datasetId} currentVersionId={currentVersionId} initialColumn={initialColumn} />
      ) : (
        <ReactFlowProvider>
          <LineageCanvas datasetId={datasetId} />
        </ReactFlowProvider>
      )}
    </div>
  );
}
