"use client";

// Which model the Builder has open, and the project's other models: open one, start a new one, copy
// one, delete one. A project keeps as many designs as it likes; the Builder shows one at a time and
// saves whatever is on the canvas to it as the person works (useBuilderGraph.ts), so switching never
// loses an edit.

import { useMemo, useState } from "react";
import { Check, ChevronDown, Copy, Lock, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { createModelDesign, deleteModelDesign, duplicateModelDesign, listModelDesigns, openModelDesignById } from "@/lib/ml/modelDesigns";
import { cn } from "@/lib/utils";
import { plural } from "../datahub/ui/format";
import { Tag } from "../datahub/ui/hub";
import { useActiveDesign } from "./useActiveDesign";

const PILL = "flex h-8 min-w-0 shrink items-center gap-2 rounded-[9px] border border-border bg-foreground/[0.03] px-2.5 text-left transition-colors hover:bg-foreground/[0.07]";

interface DesignMenuProps {
  /** The canvas is locked (a run is going from it): the open model can't be swapped under the run. */
  locked: boolean;
  /** "pill" shows the open model's name; "chevron" is a small button beside a name shown elsewhere (the header's). */
  trigger?: "pill" | "chevron";
}

export function DesignMenu({ locked, trigger = "pill" }: DesignMenuProps) {
  const { projectId, graphId, stamp } = useActiveDesign();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  // Read again whenever the project changes (a save, a run keeping a model), not on every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const designs = useMemo(() => (projectId ? listModelDesigns(projectId) : []), [projectId, stamp]);
  const active = designs.find((design) => design.id === graphId) ?? null;

  const close = () => {
    setOpen(false);
    setConfirming(null);
  };

  const openDesign = (id: string) => {
    if (!projectId || locked) return;
    if (id !== graphId) openModelDesignById(projectId, id);
    close();
  };
  const addDesign = () => {
    if (!projectId || locked) return;
    const created = createModelDesign(projectId);
    if (created) toast.success(`Started “${created.name}”. The other model is saved as it was.`);
    close();
  };
  const copyDesign = (id: string) => {
    if (!projectId || locked) return;
    const copy = duplicateModelDesign(projectId, id);
    if (copy) toast.success(`Copied to “${copy.name}”.`);
    else toast.error("That model has nothing saved yet to copy.");
    close();
  };
  const removeDesign = (id: string) => {
    if (!projectId || locked) return;
    deleteModelDesign(projectId, id);
    close();
  };

  return (
    <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <PopoverTrigger asChild>
        {trigger === "chevron" ? (
          <button
            type="button"
            aria-label={designs.length > 1 ? `This project's models (${designs.length})` : "This project's models"}
            title={designs.length > 1 ? `This project's ${designs.length} models: open, copy or start another` : "Open, copy or start another model"}
            disabled={!projectId}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-40 data-[state=open]:bg-foreground/[0.08] data-[state=open]:text-foreground"
          >
            <ChevronDown aria-hidden className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button type="button" aria-label={active ? `Model: ${active.name}` : "Model: none yet"} title="This project's models" disabled={!projectId} className={cn(PILL, "max-w-[260px] disabled:opacity-50")}>
            <span className="truncate text-[12.5px] font-semibold text-foreground">{active?.name ?? "No model yet"}</span>
            {designs.length > 1 && <span className="hidden shrink-0 font-mono text-[10.5px] text-muted-foreground @5xl:inline">{designs.length} models</span>}
            <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[340px] p-0">
        <div className="px-3.5 pb-2 pt-3">
          <span className="font-display text-[14px] font-semibold tracking-tight text-foreground">Models in this project</span>
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">Each model keeps its own layers and settings. Switching saves the one you leave.</p>
        </div>
        {locked && (
          <p className="mx-3 mb-2 flex items-center gap-1.5 rounded-md bg-foreground/[0.05] px-2 py-1.5 text-[11.5px] text-muted-foreground">
            <Lock aria-hidden className="h-3 w-3 shrink-0" /> Models cannot be switched while this one trains.
          </p>
        )}
        <ul className="max-h-[300px] overflow-y-auto px-1.5 pb-1.5">
          {designs.map((design) => (
            <li key={design.id}>
              {confirming === design.id ? (
                <div className="rounded-lg bg-hub-danger/[0.07] px-2.5 py-2">
                  <p className="text-[12px] text-foreground">Delete “{design.name}”? Models and runs already made from it stay.</p>
                  <div className="mt-1.5 flex justify-end gap-1.5">
                    <button type="button" onClick={() => setConfirming(null)} className="rounded-md px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-foreground/[0.06]">
                      Keep it
                    </button>
                    <button type="button" onClick={() => removeDesign(design.id)} className="rounded-md bg-hub-danger px-2 py-1 text-[11.5px] font-semibold text-white">
                      Delete
                    </button>
                  </div>
                </div>
              ) : (
                <div className={cn("group flex items-center gap-1 rounded-lg transition-colors hover:bg-foreground/[0.05]", design.active && "bg-primary/[0.09]")}>
                  <button type="button" aria-current={design.active} disabled={locked} onClick={() => openDesign(design.id)} className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-2 text-left disabled:cursor-not-allowed">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium text-foreground">{design.name}</span>
                      <span className="mt-0.5 block font-mono text-[10.5px] text-muted-foreground">
                        {plural(design.layers, "layer")} · {plural(design.runs, "run")}
                      </span>
                    </span>
                    {design.pinned && <Tag tone="neutral" title="A Research architecture: opened here, edited in Research">pinned</Tag>}
                    {design.active && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-primary" />}
                  </button>
                  {!design.pinned && (
                    <span className="flex shrink-0 items-center pr-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                      <button type="button" aria-label={`Copy ${design.name}`} title="Make a copy" disabled={locked} onClick={() => copyDesign(design.id)} className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-40">
                        <Copy aria-hidden className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" aria-label={`Delete ${design.name}`} title="Delete this model" disabled={locked} onClick={() => setConfirming(design.id)} className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-hub-danger/[0.12] hover:text-hub-danger disabled:opacity-40">
                        <Trash2 aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  )}
                </div>
              )}
            </li>
          ))}
          {designs.length === 0 && <li className="px-2 py-5 text-center text-[12px] text-muted-foreground">Nothing drawn in this project yet. Start a model and it is kept here.</li>}
        </ul>
        <div className="border-t border-border px-2 py-1.5">
          <button type="button" disabled={locked || !projectId} onClick={addDesign} className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] font-medium text-primary hover:bg-primary/[0.08] disabled:cursor-not-allowed disabled:opacity-40">
            <Plus aria-hidden className="h-3.5 w-3.5" /> New model
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
