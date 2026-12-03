"use client";
import { askStudioAgent } from "@/components/studio/ai/events";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Archive, ArchiveRestore, Copy, Download, FileJson, MoreHorizontal, Package, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { deleteDefinition, duplicateDefinition, setArchived } from "@/lib/pipelines/definitions/revisionStore";
import { planRunPrune, type PrunePlan } from "@/lib/pipelines/runs/store";
import { usePipelineSettings } from "@/lib/pipelines/useSettings";
import type { PipelineDefinition } from "@/lib/pipelines/types";
import { DefinitionDialog, PackageDialog, exportPipeline } from "./PortabilityActions";

interface PipelineActionsProps {
  definition: PipelineDefinition;
  /** Called after a copy or a delete, so the library reloads its list. */
  onChanged: () => void;
}

/** The "⋯" menu on a pipeline in the library: make a copy, or delete it (after confirming). */
export function PipelineActions({ definition, onChanged }: PipelineActionsProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [packaging, setPackaging] = useState(false);

  const duplicate = async () => {
    const copy = await duplicateDefinition(definition.id, `${definition.name} (copy)`);
    if (!copy) return void toast.error("This pipeline has nothing saved to copy yet.");
    toast.success(`Created "${copy.name}" as an unpublished copy.`);
    onChanged();
  };

  const archive = async (archived: boolean) => {
    const result = await setArchived(definition.id, archived);
    if (!result) return void toast.error("This pipeline no longer exists.");
    toast.success(archived ? `Archived "${definition.name}". It won't run on a schedule; nothing was deleted.` : `Brought back "${definition.name}".`);
    onChanged();
  };

  const remove = async () => {
    const result = await deleteDefinition(definition.id);
    if (!result.ok) return void toast.error(result.reason);
    toast.success(`Deleted "${definition.name}".`);
    onChanged();
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`Actions for ${definition.name}`} className="rounded-md p-1 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground" onClick={(e) => e.stopPropagation()}>
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuItem onSelect={() => askStudioAgent({ prompt: `Help me with pipeline definition ${JSON.stringify(definition.id)}. Inspect its saved graph and existing runs before suggesting changes.` })}>Ask AI about this</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void duplicate()}>
            <Copy className="mr-2 h-3.5 w-3.5" /> Duplicate
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setViewing(true)}>
            <FileJson className="mr-2 h-3.5 w-3.5" /> View definition
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void exportPipeline(definition)}>
            <Download className="mr-2 h-3.5 w-3.5" /> Export…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setPackaging(true)}>
            <Package className="mr-2 h-3.5 w-3.5" /> Export package…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void archive(!definition.archived)}>
            {definition.archived ? <ArchiveRestore className="mr-2 h-3.5 w-3.5" /> : <Archive className="mr-2 h-3.5 w-3.5" />} {definition.archived ? "Unarchive" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setConfirmDelete(true)}>
            <Trash2 className="mr-2 h-3.5 w-3.5" /> Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DefinitionDialog definition={definition} open={viewing} onOpenChange={setViewing} />
      <PackageDialog definition={definition} open={packaging} onOpenChange={setPackaging} />

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{definition.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the pipeline, its published versions and its run history. Datasets, models and other results its runs produced stay in the project.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>Delete pipeline</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

interface CleanUpHistoryProps {
  projectId: string;
  onChanged: () => void;
}

/** "Clean up history": keeps each pipeline's newest runs (how many is a pipeline setting) and removes the rest, after showing what that would remove and confirming. */
export function CleanUpHistoryButton({ projectId, onChanged }: CleanUpHistoryProps) {
  const [open, setOpen] = useState(false);
  const keep = usePipelineSettings().cleanUpKeepsRuns;
  const [plan, setPlan] = useState<{ keep: number; plan: PrunePlan } | null>(null);

  // What cleaning up would remove, worked out when the dialog opens (and if the number kept changes meanwhile).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void planRunPrune(projectId, { keepPerPipeline: keep }).then((result) => {
      if (!cancelled) setPlan({ keep, plan: result });
    });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, keep]);
  const preview = plan && plan.keep === keep ? plan.plan : null;

  const cleanUp = async () => {
    const { pruneRunHistory } = await import("@/lib/pipelines/runs/store");
    const removed = await pruneRunHistory(projectId, { keepPerPipeline: keep });
    toast.success(removed === 0 ? `Nothing to remove, every pipeline has ${keep} runs or fewer.` : `Removed ${removed} old run${removed === 1 ? "" : "s"}.`);
    onChanged();
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground">
        Clean up history
      </button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clean up run history?</AlertDialogTitle>
            <AlertDialogDescription>
              Keeps the {keep} newest runs of every pipeline and removes older ones, including their step details. Runs in progress are never removed, and the datasets, models and
              other results the removed runs produced stay in the project. (How many are kept is in Settings.)
              <span className="mt-2 block font-medium text-foreground" data-testid="cleanup-preview">
                {preview === null ? "Counting…" : preview.runIds.length === 0 ? "There is nothing to remove." : `This removes ${preview.runIds.length} run${preview.runIds.length === 1 ? "" : "s"} from ${preview.pipelines} pipeline${preview.pipelines === 1 ? "" : "s"}.`}
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={preview !== null && preview.runIds.length === 0} onClick={() => void cleanUp()}>
              Clean up
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
