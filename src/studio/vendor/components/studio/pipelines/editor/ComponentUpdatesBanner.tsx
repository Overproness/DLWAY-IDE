"use client";
// One line above the canvas when a pipeline this one calls has a newer published version than the one a step is linked to: which step, which pipeline, and a way to take the update.
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { HubButton } from "@/components/studio/datahub/ui/hub";
import { componentUpdates, type ComponentUpdate } from "@/lib/pipelines/components";
import { subscribePipelineEvents } from "@/lib/pipelines/events";
import type { PipelineNode } from "@/lib/pipelines/types";

interface ComponentUpdatesBannerProps {
  nodes: Pick<PipelineNode, "id" | "operationId" | "config">[];
  /** Steps by id, for their names. */
  nameOf: (nodeId: string) => string;
  /** Link these steps to the version published now. */
  onUpdate: (updates: ComponentUpdate[]) => void;
}

export function ComponentUpdatesBanner({ nodes, nameOf, onUpdate }: ComponentUpdatesBannerProps) {
  const [updates, setUpdates] = useState<ComponentUpdate[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => subscribePipelineEvents(() => setTick((n) => n + 1)), []);
  const key = JSON.stringify(nodes.map((n) => [n.id, n.operationId, (n.config as { pipelineId?: string; linkedRevisionId?: string } | undefined)?.pipelineId, (n.config as { linkedRevisionId?: string } | undefined)?.linkedRevisionId]));
  useEffect(() => {
    let cancelled = false;
    void componentUpdates(nodes).then((found) => {
      if (!cancelled) setUpdates(found);
    }).catch(() => {
      if (!cancelled) setUpdates([]);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the parts of the steps that matter
  }, [key, tick]);
  if (updates.length === 0) return null;
  return (
    <div className="flex shrink-0 items-start gap-2 border-b border-studio-border bg-sky-500/10 px-3 py-1.5 text-[11px]" role="status" data-testid="component-updates">
      <RefreshCw className="mt-0.5 h-3 w-3 shrink-0 text-sky-600" />
      <p className="min-w-0 flex-1">
        {updates.map((u) => `“${nameOf(u.nodeId)}” runs version ${u.linkedNumber ?? "?"} of “${u.pipelineName}”; version ${u.currentNumber ?? "?"} is published`).join(". ")}.
      </p>
      <HubButton variant="outline" size="sm" onClick={() => onUpdate(updates)}>
        Update {updates.length === 1 ? "the step" : `${updates.length} steps`}
      </HubButton>
    </div>
  );
}
