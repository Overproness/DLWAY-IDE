"use client";

// Small building blocks shared by the Model Builder's panels. They sit on the Studio's shared kit
// (../datahub/ui/hub.tsx) and add what a graph editor needs on top: the layer badge that identifies
// a layer type everywhere it appears, and the buttons of the floating canvas toolbar.

import { forwardRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { getLayerDef } from "./layerRegistry";
import { categoryHue, layerCode } from "./nodeMeta";

/** The square mono code a layer type goes by — "C2", "BN", "OUT" — tinted by its category. The same
 *  badge marks the layer in the rail, in quick add, on its card and in the inspector. */
export function LayerBadge({ type, size = 28, className }: { type: string; size?: number; className?: string }) {
  const code = layerCode(type);
  const hue = categoryHue(getLayerDef(type)?.category);
  const style = {
    width: size,
    height: size,
    borderRadius: Math.round(size * 0.26),
    fontSize: Math.max(8, Math.round(size * (code.length > 2 ? 0.3 : 0.36))),
    ...(hue === null ? null : { "--mb-hue": hue }),
  } as CSSProperties;
  return (
    <span aria-hidden style={style} className={cn("grid shrink-0 place-items-center font-mono font-semibold leading-none", hue === null ? "bg-foreground/[0.07] text-muted-foreground" : "mb-badge", className)}>
      {code}
    </span>
  );
}

/** A model at a glance: one block per layer, in order, in its category's colour. */
export function LayerStrip({ types, max = 12, className }: { types: string[]; max?: number; className?: string }) {
  const shown = types.slice(0, max);
  return (
    <span aria-hidden className={cn("flex items-center gap-[3px]", className)}>
      {shown.map((type, index) => {
        const hue = categoryHue(getLayerDef(type)?.category);
        return (
          <span
            key={index}
            style={hue === null ? undefined : ({ "--mb-hue": hue } as CSSProperties)}
            className={cn("h-[9px] min-w-[9px] flex-1 rounded-[3px]", hue === null ? "bg-foreground/15" : "mb-block")}
          />
        );
      })}
      {types.length > shown.length && <span className="font-mono text-[9px] text-muted-foreground">+{types.length - shown.length}</span>}
    </span>
  );
}

/** The platform's command key, as shortcuts are written: "⌘" on Apple hardware, "Ctrl" elsewhere. */
export const MOD_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

/** Reads a remembered UI choice. Storage can be unavailable or hold something else; then the fallback stands. */
export function readStored<T>(key: string, fallback: T, valid: (value: unknown) => value is T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered this time; the choice still applies for the session.
  }
}

/** A text button of the floating toolbar — "Layout", "Snap", "Fit". `active` is a setting that is on. */
export const ToolButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }>(function ToolButton(
  { active, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={active}
      {...rest}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-[11.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40",
        active ? "bg-primary/[0.14] font-semibold text-primary" : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
        className,
      )}
    >
      {children}
    </button>
  );
});

export function ToolDivider() {
  return <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />;
}

/** A floating surface over the canvas: the toolbar, the status line, the title block. */
export function Floating({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("rounded-[11px] border border-border bg-card/90 shadow-[0_8px_30px_hsl(240_20%_4%/0.18)] backdrop-blur-md", className)}>{children}</div>;
}

/** Mono small-caps label over an inspector field or a dock column. */
export function MicroLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("font-mono text-[9.5px] uppercase tracking-[0.12em] text-muted-foreground/85", className)}>{children}</span>;
}
