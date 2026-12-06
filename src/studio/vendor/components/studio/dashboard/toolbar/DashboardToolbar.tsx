"use client";
// The strip of tools above the dashboard canvas: one row that never wraps and never runs off the screen. The tools are grouped by what they
// are for, with a thin rule between groups; Export sits at the right end. When the row is too narrow, whole groups give way by priority,
// lowest first, into one "More tools" tray, where each group is a labelled section and every tool shows its name. Widths are measured
// (shell/fit.ts), not guessed from breakpoints, so the strip works in a wide browser window and in a narrow editor area of the desktop app.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Download, FileText, Image as ImageIcon, MoreHorizontal, Presentation } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TooltipProvider } from "@/components/ui/tooltip";
import { fitItems } from "@/components/studio/shell/fit";
import { useElementWidth } from "@/components/studio/shell/PriorityBar";
import { cn } from "@/lib/utils";
import { ToolButton, ToolTrayContext } from "./ToolButton";

/** Width of the "More tools" button (a ToolButton with its icon alone). */
const TRAY_BUTTON_WIDTH = 32;
/** Space between the groups of the row (gap-x-0.5). */
const GROUP_GAP = 2;

interface GroupRecord {
  /** Width in the row, rule included, as last measured there. */
  width: number;
  priority: number;
  end: boolean;
  /** Place in the row, so the tray lists its groups in the row's order. */
  order: number;
}

interface Strip {
  folded: ReadonlySet<string>;
  firstInRow: string | null;
  report: (label: string, record: Omit<GroupRecord, "order">) => void;
  forget: (label: string) => void;
  /** The tray's section for a folded group, while the tray is open. */
  slot: (label: string) => HTMLElement | null;
}

const StripContext = createContext<Strip | null>(null);

/** A group of tools. `label` is read by a screen reader in the row and is the section's title in the tray. A group with a higher `priority`
 *  keeps its place in the row longer; an `end` group (Export) is pushed to the right end and never folds. */
export function ToolGroup({ label, children, end, priority = 50 }: { label: string; children?: ReactNode; /** Pushed to the right end of the strip. */ end?: boolean; priority?: number }) {
  const strip = useContext(StripContext);
  const node = useRef<HTMLDivElement | null>(null);
  const folded = !!strip && !end && strip.folded.has(label);

  useLayoutEffect(() => {
    const element = node.current;
    if (!strip || folded || !element) return;
    const measure = () => strip.report(label, { width: element.getBoundingClientRect().width, priority, end: !!end });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [strip, folded, label, priority, end]);
  const forget = strip?.forget;
  useEffect(() => () => forget?.(label), [forget, label]);

  if (folded) {
    const slot = strip.slot(label);
    return slot ? createPortal(<ToolTrayContext.Provider value>{children}</ToolTrayContext.Provider>, slot) : null;
  }
  const rule = !!strip && !end && strip.firstInRow !== null && strip.firstInRow !== label;
  return (
    <div
      ref={node}
      role="group"
      aria-label={label}
      className={cn(
        "flex shrink-0 items-center gap-0.5",
        // last whatever the order of the children, so the "More tools" button comes after the groups still in the row and before Export
        end && "order-last ml-auto pl-2",
        rule && "before:mx-1 before:h-5 before:w-px before:shrink-0 before:bg-studio-border before:content-['']",
      )}
    >
      {children}
    </div>
  );
}

/** Kept for callers that still put one between groups: the groups draw their own rule now, so that a group that folds into the tray
 *  takes its rule with it. */
export function ToolDivider() {
  return null;
}

export function DashboardToolbar({ children, notice, lead }: { children?: ReactNode; /** A line under the strip: an export that failed. */ notice?: ReactNode; /** Drawn first, before the groups: a button that opens a panel the window has no room to keep open. */ lead?: ReactNode }) {
  const [rowRef, rowWidth] = useElementWidth<HTMLDivElement>();
  const [leadRef, leadWidth] = useElementWidth<HTMLDivElement>();
  const [records, setRecords] = useState<Record<string, GroupRecord>>({});
  const [trayOpen, setTrayOpen] = useState(false);
  // The tray's body while it is open; each folded group finds its section in it by name.
  const [trayNode, setTrayNode] = useState<HTMLElement | null>(null);

  const report = useCallback((label: string, record: Omit<GroupRecord, "order">) => {
    setRecords((previous) => {
      const known = previous[label];
      if (known && Math.abs(known.width - record.width) < 1 && known.priority === record.priority && known.end === record.end) return previous;
      return { ...previous, [label]: { ...record, order: known?.order ?? Object.keys(previous).length } };
    });
  }, []);
  const forget = useCallback((label: string) => {
    setRecords((previous) => {
      if (!(label in previous)) return previous;
      const next = { ...previous };
      delete next[label];
      return next;
    });
  }, []);

  // Which groups fold: nothing until the row has been measured (the first paint, and tests without layout).
  const folded = useMemo(() => {
    // the lead's last width is kept after it goes, so it only counts while there is one
    const available = rowWidth - (lead && leadWidth > 0 ? leadWidth + GROUP_GAP : 0);
    if (rowWidth <= 0) return new Set<string>();
    const modes = fitItems(
      Object.entries(records).map(([id, record]) => ({ id, priority: record.end ? Number.MAX_SAFE_INTEGER : record.priority, full: record.width, menu: !record.end })),
      available,
      GROUP_GAP,
      TRAY_BUTTON_WIDTH,
    );
    return new Set(Object.keys(modes).filter((id) => modes[id] === "menu"));
  }, [records, rowWidth, leadWidth, lead]);

  const ordered = useMemo(() => Object.entries(records).sort((a, b) => a[1].order - b[1].order), [records]);
  const inTray = ordered.filter(([label]) => folded.has(label)).map(([label]) => label);
  const firstInRow = ordered.find(([label, record]) => !record.end && !folded.has(label))?.[0] ?? null;

  const strip = useMemo<Strip>(
    () => ({ folded, firstInRow, report, forget, slot: (label) => (trayOpen && trayNode ? (Array.from(trayNode.querySelectorAll<HTMLElement>("[data-tray-slot]")).find((node) => node.dataset.traySlot === label) ?? null) : null) }),
    [folded, firstInRow, report, forget, trayOpen, trayNode],
  );

  return (
    <TooltipProvider delayDuration={350}>
      <div role="toolbar" aria-label="Dashboard tools" className="shrink-0 border-b border-studio-border bg-studio-sidebar px-2 py-1">
        <div ref={rowRef} className="flex min-w-0 flex-nowrap items-center gap-x-0.5">
          {lead && (
            <div ref={leadRef} className="flex shrink-0 items-center">
              {lead}
            </div>
          )}
          <StripContext.Provider value={strip}>
            {children}
            {inTray.length > 0 && (
              <Popover open={trayOpen} onOpenChange={setTrayOpen}>
                <PopoverTrigger asChild>
                  <ToolButton icon={MoreHorizontal} label="More tools" hint={`${inTray.join(", ")}: there is no room for them in this row`} pressed={trayOpen} />
                </PopoverTrigger>
                <PopoverContent align="start" sideOffset={6} className="max-h-[min(70vh,560px)] w-60 overflow-y-auto p-1.5">
                  <div ref={setTrayNode}>
                    {inTray.map((label, index) => (
                      <section key={label} aria-label={label} className={cn(index > 0 && "mt-1.5 border-t border-studio-border pt-1.5")}>
                        <div className="px-2 pb-1 pt-0.5 font-mono text-[10.5px] uppercase tracking-[0.12em] text-muted-foreground">{label}</div>
                        <div data-tray-slot={label} className="flex flex-col gap-0.5" />
                      </section>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </StripContext.Provider>
        </div>
        {notice}
      </div>
    </TooltipProvider>
  );
}

export interface ExportMenuProps {
  disabled: boolean;
  busy: boolean;
  pageCount: number;
  onPng: () => void;
  onPdf: (scope: "current" | "all") => void;
  onPptx: () => void;
}

/** PNG, PDF and PowerPoint in one menu rather than four buttons. */
export function ExportMenu({ disabled, busy, pageCount, onPng, onPdf, onPptx }: ExportMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ToolButton icon={Download} label={busy ? "Exporting…" : "Export"} hint="Save this dashboard as a picture, a PDF or slides" showLabel primary disabled={disabled || busy} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">This page</DropdownMenuLabel>
        <DropdownMenuItem onSelect={onPng}><ImageIcon className="mr-2 h-4 w-4" /> Picture (PNG)</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onPdf("current")}><FileText className="mr-2 h-4 w-4" /> PDF</DropdownMenuItem>
        {pageCount > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">Every page that is not hidden</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => onPdf("all")}><FileText className="mr-2 h-4 w-4" /> One PDF</DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem onSelect={onPptx}><Presentation className="mr-2 h-4 w-4" /> {pageCount > 1 ? "Slides (PowerPoint)" : "Slide (PowerPoint)"}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
