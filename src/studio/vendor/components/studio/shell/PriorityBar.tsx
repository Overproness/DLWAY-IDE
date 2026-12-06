"use client";

// A one-row bar for a module's header, a canvas toolbar or a panel's actions. It never wraps and nothing in it is
// pushed out of view: when the row is too narrow its items give way by priority (fit.ts), first to a compact form,
// then into a "More" menu. Widths are measured, not guessed from breakpoints, so the same bar works in a wide
// browser window and in a narrow editor area of the desktop app.

import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { fitItems, type FitMode } from "./fit";

export type BarMode = "full" | "compact";

export interface BarMenuEntry {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Said under the label, for a state the button showed (a count, a choice). */
  detail?: string;
}

export interface BarItem {
  id: string;
  /** Higher keeps its full form longer. Give the primary action and the object's name the highest. */
  priority: number;
  render: (mode: BarMode) => ReactNode;
  /** The item has a narrower form (usually its icon alone, with the label kept in aria-label and title). */
  compact?: boolean;
  /** Where the item goes when there is no room for it, in the "More" menu. */
  menu?: BarMenuEntry;
  /** May be left out when there is no room: a status that can also be read elsewhere. */
  drop?: boolean;
  /** Takes the leftover room (pushes what follows to the end). Has no width of its own. */
  spacer?: boolean;
  /** May shrink below its measured width (a name that truncates): give it `min-w-0` and truncation. */
  shrink?: boolean;
  /** Takes the leftover room, as a spacer does, but shows something (a status line that truncates). It counts as
   *  `basis` pixels when the bar works out what fits. */
  grow?: boolean;
  basis?: number;
}

/** The width of an element, kept current. */
export function useElementWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return; // a test without layout: the width stays as first read
    observer.current = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.current.observe(node);
  }, []);
  return [ref, width];
}

const MORE_WIDTH = 30;

export function PriorityBar({
  items,
  className,
  groupClassName,
  align = "start",
  gap = 8,
  moreLabel = "More actions",
  moreBefore,
  moreClassName,
  moreWidth = MORE_WIDTH,
  groupRole,
  groupLabel,
}: {
  items: BarItem[];
  /** The bar's own box: it fills its container, and its width is the room the items have. */
  className?: string;
  /** Classes for the group the items sit in (a floating toolbar's surface). Its padding and border are allowed for. */
  groupClassName?: string;
  /** Where the group sits in the bar when the items need less than the whole width. */
  align?: "start" | "end";
  /** Space between items, in pixels (the bar sets it itself, so the arithmetic matches). */
  gap?: number;
  moreLabel?: string;
  /** Id of the item the "More" button goes before; by default it is last. */
  moreBefore?: string;
  /** Classes for the "More" button, to match the bar's own buttons (a canvas toolbar's are smaller). */
  moreClassName?: string;
  /** Its width in pixels, to match `moreClassName`. */
  moreWidth?: number;
  /** ARIA role and label of the group (a dock's "tablist"). */
  groupRole?: string;
  groupLabel?: string;
}) {
  const bar = useRef<HTMLDivElement | null>(null);
  const group = useRef<HTMLDivElement | null>(null);
  const measurer = useRef<HTMLDivElement | null>(null);
  const [modes, setModes] = useState<Record<string, FitMode>>({});

  const measure = useCallback(() => {
    const row = bar.current;
    const box = measurer.current;
    if (!row || !box) return;
    let available = row.getBoundingClientRect().width;
    if (group.current) {
      const style = getComputedStyle(group.current);
      available -= ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((sum, key) => sum + (parseFloat(style[key as "paddingLeft"]) || 0), 0);
    }
    if (available <= 0) return;
    const widthOf = (id: string, mode: BarMode): number | undefined => {
      const node = box.querySelector<HTMLElement>(`[data-measure="${CSS.escape(`${id}:${mode}`)}"]`);
      return node ? node.getBoundingClientRect().width : undefined;
    };
    const inputs = items
      .filter((item) => !item.spacer)
      .map((item) => ({
        id: item.id,
        priority: item.priority,
        full: item.grow && item.basis !== undefined ? item.basis : (widthOf(item.id, "full") ?? 0),
        compact: item.compact ? widthOf(item.id, "compact") : undefined,
        menu: !!item.menu,
        drop: !!item.drop,
      }));
    const next = fitItems(inputs, available, gap, moreWidth);
    setModes((previous) => (sameModes(previous, next) ? previous : next));
  }, [items, gap, moreWidth]);

  // Before paint, so a crowded row is never shown; and again whenever the bar or any item changes size.
  useLayoutEffect(() => {
    measure();
  });
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => measure());
    if (bar.current) observer.observe(bar.current);
    if (measurer.current) for (const child of Array.from(measurer.current.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [measure]);

  const inMenu = items.filter((item) => modes[item.id] === "menu" && item.menu);
  const more =
    inMenu.length > 0 ? (
      <DropdownMenu key="__more">
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={moreLabel}
            title={moreLabel}
            style={{ width: moreWidth }}
            className={cn(
              "grid shrink-0 place-items-center transition-colors",
              moreClassName ?? "h-8 rounded-lg border border-border bg-foreground/[0.04] text-foreground hover:bg-foreground/[0.08] data-[state=open]:bg-foreground/[0.08]",
            )}
          >
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[220px]">
          <DropdownMenuLabel className="font-mono text-[10.5px] font-normal uppercase tracking-[0.12em] text-muted-foreground">{moreLabel}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {inMenu.map((item) => (
            <DropdownMenuItem key={item.id} disabled={item.menu!.disabled} onSelect={() => item.menu!.onSelect()} className="gap-2.5">
              <span aria-hidden className="grid h-4 w-4 shrink-0 place-items-center text-muted-foreground [&>svg]:h-3.5 [&>svg]:w-3.5">
                {item.menu!.icon}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-[12.5px]">{item.menu!.label}</span>
                {item.menu!.detail && <span className="truncate font-mono text-[10.5px] text-muted-foreground">{item.menu!.detail}</span>}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;

  const shown = useMemo(() => items.filter((item) => item.spacer || modes[item.id] === undefined || modes[item.id] === "full" || modes[item.id] === "compact"), [items, modes]);
  const moreIndex = moreBefore ? shown.findIndex((item) => item.id === moreBefore) : -1;
  const fills = items.some((item) => item.spacer || item.grow);

  return (
    <div ref={bar} className={cn("relative flex w-full min-w-0", align === "end" ? "justify-end" : "justify-start", className)}>
      <div ref={group} role={groupRole} aria-label={groupLabel} style={{ gap }} className={cn("flex min-w-0 max-w-full flex-nowrap items-center", fills && "flex-1", groupClassName)}>
        {shown.map((item, index) => (
          <Fragment key={item.id}>
            {index === moreIndex && more}
            {item.spacer ? (
              <span aria-hidden className="min-w-0 flex-1" />
            ) : (
              <div className={cn("flex items-center", item.grow ? "min-w-0 flex-1" : item.shrink ? "min-w-0 shrink" : "shrink-0")}>{item.render(modes[item.id] === "compact" ? "compact" : "full")}</div>
            )}
          </Fragment>
        ))}
        {moreIndex < 0 && more}
      </div>
      {/* Every item in each of its forms, out of sight, to know how wide it is. Not reachable by keyboard or screen readers. */}
      <div aria-hidden inert className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden">
       <div ref={measurer} className="flex w-max">
        {items
          .filter((item) => !item.spacer)
          .flatMap((item) => [
            <div key={`${item.id}:full`} data-measure={`${item.id}:full`} className="flex w-max shrink-0 items-center">
              {item.render("full")}
            </div>,
            ...(item.compact
              ? [
                  <div key={`${item.id}:compact`} data-measure={`${item.id}:compact`} className="flex w-max shrink-0 items-center">
                    {item.render("compact")}
                  </div>,
                ]
              : []),
          ])}
       </div>
      </div>
    </div>
  );
}

function sameModes(a: Record<string, FitMode>, b: Record<string, FitMode>): boolean {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((key) => a[key] === b[key]);
}
