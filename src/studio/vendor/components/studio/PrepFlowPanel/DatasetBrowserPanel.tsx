"use client";
import { memo, useCallback, useMemo, useState } from "react";
import { Database, FileText, Plus } from "lucide-react";
import { ScrollArea } from "../../ui/scroll-area";
import { Checkbox } from "../../ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../ui/tabs";
import { usePrepFlowStore } from "../../../lib/ml/preprocessing/prepFlowStore";
import type { DataSource } from "../../../lib/dataHub/types";
import { NodePalette } from "./canvas/NodePalette";

interface DatasetBrowserPanelProps {
  onConfigure?: (id: string) => void;
  activeDataset: DataSource | null;
  onOpenDataHub?: () => void;
}

function rowCountLabel(source: DataSource): string {
  const n =
    source.access === "inline" ? source.records.length : source.totalRows;
  return `${n.toLocaleString()} rows`;
}

/** Drag payload MIME for dragging an unattached dataset row straight onto the canvas — mirrors
 *  NodePalette's PALETTE_DRAG_MIME so PrepFlowCanvas's onDrop can tell the two kinds of drag
 *  apart. Payload is `{id, name}` JSON so the drop handler doesn't need a second store lookup. */
export const DATASET_DRAG_MIME = "application/prepflow-dataset-attach";

/** Left panel of the PrepFlow tab: "Datasets" tab attaches/detaches Data Hub datasets to this
 *  workflow — attaching (via the checkbox, or by dragging a row onto the canvas) creates an
 *  always-present Source node, no picker/dropdown involved, so every dataset is equally usable in
 *  any join/union by drawing a connection to it (this replaces the old datasetPicker mechanism
 *  the "one dataset green, other grey" report was about). Unchecking (or the Source node's own
 *  trash icon on canvas) detaches it. "Nodes" tab is the draggable transform-node palette (§3.2). */
export const DatasetBrowserPanel = memo(function DatasetBrowserPanel({
  activeDataset,
  onOpenDataHub,
  onConfigure,
}: DatasetBrowserPanelProps) {
  const [tab, setTab] = useState("datasets");
  const configure = useCallback(
    (id: string) => {
      setTab("nodes");
      onConfigure?.(id);
    },
    [onConfigure],
  );
  const addingAfterId = usePrepFlowStore((s) => s.addingAfterId);
  const setAddingAfter = usePrepFlowStore((s) => s.setAddingAfter);
  const availableDatasets = usePrepFlowStore((s) => s.availableDatasets);
  const attachedDatasetIds = usePrepFlowStore((s) => s.attachedDatasetIds);
  const attachDataset = usePrepFlowStore((s) => s.attachDataset);
  const detachDataset = usePrepFlowStore((s) => s.detachDataset);

  const attachedSet = useMemo(
    () => new Set(attachedDatasetIds),
    [attachedDatasetIds],
  );

  return (
    <aside className="flex w-full h-full flex-col bg-studio-sidebar">
      <Tabs
        value={addingAfterId ? "nodes" : tab}
        onValueChange={(value) => {
          setTab(value);
          if (value === "datasets") setAddingAfter(null);
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList className="mx-2 mt-2 w-fit">
          <TabsTrigger value="datasets" className="text-xs">
            Datasets
          </TabsTrigger>
          <TabsTrigger value="nodes" className="text-xs">
            Steps
          </TabsTrigger>
        </TabsList>

        <TabsContent
          value="datasets"
          className="mt-0 flex min-h-0 flex-1 flex-col"
        >
          <div className="flex items-center justify-between border-b border-studio-border px-3 py-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Attached
            </span>
            <button
              type="button"
              onClick={onOpenDataHub}
              title="Load more datasets from Data Hub"
              className="flex h-5 w-5 items-center justify-center rounded hover:bg-muted"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          <ScrollArea className="min-h-0 flex-1">
            <div className="p-1.5">
              {availableDatasets.length === 0 && (
                <p className="p-2 text-xs text-muted-foreground">
                  No datasets loaded yet, use Data Hub to add some.
                </p>
              )}
              {availableDatasets.map((source) => {
                const attached = attachedSet.has(source.id);
                return (
                  <label
                    key={source.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(
                        DATASET_DRAG_MIME,
                        JSON.stringify({ id: source.id, name: source.name }),
                      );
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    title={`Drag onto the canvas, or check to attach "${source.name}"`}
                    className="flex cursor-grab items-center gap-2 rounded-sm px-2 py-1.5 hover:bg-muted/50 active:cursor-grabbing"
                  >
                    <Checkbox
                      checked={attached}
                      onCheckedChange={(checked) => {
                        if (checked) attachDataset(source.id, source.name);
                        else detachDataset(source.id);
                      }}
                    />
                    {source.sourceKind === "databaseQuery" ? (
                      <Database className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                    ) : (
                      <FileText className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs" title={source.name}>
                        {source.name}
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {rowCountLabel(source)}
                      </p>
                    </div>
                    {source.id === activeDataset?.id && (
                      <span className="flex-shrink-0 rounded-sm bg-primary/10 px-1 text-[9px] font-medium text-primary">
                        active
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent
          value="nodes"
          className="mt-0 flex min-h-0 flex-1 flex-col"
        >
          <NodePalette onConfigure={configure} />
        </TabsContent>
      </Tabs>
    </aside>
  );
});
