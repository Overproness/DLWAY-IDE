"use client";

import { Fragment, useState } from "react";
import { MoreHorizontal, Settings2, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getTransform } from "@/lib/ml/preprocessing/registry";
import { stepTitle } from "@/lib/dataHub/transform/stepNames";
import type { PipelineStep } from "@/lib/ml/preprocessing/types";
import type { StepNote } from "@/lib/ml/preprocessing/pipeline";
import type { CompileStepsResult } from "@/lib/dataHub/transform/compileSql";
import { cn } from "@/lib/utils";
import { SectionLabel } from "../ui/hub";

// Right rail of artboard 11a: "⠿ drag to reorder · click to time-travel the preview" and
// "⚡ folds down to the source database · later steps run locally". No "fit:train" badge — that
// only applies to fitted ML transforms, which aren't on the DataHub ribbon.

export function AppliedStepsList({
  steps,
  previewAtStep,
  folding,
  onSelectStep,
  onToggleStep,
  onRemoveStep,
  onReorder,
  onRenameStep,
  onInsertAfter,
  onRemoveFrom,
  insertingAfter,
  selectedStepId,
  failedStepId,
  failedError,
  notes,
}: {
  steps: PipelineStep[];
  previewAtStep: number | null;
  folding: CompileStepsResult;
  onSelectStep: (stepId: string, index: number) => void;
  onToggleStep: (stepId: string) => void;
  onRemoveStep: (stepId: string) => void;
  onReorder: (stepId: string, toIndex: number) => void;
  /** A step was given a name of its own (an empty name takes it back to the automatic one). */
  onRenameStep?: (stepId: string, label: string) => void;
  /** "Insert a step after this one": the next tool picked goes there. */
  onInsertAfter?: (index: number) => void;
  /** "Delete this step and all after it". */
  onRemoveFrom?: (index: number) => void;
  /** The position the next step will be inserted after, to show where. */
  insertingAfter?: number | null;
  selectedStepId: string | null;
  /** The step the strict-mode preview fit failed on — shown red instead of silently passing through. */
  failedStepId?: string | null;
  failedError?: string | null;
  /** What each step said about its run: a step whose assertion failed is marked, with what it found when hovered. */
  notes?: Record<string, StepNote>;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const lastEnabledIndex = steps.reduce((last, step, i) => (step.enabled ? i : last), -1);

  return (
    <div className="flex min-h-0 flex-col gap-[7px]">
      <SectionLabel right={steps.length > 0 ? `${steps.length}` : undefined}>Applied steps</SectionLabel>
      {steps.length === 0 && <p className="text-xs leading-relaxed text-muted-foreground">No steps yet, pick a transform from the ribbon, or Suggest cleanup.</p>}
      {steps.map((step, index) => {
        const transform = getTransform(step.transformId);
        const folded = index < folding.foldedCount;
        const cursor = (previewAtStep ?? lastEnabledIndex) === index;
        const selected = selectedStepId === step.id;
        const failed = failedStepId === step.id;
        const note = notes?.[step.id];
        const check = note?.assertionPassed === false && !failed ? note : null;
        return (
          <Fragment key={step.id}>
          <div
            draggable
            onDragStart={() => setDragId(step.id)}
            onDragEnd={() => {
              setDragId(null);
              setDropIndex(null);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDropIndex(index);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragId && dragId !== step.id) onReorder(dragId, index);
              setDragId(null);
              setDropIndex(null);
            }}
            onClick={() => onSelectStep(step.id, index)}
            title={failed ? (failedError ?? undefined) : check ? check.messages.join("\n") : undefined}
            className={cn(
              "group flex cursor-pointer items-center gap-2 rounded-lg border px-[11px] py-1.5 transition-colors",
              failed ? "border-hub-danger/60 bg-hub-danger/[0.08]" : selected ? "border-primary/50 bg-primary/[0.08]" : "border-border/55 hover:bg-foreground/[0.03]",
              !step.enabled && "opacity-50",
              dropIndex === index && dragId && dragId !== step.id && "ring-1 ring-primary/50",
            )}
          >
            <span className="cursor-grab text-[11px] text-muted-foreground/50">⠿</span>
            {renaming === step.id && onRenameStep ? (
              <input
                autoFocus
                defaultValue={stepTitle(step, transform?.name)}
                aria-label="Name of the step"
                onClick={(e) => e.stopPropagation()}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    onRenameStep(step.id, e.currentTarget.value.trim());
                    setRenaming(null);
                  } else if (e.key === "Escape") setRenaming(null);
                  e.stopPropagation();
                }}
                onBlur={() => setRenaming(null)}
                className="h-5 min-w-0 flex-1 rounded border border-primary/60 bg-background px-1 text-xs outline-none"
              />
            ) : (
              <span
                title={onRenameStep ? `${stepTitle(step, transform?.name)} · double-click to rename` : stepTitle(step, transform?.name)}
                onDoubleClick={onRenameStep ? (e) => (e.stopPropagation(), setRenaming(step.id)) : undefined}
                className={cn("min-w-0 truncate text-xs", failed ? "font-semibold text-hub-danger" : selected ? "font-semibold text-primary" : "text-foreground/75")}
              >
                {stepTitle(step, transform?.name)}
              </span>
            )}
            <span className="flex-1" />
            {cursor && steps.length > 1 && <span className="shrink-0 font-mono text-[9.5px] text-primary/80" title="The preview shows the data as of this step">◉</span>}
            {failed ? (
              <span className="shrink-0 text-[11px] font-semibold text-hub-danger">!</span>
            ) : check ? (
              <span className="shrink-0 text-[11px] font-semibold text-hub-warn" role="img" aria-label="This step's check did not hold">
                !
              </span>
            ) : (
              folded && (
                <span className="shrink-0 font-mono text-[9.5px] text-hub-warn" title="Runs as SQL in the engine">
                  SQL
                </span>
              )
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSelectStep(step.id, index);
              }}
              title="Open this step's settings"
              aria-label={`Open the settings of ${stepTitle(step, transform?.name)}`}
              className="hidden shrink-0 text-muted-foreground hover:text-foreground group-hover:block"
            >
              <Settings2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleStep(step.id);
              }}
              title={step.enabled ? "Disable step" : "Enable step"}
              className="hidden shrink-0 font-mono text-[9.5px] text-muted-foreground hover:text-foreground group-hover:block"
            >
              {step.enabled ? "on" : "off"}
            </button>
            {(onRenameStep || onInsertAfter || onRemoveFrom) && (
              <Popover open={menuFor === step.id} onOpenChange={(open) => setMenuFor(open ? step.id : null)}>
                <PopoverTrigger asChild>
                  <button type="button" onClick={(e) => e.stopPropagation()} title="More for this step" aria-label={`More for ${stepTitle(step, transform?.name)}`} className="hidden shrink-0 text-muted-foreground hover:text-foreground group-hover:block data-[state=open]:block">
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" className="flex w-52 flex-col gap-0.5 p-1.5 text-xs" onClick={(e) => e.stopPropagation()}>
                  {onRenameStep && (
                    <button type="button" className="rounded px-2 py-1.5 text-left hover:bg-primary/10" onClick={() => (setMenuFor(null), setRenaming(step.id))}>
                      Rename step
                    </button>
                  )}
                  {onInsertAfter && (
                    <button type="button" className="rounded px-2 py-1.5 text-left hover:bg-primary/10" onClick={() => (setMenuFor(null), onInsertAfter(index))}>
                      Insert a step after this one
                    </button>
                  )}
                  <button type="button" className="rounded px-2 py-1.5 text-left hover:bg-primary/10" onClick={() => (setMenuFor(null), onRemoveStep(step.id))}>
                    Delete this step
                  </button>
                  {onRemoveFrom && index < steps.length - 1 && (
                    <button type="button" className="rounded px-2 py-1.5 text-left text-hub-danger hover:bg-hub-danger/10" onClick={() => (setMenuFor(null), onRemoveFrom(index))}>
                      Delete this step and all after it ({steps.length - index})
                    </button>
                  )}
                </PopoverContent>
              </Popover>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemoveStep(step.id);
              }}
              title="Remove step"
              className="hidden shrink-0 text-muted-foreground hover:text-hub-danger group-hover:block"
            >
              <X className="h-3 w-3" />
            </button>
            <span className={cn("shrink-0 text-[11px] group-hover:hidden", selected ? "text-primary" : "text-muted-foreground/60")}>•</span>
          </div>
          {insertingAfter === index && <div className="-mt-1 flex items-center gap-1.5 px-1 text-[10.5px] font-medium text-primary"><span className="h-px flex-1 bg-primary/50" />the next step goes here<span className="h-px flex-1 bg-primary/50" /></div>}
          </Fragment>
        );
      })}
      {steps.length > 0 && (
        <span className="text-[10.5px] leading-normal text-muted-foreground/80">
          SQL steps fold down to the engine · later steps run locally
          <br />
          ⠿ drag to reorder · click to time-travel the preview
        </span>
      )}
    </div>
  );
}
