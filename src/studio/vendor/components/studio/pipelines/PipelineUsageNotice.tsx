"use client";
import { useEffect, useState } from "react";
import { Waypoints } from "lucide-react";
import { describeDependents, findPipelinesUsing, type PipelineDependent } from "@/lib/pipelines/assets/dependents";

/** The pipelines that use any of `assetIds`, looked up while `active` (a delete dialog being open). Empty until the answer arrives. */
export function usePipelinesUsing(projectId: string | null, assetIds: string[], active: boolean): PipelineDependent[] {
  const [found, setFound] = useState<{ key: string; dependents: PipelineDependent[] } | null>(null);
  const key = `${projectId ?? ""}|${assetIds.join(",")}`;
  useEffect(() => {
    if (!active || !projectId || assetIds.length === 0) return;
    let cancelled = false;
    void findPipelinesUsing(projectId, assetIds)
      .then((dependents) => {
        if (!cancelled) setFound({ key, dependents });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // `key` stands for projectId + assetIds
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key]);
  return active && found?.key === key ? found.dependents : [];
}

/** A line under a delete confirmation naming the pipelines the delete would break. Renders nothing when there are none. */
export function PipelineUsageNotice({ dependents, trashed }: { dependents: PipelineDependent[]; trashed?: boolean }) {
  if (dependents.length === 0) return null;
  return (
    <span className="mt-2 flex items-start gap-1.5 rounded-md border border-hub-warn/40 bg-hub-warn/10 px-2 py-1.5 text-xs text-foreground" data-testid="pipeline-usage-notice">
      <Waypoints className="mt-0.5 h-3.5 w-3.5 shrink-0 text-hub-warn" />
      <span>{describeDependents(dependents, { trashed })}</span>
    </span>
  );
}
