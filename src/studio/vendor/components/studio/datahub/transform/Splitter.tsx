"use client";

// A bar between two panels that is dragged to resize one of them. It works in pixels: the panel it resizes says how big it is now (`getSize`) and takes the new size
// (`onSize`); the bar keeps it between `min` and `max`. The keyboard does the same (arrow keys, Shift for bigger steps, Home and End for the smallest and largest), and a
// double-click or Enter puts the panel back to its automatic size.

import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@/lib/utils";

const STEP = 16;
const BIG_STEP = 64;

export const clampSize = (size: number, min: number, max: number): number => Math.round(Math.max(min, Math.min(Math.max(min, max), size)));

export function Splitter({
  orientation,
  label,
  getSize,
  onSize,
  min,
  max,
  invert = false,
  onReset,
  className,
}: {
  /** "vertical" is an upright bar between panels side by side (it changes a width); "horizontal" lies between panels stacked (it changes a height). */
  orientation: "vertical" | "horizontal";
  label: string;
  /** The size of the panel now, in pixels. */
  getSize: () => number;
  onSize: (size: number) => void;
  min: number;
  /** The largest the panel may be, read when the drag starts and on every move (the window can change size meanwhile). */
  max: () => number;
  /** The panel is after the bar (the right one of two, the lower of two): dragging toward the start makes it larger. */
  invert?: boolean;
  /** Back to the automatic size. */
  onReset?: () => void;
  className?: string;
}) {
  const drag = useRef<{ from: number; size: number } | null>(null);
  const [active, setActive] = useState(false);
  const horizontal = orientation === "horizontal";

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    // So the drag keeps following the pointer when it leaves the bar (not every environment can capture).
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { from: horizontal ? event.clientY : event.clientX, size: getSize() };
    setActive(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    const delta = (horizontal ? event.clientY : event.clientX) - start.from;
    onSize(clampSize(start.size + (invert ? -delta : delta), min, max()));
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setActive(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? BIG_STEP : STEP;
    // The arrow that points along the bar's travel grows the panel on its far side: the arrow toward the start shrinks a panel before the bar and grows one after it.
    const toward = horizontal ? { less: "ArrowUp", more: "ArrowDown" } : { less: "ArrowLeft", more: "ArrowRight" };
    let next: number | null = null;
    if (event.key === toward.less) next = getSize() + (invert ? step : -step);
    else if (event.key === toward.more) next = getSize() + (invert ? -step : step);
    else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max();
    else if (event.key === "Enter" && onReset) {
      event.preventDefault();
      onReset();
      return;
    }
    if (next === null) return;
    event.preventDefault();
    onSize(clampSize(next, min, max()));
  };

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      title={`${label}. Drag, or use the arrow keys.${onReset ? " Double-click to reset." : ""}`}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
      onDoubleClick={onReset}
      className={cn(
        "group relative z-10 shrink-0 touch-none select-none outline-none",
        horizontal ? "-my-[2px] h-[5px] w-full cursor-row-resize" : "-mx-[2px] h-auto w-[5px] cursor-col-resize self-stretch",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute rounded-full bg-primary/0 transition-colors group-hover:bg-primary/40 group-focus-visible:bg-primary/60",
          active && "bg-primary/70 group-hover:bg-primary/70",
          horizontal ? "inset-x-0 top-[2px] h-px group-hover:top-[1px] group-hover:h-[3px]" : "inset-y-0 left-[2px] w-px group-hover:left-[1px] group-hover:w-[3px]",
        )}
      />
    </div>
  );
}
