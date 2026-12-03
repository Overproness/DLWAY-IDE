// dashboard/ArrangePanel.tsx
// The tools that lay visuals out: align and distribute a selection (shift-click picks several), spread them over the page as tiles, snap to a grid, stack above or below, group,
// put in a container that lays them out in a row or a column; how the page is sized (fixed, following the window, or between a smallest and a largest size) and the phone layout.
import { useState } from "react";
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceBetween, LayoutGrid, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import type { AlignHow } from "./layout";
import type { DashboardPage } from "./types";

interface ArrangePanelProps {
  page: Pick<DashboardPage, "pageSize" | "snapGrid">;
  /** How many visuals are picked, and whether the one picked belongs to a group / is in a container / is marked for the phone. */
  picked: number;
  grouped: boolean;
  onPhone: boolean;
  phoneView: boolean;
  onAlign: (how: AlignHow) => void;
  onDistribute: (axis: "horizontal" | "vertical") => void;
  onTile: () => void;
  onZOrder: (how: "front" | "back" | "forward" | "backward") => void;
  onGroup: () => void;
  onUngroup: () => void;
  onContainer: (direction: "horizontal" | "vertical") => void;
  onSnapGrid: (grid: number | undefined) => void;
  onPageSize: (size: NonNullable<DashboardPage["pageSize"]>) => void;
  onPhoneView: (on: boolean) => void;
  onTogglePhone: () => void;
}

const ALIGN: { how: AlignHow; label: string; icon: React.ReactNode }[] = [
  { how: "left", label: "Align left", icon: <AlignStartVertical className="h-3.5 w-3.5" /> },
  { how: "center", label: "Align centres", icon: <AlignCenterVertical className="h-3.5 w-3.5" /> },
  { how: "right", label: "Align right", icon: <AlignEndVertical className="h-3.5 w-3.5" /> },
  { how: "top", label: "Align top", icon: <AlignStartHorizontal className="h-3.5 w-3.5" /> },
  { how: "middle", label: "Align middles", icon: <AlignCenterHorizontal className="h-3.5 w-3.5" /> },
  { how: "bottom", label: "Align bottom", icon: <AlignEndHorizontal className="h-3.5 w-3.5" /> },
];

const select = "h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-1";

export function ArrangePanel(p: ArrangePanelProps) {
  const [open, setOpen] = useState(false);
  const mode = p.page.pageSize?.mode ?? "fixed";
  const need = (n: number) => p.picked < n;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ToolButton icon={LayoutGrid} label="Arrange" hint="Align, distribute, group, order, page size, phone layout" />
      </PopoverTrigger>
      <PopoverContent className="w-72 space-y-3 p-3" align="end">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Arrange · {p.picked} picked</div>
        <p className="text-[10px] text-muted-foreground/70">Shift-click visuals to pick several.</p>
        <div className="flex flex-wrap gap-1">
          {ALIGN.map((a) => (
            <Button key={a.how} size="icon" variant="outline" className="h-7 w-7" aria-label={a.label} title={a.label} disabled={need(1)} onClick={() => p.onAlign(a.how)}>
              {a.icon}
            </Button>
          ))}
          <Button size="icon" variant="outline" className="h-7 w-7" aria-label="Distribute horizontally" title="Equal gaps across (3 or more)" disabled={need(3)} onClick={() => p.onDistribute("horizontal")}>
            <AlignHorizontalSpaceBetween className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="outline" className="h-7 w-7" aria-label="Distribute vertically" title="Equal gaps down (3 or more)" disabled={need(3)} onClick={() => p.onDistribute("vertical")}>
            <AlignVerticalSpaceBetween className="h-3.5 w-3.5" />
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={p.onTile}>Tile all visuals</Button>
          <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
            Grid
            <select className={select} aria-label="Snap to grid" value={p.page.snapGrid ?? 0} onChange={(e) => p.onSnapGrid(Number(e.target.value) || undefined)}>
              <option value={0}>Off</option>
              {[8, 10, 20, 40].map((g) => (
                <option key={g} value={g}>{g}px</option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {(["front", "forward", "backward", "back"] as const).map((how) => (
            <Button key={how} size="sm" variant="outline" className="h-6 px-1 text-[10px]" disabled={need(1)} onClick={() => p.onZOrder(how)}>
              {{ front: "To front", forward: "Forward", backward: "Backward", back: "To back" }[how]}
            </Button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={p.grouped ? false : need(2)} onClick={p.grouped ? p.onUngroup : p.onGroup}>
            {p.grouped ? "Ungroup" : "Group"}
          </Button>
          <div className="flex gap-1">
            <Button size="sm" variant="outline" className="h-7 flex-1 px-1 text-[10px]" disabled={need(1)} title="Put the picked visuals in a row" onClick={() => p.onContainer("horizontal")}>In a row</Button>
            <Button size="sm" variant="outline" className="h-7 flex-1 px-1 text-[10px]" disabled={need(1)} title="Put the picked visuals in a column" onClick={() => p.onContainer("vertical")}>In a column</Button>
          </div>
        </div>
        <div className="space-y-1.5 border-t border-studio-border pt-2">
          <label className="block text-[11px] text-muted-foreground">
            The page is
            <select className={`${select} mt-0.5`} aria-label="Page size" value={mode} onChange={(e) => p.onPageSize({ ...p.page.pageSize, mode: e.target.value as "fixed" | "auto" | "range" })}>
              <option value="fixed">the size it was given</option>
              <option value="auto">the size of the window</option>
              <option value="range">the size of the window, between limits</option>
            </select>
          </label>
          {mode === "range" && (
            <div className="grid grid-cols-2 gap-1.5 text-[10px] text-muted-foreground">
              {(["min", "max"] as const).map((k) => (
                <label key={k}>
                  {k === "min" ? "Smallest width" : "Largest width"}
                  <input
                    type="number"
                    className="mt-0.5 h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs"
                    value={p.page.pageSize?.[k]?.width ?? (k === "min" ? 800 : 1600)}
                    onChange={(e) => {
                      const width = Math.max(320, Number(e.target.value) || 320);
                      const current = p.page.pageSize?.[k] ?? (k === "min" ? { width: 800, height: 600 } : { width: 1600, height: 1000 });
                      p.onPageSize({ mode: "range", ...p.page.pageSize, [k]: { ...current, width } });
                    }}
                  />
                </label>
              ))}
            </div>
          )}
        </div>
        <div className="space-y-1.5 border-t border-studio-border pt-2">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <input type="checkbox" checked={p.onPhone} disabled={need(1)} onChange={p.onTogglePhone} /> Show the picked visuals on a phone
            </label>
            <Button size="sm" variant={p.phoneView ? "default" : "outline"} className="h-7 gap-1 px-2 text-[11px]" aria-pressed={p.phoneView} onClick={() => p.onPhoneView(!p.phoneView)}>
              <Smartphone className="h-3.5 w-3.5" /> Phone view
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
