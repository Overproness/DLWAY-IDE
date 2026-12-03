// dashboard/SelectionPane.tsx
// The list of everything on the page, the one painted on top first: pick a visual (even one hidden or buried under another), show or hide it, and bring it forward or send it back.
// Grouped visuals are marked, and a visual inside a container is indented under it.
import { ArrowDown, ArrowUp, Eye, EyeOff, Layers } from "lucide-react";
import type { DashboardWidget } from "./types";

interface SelectionPaneProps {
  widgets: DashboardWidget[];
  selectedId: string | null;
  onSelect: (id: string, additive: boolean) => void;
  onToggleHidden: (id: string) => void;
  onReorder: (id: string, how: "forward" | "backward") => void;
}

/** What the pane calls a visual: its title, else its kind and its fields. */
export function widgetLabel(w: DashboardWidget): string {
  const fields = [...w.shelves.columns, ...w.shelves.rows].map((f) => f.name).slice(0, 2).join(", ");
  return w.marks.title?.trim() || `${w.chartType}${fields ? ` · ${fields}` : ""}`;
}

export function SelectionPane({ widgets, selectedId, onSelect, onToggleHidden, onReorder }: SelectionPaneProps) {
  const top = [...widgets].reverse();
  return (
    <div className="w-60 space-y-1" role="list" aria-label="Visuals on the page">
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <Layers className="h-3.5 w-3.5" /> Selection pane
      </div>
      {top.map((w, i) => (
        <div
          key={w.id}
          role="listitem"
          data-layer={w.id}
          data-hidden={w.hidden ? "true" : "false"}
          className={`flex items-center gap-1 rounded border px-1.5 py-1 text-[11px] ${w.id === selectedId ? "border-primary/50 bg-primary/10" : "border-studio-border"} ${w.hidden ? "opacity-50" : ""}`}
          style={{ marginLeft: w.containerId ? 12 : 0 }}
        >
          <button className="min-w-0 flex-1 truncate text-left" title={widgetLabel(w)} onClick={(e) => onSelect(w.id, e.shiftKey)}>
            {w.groupId && <span className="mr-1 rounded bg-muted px-1 text-[9px]" title="Grouped">▣</span>}
            {widgetLabel(w)}
          </button>
          <button aria-label={w.hidden ? `Show ${widgetLabel(w)}` : `Hide ${widgetLabel(w)}`} className="shrink-0 text-muted-foreground hover:text-foreground" onClick={() => onToggleHidden(w.id)}>
            {w.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
          </button>
          <button aria-label={`Bring ${widgetLabel(w)} forward`} disabled={i === 0} className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-30" onClick={() => onReorder(w.id, "forward")}>
            <ArrowUp className="h-3 w-3" />
          </button>
          <button aria-label={`Send ${widgetLabel(w)} back`} disabled={i === top.length - 1} className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-30" onClick={() => onReorder(w.id, "backward")}>
            <ArrowDown className="h-3 w-3" />
          </button>
        </div>
      ))}
      {widgets.length === 0 && <div className="text-[10px] text-muted-foreground/60">Nothing on the page yet.</div>}
    </div>
  );
}
