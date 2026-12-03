"use client";
import { useEffect, useState } from "react";
import { Plus, Waypoints } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { listDefinitionsByProject } from "@/lib/pipelines/definitions/revisionStore";
import type { PipelineDefinition } from "@/lib/pipelines/types";
import { requestAddStep } from "@/lib/pipelines/operations/addToPipeline";

type Step = { operationId: string; config: unknown };

interface AddToPipelineMenuProps {
  projectId: string;
  /** The step to add — built when a pipeline is chosen, so it reflects the asset as it is then. Null/rejecting means it can't be used as one. */
  step: () => Promise<Step | null> | Step | null;
  /** What to call a new pipeline made for this step. */
  suggestedName?: string;
  /** Shown on the button; icon-only when omitted. */
  label?: string;
  /** Names what is being added, for the button's tooltip and its screen-reader label. */
  what: string;
  /** Said when the step can't be made (an unsaved workflow, say); a generic sentence otherwise. */
  unavailable?: string;
  className?: string;
}

/** A small menu on an asset in another module: put this on a pipeline's canvas — in a new pipeline or one that exists. The step is
 *  added to the pipeline's draft in the editor, unsaved, so nothing is written or run until the person saves or runs it there. */
export function AddToPipelineMenu({ projectId, step, suggestedName, label, what, unavailable, className }: AddToPipelineMenuProps) {
  const [open, setOpen] = useState(false);
  const [pipelines, setPipelines] = useState<PipelineDefinition[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void listDefinitionsByProject(projectId)
      .then((all) => {
        if (!cancelled) setPipelines(all.filter((d) => !d.archived).sort((a, b) => b.updatedAt - a.updatedAt));
      })
      .catch(() => {
        if (!cancelled) setPipelines([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  const choose = async (definitionId?: string) => {
    setProblem(null);
    let made: Step | null = null;
    try {
      made = await step();
    } catch {
      made = null;
    }
    if (!made) {
      setProblem(unavailable ?? `${what} can't be used as a pipeline step right now.`);
      return;
    }
    setOpen(false);
    requestAddStep({ ...made, suggestedName }, definitionId);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={`Add ${what} to a pipeline`}
          aria-label={`Add ${what} to a pipeline`}
          className={className ?? "inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"}
        >
          <Waypoints className="h-3.5 w-3.5" />
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1.5" data-testid="add-to-pipeline-menu">
        <p className="px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Add to pipeline</p>
        <button type="button" className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs font-medium text-primary hover:bg-muted" onClick={() => void choose()}>
          <Plus className="h-3.5 w-3.5" /> New pipeline
        </button>
        {pipelines === null && <p className="px-2 py-1.5 text-[11px] text-muted-foreground">Loading…</p>}
        {pipelines && pipelines.length > 0 && <div className="my-1 h-px bg-border" />}
        <div className="max-h-56 overflow-y-auto">
          {(pipelines ?? []).map((definition) => (
            <button key={definition.id} type="button" className="block w-full truncate rounded px-2 py-1.5 text-left text-xs hover:bg-muted" title={definition.name} onClick={() => void choose(definition.id)}>
              {definition.name}
            </button>
          ))}
        </div>
        {problem && <p className="px-2 pt-1 text-[11px] leading-snug text-hub-danger">{problem}</p>}
      </PopoverContent>
    </Popover>
  );
}
