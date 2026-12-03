// dashboard/InteractionsPanel.tsx
// What a picked mark does on this page: filter the other visuals (the default), highlight the marks that match in them, or nothing — for the page as a whole and, for the visual selected, for
// each other visual that picks. Also what triggers a pick (a click, pointing at a mark, a command in its menu), what clearing the selection does, and whether a drill-through keeps the filters.
import { useState } from "react";
import { MousePointerClick } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import type { ActionTrigger, ClearBehavior, DashboardPage, DashboardWidget, InteractionMode } from "./types";

interface InteractionsPanelProps {
  page: Pick<DashboardPage, "interactionMode" | "actionTrigger" | "clearBehavior" | "drillthroughKeepFilters" | "applyMode">;
  /** The visual selected: its setting for each other visual that picks. */
  selected: DashboardWidget | null;
  /** The other visuals of the page, which can pick. */
  others: { id: string; label: string }[];
  onPageChange: (patch: Partial<Pick<DashboardPage, "interactionMode" | "actionTrigger" | "clearBehavior" | "drillthroughKeepFilters" | "applyMode">>) => void;
  onInteractionsChange: (widgetId: string, interactions: Record<string, InteractionMode>) => void;
}

const MODES: { id: InteractionMode; label: string }[] = [
  { id: "filter", label: "Filter" },
  { id: "highlight", label: "Highlight" },
  { id: "none", label: "None" },
];
const select = "h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-1";

export function InteractionsPanel({ page, selected, others, onPageChange, onInteractionsChange }: InteractionsPanelProps) {
  const [open, setOpen] = useState(false);
  const pageMode = page.interactionMode ?? "filter";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ToolButton icon={MousePointerClick} label="Interactions" hint="What a click or a pick does to the other visuals" />
      </PopoverTrigger>
      <PopoverContent className="w-72 space-y-3 p-3" align="end">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Interactions on this page</div>
        <label className="block text-[11px] text-muted-foreground">
          A picked mark, by default,
          <select className={`${select} mt-0.5`} aria-label="Default interaction" value={pageMode} onChange={(e) => onPageChange({ interactionMode: e.target.value as InteractionMode })}>
            <option value="filter">filters the other visuals</option>
            <option value="highlight">highlights the same marks in the other visuals</option>
            <option value="none">does nothing to them</option>
          </select>
        </label>
        <label className="block text-[11px] text-muted-foreground">
          A mark is picked by
          <select className={`${select} mt-0.5`} aria-label="Trigger" value={page.actionTrigger ?? "click"} onChange={(e) => onPageChange({ actionTrigger: e.target.value as ActionTrigger })}>
            <option value="click">clicking it</option>
            <option value="hover">pointing at it</option>
            <option value="menu">“Use as filter” in its menu (right-click)</option>
          </select>
        </label>
        <label className="block text-[11px] text-muted-foreground">
          Clearing the selection
          <select className={`${select} mt-0.5`} aria-label="Clearing" value={page.clearBehavior ?? "show-all"} onChange={(e) => onPageChange({ clearBehavior: e.target.value as ClearBehavior })}>
            <option value="show-all">shows all values</option>
            <option value="keep">leaves the filter as it was</option>
            <option value="exclude">shows nothing</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <input type="checkbox" checked={!!page.drillthroughKeepFilters} onChange={(e) => onPageChange({ drillthroughKeepFilters: e.target.checked || undefined })} />
          A drill-through to this page keeps the filters of the page it came from
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground" title="Fewer questions to the data: the visuals change when you press Apply, not with every pick">
          <input type="checkbox" aria-label="Hold changes until Apply" checked={page.applyMode === "manual"} onChange={(e) => onPageChange({ applyMode: e.target.checked ? "manual" : undefined })} />
          Hold filter, slicer and parameter changes until I press Apply
        </label>

        {selected && others.length > 0 && (
          <div className="space-y-1.5 border-t border-studio-border pt-2">
            <div className="text-[11px] font-semibold">For the selected visual</div>
            {others.filter((o) => o.id !== selected.id).map((o) => (
              <label key={o.id} className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span className="min-w-0 flex-1 truncate" title={o.label}>A pick in {o.label}</span>
                <select
                  className="h-6 rounded border border-studio-border bg-studio-bg px-1 text-[11px]"
                  aria-label={`A pick in ${o.label}`}
                  value={selected.interactions?.[o.id] ?? "default"}
                  onChange={(e) => {
                    const next = { ...(selected.interactions ?? {}) };
                    if (e.target.value === "default") delete next[o.id];
                    else next[o.id] = e.target.value as InteractionMode;
                    onInteractionsChange(selected.id, next);
                  }}
                >
                  <option value="default">uses the page&apos;s ({MODES.find((m) => m.id === pageMode)?.label.toLowerCase()})</option>
                  {MODES.map((m) => (
                    <option key={m.id} value={m.id}>{m.label.toLowerCase()}s it</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
