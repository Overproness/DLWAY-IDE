"use client";
import { useMemo, useState } from "react";
import { Search, X, Plus, ArrowRight, Code2, ChevronRight } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { getTransformsForSurface } from "@/lib/ml/preprocessing/surfaces";
import {
  presentationFor,
  TASK_GROUPS,
} from "@/lib/ml/preprocessing/nodePresentation";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { useCustomSteps } from "@/lib/ml/preprocessing/customSteps/store";
import { CustomStepsDialog } from "../custom/CustomStepsDialog";
export const PALETTE_DRAG_MIME = "application/prepflow-node-template";
export function NodePalette({
  onConfigure,
}: {
  onConfigure?: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [manageSteps, setManageSteps] = useState(false);
  // The steps people wrote come and go while the palette is open: it is drawn again when they do.
  const customRevision = useCustomSteps((s) => s.revision);
  const customCount = useCustomSteps((s) => s.steps.length);
  const insertStep = usePrepFlowStore((s) => s.insertStep);
  const afterId = usePrepFlowStore((s) => s.addingAfterId);
  const setAddingAfter = usePrepFlowStore((s) => s.setAddingAfter);
  const transforms = useMemo(
    () =>
      getTransformsForSurface("prepflow").map((transform) => ({
        transform,
        ui: presentationFor(transform),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the list is read from the registry, which changes when the revision does
    [customRevision],
  );
  const items = transforms.filter(
    ({ transform, ui }) =>
      (!group || ui.group === group) &&
      `${ui.name} ${ui.plain} ${ui.purpose} ${ui.group} ${transform.name} ${transform.id} ${transform.description}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const add = (id: string) => {
    const created = insertStep(id, afterId ?? undefined);
    if (created) {
      setAddingAfter(null);
      onConfigure?.(created);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-3 border-b border-studio-border p-3">
        <div>
          <h2 className="text-sm font-semibold">Choose a step</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            Prepare model inputs, images, and audio. Click to add, or drag onto the flow.
          </p>
        </div>
        {afterId && (
          <div className="flex items-center gap-2 rounded-md bg-primary/10 p-2 text-[13px]">
            <ArrowRight className="h-4 w-4 shrink-0" />
            <span className="flex-1">
              The next step will connect after your chosen node.
            </span>
            <button
              type="button"
              onClick={() => setAddingAfter(null)}
              aria-label="Cancel adding a connected step"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search nodes…"
            aria-label="Search preprocessing steps"
            className="h-10 w-full rounded-md border bg-studio-bg pl-9 pr-8 text-sm"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-2 top-3"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setManageSteps(true)}
          aria-label="Your steps: write your own, or manage them"
          className="group flex w-full min-w-0 items-center gap-2.5 rounded-lg border bg-gradient-to-r from-primary/[0.07] to-transparent px-2.5 py-2 text-left transition-colors hover:border-primary/50 hover:from-primary/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary/15 text-primary">
            <Code2 className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-[13px] font-medium leading-tight text-foreground">
              Your steps
              {customCount > 0 && (
                <span className="rounded-full bg-primary/15 px-1.5 font-mono text-[10px] font-normal text-primary">{customCount}</span>
              )}
            </span>
            <span className="line-clamp-2 block text-[11.5px] leading-snug text-muted-foreground">
              {customCount > 0 ? "Write or manage yours" : "Write your own in Python or JS"}
            </span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
        </button>
        <select
          aria-label="Filter steps by task"
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          className="h-9 w-full rounded-md border bg-studio-bg px-2 text-[13px]"
        >
          <option value="">All tasks · {transforms.length} steps</option>
          {TASK_GROUPS.filter(g => transforms.some(item => item.ui.group === g)).map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
      </div>
      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div className="space-y-5 p-3">
          {!items.length && (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No steps match “{query}”. Try missing values, encoding, images,
              audio, or scaling. Table editing is in Data Hub’s Transform.
            </p>
          )}
          {TASK_GROUPS.map((g) => {
            const entries = items.filter((item) => item.ui.group === g);
            return entries.length ? (
              <section key={g}>
                <h3 className="mb-2 text-[13px] font-semibold text-muted-foreground">
                  {g} <span className="font-normal">· {entries.length}</span>
                </h3>
                <div className="space-y-1">
                  {entries.map(({ transform, ui }) => (
                    <button
                      type="button"
                      key={transform.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(PALETTE_DRAG_MIME, transform.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onClick={() => add(transform.id)}
                      title={`${ui.name}\n${ui.purpose}`}
                      className="group flex w-full items-start gap-2 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-primary/[0.06] focus-visible:outline focus-visible:outline-primary"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="block text-[13px] font-medium leading-snug">
                          {ui.name}
                        </span>
                        <span className="mt-1 line-clamp-2 block text-xs leading-relaxed text-muted-foreground">
                          {ui.plain.toLowerCase() === ui.name.toLowerCase() ? ui.purpose : ui.plain}
                        </span>
                      </div>
                      <Plus className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                    </button>
                  ))}
                </div>
              </section>
            ) : null;
          })}
        </div>
      </ScrollArea>
      <CustomStepsDialog open={manageSteps} onOpenChange={setManageSteps} />
    </div>
  );
}
