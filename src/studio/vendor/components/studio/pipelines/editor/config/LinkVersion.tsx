"use client";
// "Keep this version": a step that calls another pipeline can stay on the version published now (and be told when a newer one comes) instead of always taking the newest.
import type { PipelineDefinition } from "@/lib/pipelines/types";

export function LinkVersion({ pipeline, linkedRevisionId, onChange }: { pipeline: PipelineDefinition | undefined; linkedRevisionId: string | undefined; onChange: (linkedRevisionId: string | undefined) => void }) {
  if (!pipeline?.publishedRevisionId) return null;
  const outOfDate = !!linkedRevisionId && linkedRevisionId !== pipeline.publishedRevisionId;
  return (
    <div className="space-y-1 border-t border-border pt-3">
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={!!linkedRevisionId} onChange={(e) => onChange(e.target.checked ? pipeline.publishedRevisionId : undefined)} />
        Keep the version published now
      </label>
      <p className="text-[10px] text-muted-foreground">
        {linkedRevisionId
          ? outOfDate
            ? `“${pipeline.name}” has a newer published version. This step keeps running the one it is linked to until you update it.`
            : "This step runs this version, however many are published after it, and the pipeline tells you when there is a newer one."
          : "Without this, the step always runs the newest published version."}
      </p>
      {outOfDate && (
        <button type="button" className="rounded border border-border px-2 py-0.5 text-[10px] font-medium hover:bg-foreground/5" onClick={() => onChange(pipeline.publishedRevisionId)}>
          Update to the newest
        </button>
      )}
    </div>
  );
}
