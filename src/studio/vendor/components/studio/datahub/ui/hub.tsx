"use client";

// Shared visual primitives for every DataHub screen, lifted from design/DataHub Design.dc.html:
// the 46px breadcrumb bar with the Λ mark, the violet→magenta gradient primary action, mono
// uppercase section labels, segmented tabs, pills, tags, callouts and the "◈" hint footer.
// Everything is built on theme tokens (primary/accent/border + the --hub-* status tones in
// globals.css), so the same components render the design's dark artboards and its light variants
// (2a, 4e–4h). Tones switch on the app's `.dark` class rather than Tailwind's `dark:` variant,
// which in this Tailwind v4 setup follows the OS preference instead of the app's theme toggle.

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type HubTone = "accent" | "magenta" | "neutral" | "success" | "warn" | "danger";

// ─── Layout ─────────────────────────────────────────────────────────────────

/** Full-bleed DataHub screen. `glow` is the takeover background (wizard, connections),
 *  `spotlight` the first-run empty state; the default is the flat screen gradient. */
export function HubScreen({
  children,
  background = "surface",
  className,
}: {
  children: ReactNode;
  background?: "surface" | "glow" | "spotlight";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "absolute inset-0 z-30 flex flex-col overflow-hidden text-foreground",
        background === "glow" ? "hub-glow" : background === "spotlight" ? "hub-spotlight" : "hub-surface",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function HubMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: size / 2, borderRadius: size * 0.3 }}
      className={cn("hub-gradient grid shrink-0 place-items-center font-display font-bold text-primary-foreground", className)}
    >
      Λ
    </span>
  );
}

export interface HubCrumb {
  label: ReactNode;
  onClick?: () => void;
  /** The dataset / object name — bold, full-contrast. */
  strong?: boolean;
  mono?: boolean;
  /** Small 2-letter type badge before the label ("TB", "IM"…). */
  badge?: string;
}

/** The design's screen header: Λ mark, "DataHub / dataset / Screen" breadcrumbs, then whatever
 *  the screen puts on the right (segmented tabs, a flex spacer, actions). The bar has a minimum height, not a fixed one: when its contents do not fit on
 *  one line (a long dataset name, more actions, a narrow window) they wrap onto another line and the bar grows, instead of being cut off. */
export function HubTopBar({
  crumbs,
  children,
  onClose,
  closeTitle = "Back to DataHub",
  size = "md",
  className,
}: {
  crumbs: HubCrumb[];
  children?: ReactNode;
  onClose?: () => void;
  closeTitle?: string;
  size?: "md" | "lg" | "xl";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/70 py-1.5",
        size === "md" && "min-h-[46px] px-4",
        size === "lg" && "min-h-[50px] px-5",
        size === "xl" && "min-h-[58px] border-b-0 px-7",
        className,
      )}
    >
      <HubMark size={size === "xl" ? 26 : 24} />
      <nav className="flex min-w-0 max-w-full items-center gap-2" aria-label="Breadcrumb">
        {crumbs.map((crumb, i) => {
          const last = i === crumbs.length - 1;
          const content = (
            <span className="flex min-w-0 items-center gap-[7px]">
              {crumb.badge && <TypeBadge label={crumb.badge} size={20} />}
              <span
                className={cn(
                  "truncate",
                  crumb.mono && "font-mono text-xs",
                  crumb.strong
                    ? "text-[13px] font-semibold text-foreground"
                    : last
                      ? "text-[12.5px] text-foreground/90"
                      : "text-[12.5px] text-muted-foreground",
                )}
              >
                {crumb.label}
              </span>
            </span>
          );
          return (
            <span key={i} className="flex min-w-0 items-center gap-2">
              {i > 0 && <span className="text-muted-foreground/50">/</span>}
              {crumb.onClick ? (
                <button type="button" onClick={crumb.onClick} className="min-w-0 hover:[&_span]:text-foreground">
                  {content}
                </button>
              ) : (
                content
              )}
            </span>
          );
        })}
      </nav>
      {children}
      {onClose && (
        <IconButton onClick={onClose} title={closeTitle} className={size === "xl" ? "h-[30px] w-[30px] rounded-[9px]" : undefined}>
          <X className="h-3.5 w-3.5" />
        </IconButton>
      )}
    </div>
  );
}

export function Spacer() {
  return <div className="flex-1" />;
}

// ─── Controls ───────────────────────────────────────────────────────────────

type ButtonVariant = "gradient" | "ghost" | "outline" | "solid" | "danger" | "text";
type ButtonSize = "xs" | "sm" | "md" | "lg";

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  gradient:
    "hub-gradient text-primary-foreground shadow-[0_6px_18px_hsl(var(--primary)/0.3)] hover:brightness-110 disabled:shadow-none",
  ghost: "border border-border bg-foreground/[0.04] text-foreground hover:bg-foreground/[0.08]",
  outline: "border border-border text-foreground/90 hover:bg-foreground/[0.05]",
  solid: "bg-primary text-primary-foreground hover:brightness-110",
  danger: "border border-hub-danger/50 text-hub-danger hover:bg-hub-danger/10",
  text: "text-primary hover:underline underline-offset-2",
};

const BUTTON_SIZE: Record<ButtonSize, string> = {
  xs: "gap-1 rounded-md px-2 py-[2px] text-[11px]",
  sm: "gap-1.5 rounded-[7px] px-2.5 py-[3px] text-[11.5px]",
  md: "gap-1.5 rounded-lg px-3 py-[5px] text-xs",
  lg: "gap-2 rounded-[9px] px-[18px] py-2 text-[13px]",
};

export type HubButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  busy?: boolean;
};

export const HubButton = forwardRef<HTMLButtonElement, HubButtonProps>(function HubButton(
  { variant = "ghost", size = "md", busy, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={cn(
        "inline-flex shrink-0 items-center justify-center whitespace-nowrap font-semibold transition-[background-color,filter,color] disabled:cursor-not-allowed disabled:opacity-50",
        BUTTON_SIZE[size],
        BUTTON_VARIANT[variant],
        variant === "text" && "px-0 py-0",
        className,
      )}
    >
      {busy && <Loader2 className="h-3 w-3 animate-spin" />}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function IconButton(
  { className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={cn(
        "grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-40",
        className,
      )}
    >
      {children}
    </button>
  );
});

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
}

/** Tab group — "Roles · Splits · Links · Manifest", "Model · Data", "Dataset level · Column level". */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = "md",
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: SegmentedOption<T>[];
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={cn(
        "flex max-w-full flex-wrap gap-0.5 border border-border bg-foreground/[0.03]",
        size === "md" ? "rounded-[9px] p-[3px]" : "rounded-lg p-0.5",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={option.disabled}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(
              "whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              size === "md" ? "rounded-[7px] px-3 py-[3px] text-xs" : "rounded-md px-2.5 py-[2px] text-[11px]",
              active ? "bg-primary font-semibold text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Toggleable filter chip / choice pill. */
export const Pill = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; size?: "sm" | "md" }>(
  function Pill({ active, size = "md", className, children, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        {...rest}
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-40",
          size === "md" ? "px-3 py-[3px] text-[11.5px]" : "px-2.5 py-[2px] text-[11px]",
          active
            ? "border-primary/40 bg-primary/[0.13] font-semibold text-primary"
            : "border-border text-muted-foreground hover:border-primary/30 hover:text-foreground",
          className,
        )}
      >
        {children}
      </button>
    );
  },
);

export function Toggle({
  checked,
  onChange,
  disabled,
  title,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  title?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-4 w-[30px] shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40",
        checked ? "bg-primary/50" : "bg-foreground/10",
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 h-3 w-3 rounded-full transition-[left,background-color]",
          checked ? "left-4 bg-primary" : "left-0.5 bg-muted-foreground",
        )}
      />
    </button>
  );
}

export const hubInputClass =
  "w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-primary/60";

export const hubSelectClass =
  "rounded-[7px] border border-border bg-background px-2 py-[3px] font-mono text-[10.5px] text-foreground outline-none focus:border-primary/60";

// ─── Text & badges ──────────────────────────────────────────────────────────

export function SectionLabel({ children, right, className }: { children: ReactNode; right?: ReactNode; className?: string }) {
  const label = <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground/80">{children}</span>;
  if (!right) return <div className={className}>{label}</div>;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-0.5", className)}>
      {label}
      <span className="flex-1" />
      <span className="min-w-0 break-words font-mono text-[10px] text-muted-foreground/80">{right}</span>
    </div>
  );
}

/** Form-field label above an input — "HOST", "PORT", "DELIMITER". */
export function FieldLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80", className)}>{children}</span>;
}

const TAG_TONE: Record<HubTone, string> = {
  accent: "border-primary/45 text-primary",
  magenta: "border-accent/40 text-accent",
  neutral: "border-border text-muted-foreground",
  success: "border-hub-success/40 text-hub-success",
  warn: "border-hub-warn/45 text-hub-warn",
  danger: "border-hub-danger/50 text-hub-danger",
};

export function Tag({
  tone = "neutral",
  mono = true,
  filled,
  className,
  children,
  title,
}: {
  tone?: HubTone;
  mono?: boolean;
  filled?: boolean;
  className?: string;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-[10.5px]",
        mono && "font-mono",
        TAG_TONE[tone],
        filled && tone === "accent" && "bg-primary/[0.13]",
        filled && tone === "warn" && "bg-hub-warn/[0.1]",
        filled && tone === "success" && "bg-hub-success/[0.08]",
        filled && tone === "danger" && "bg-hub-danger/[0.08]",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** The design's rounded 2-letter type chip ("TB", "IM", "PG"). */
export function TypeBadge({ label, size = 22, tone = "accent", className }: { label: string; size?: number; tone?: "accent" | "magenta" | "neutral"; className?: string }) {
  return (
    <span
      style={{ width: size, height: size, fontSize: Math.max(8.5, size * 0.4), borderRadius: Math.round(size * 0.28) }}
      className={cn(
        "grid shrink-0 place-items-center font-mono font-semibold",
        tone === "accent" && "bg-primary/10 text-primary",
        tone === "magenta" && "bg-accent/10 text-accent",
        tone === "neutral" && "bg-foreground/[0.05] text-muted-foreground",
        className,
      )}
    >
      {label}
    </span>
  );
}

const DOT_TONE: Record<HubTone, string> = {
  accent: "bg-primary",
  magenta: "bg-accent",
  neutral: "bg-muted-foreground/50",
  success: "bg-hub-success",
  warn: "bg-hub-warn",
  danger: "bg-hub-danger",
};

const DOT_GLOW: Record<HubTone, string> = {
  accent: "shadow-[0_0_10px_hsl(var(--primary)/0.8)]",
  magenta: "shadow-[0_0_10px_hsl(var(--accent)/0.8)]",
  neutral: "",
  success: "shadow-[0_0_10px_var(--hub-success)]",
  warn: "shadow-[0_0_10px_var(--hub-warn)]",
  danger: "shadow-[0_0_10px_var(--hub-danger)]",
};

export function Dot({ tone = "neutral", size = 6, glow, ring, className }: { tone?: HubTone; size?: number; glow?: boolean; ring?: boolean; className?: string }) {
  return (
    <span
      style={{ width: size, height: size }}
      className={cn(
        "inline-block shrink-0 rounded-full",
        ring ? "border-[1.5px] border-muted-foreground/60" : DOT_TONE[tone],
        glow && !ring && DOT_GLOW[tone],
        className,
      )}
    />
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn("rounded-[5px] border border-border px-[5px] font-mono text-[10px] text-muted-foreground", className)}>{children}</kbd>;
}

// ─── Surfaces ───────────────────────────────────────────────────────────────

export function Panel({ children, className, tone }: { children: ReactNode; className?: string; tone?: "accent" | "warn" | "danger" }) {
  return (
    <div
      className={cn(
        "rounded-[10px] border",
        tone === "accent"
          ? "border-primary/45 bg-primary/[0.06]"
          : tone === "warn"
            ? "border-hub-warn/40 bg-hub-warn/[0.05]"
            : tone === "danger"
              ? "border-hub-danger/45 bg-hub-danger/[0.06]"
              : "border-border bg-card/55",
        className,
      )}
    >
      {children}
    </div>
  );
}

const CALLOUT_TONE: Record<Exclude<HubTone, "magenta">, string> = {
  accent: "border-primary/40 bg-primary/[0.07]",
  neutral: "border-border bg-card/55",
  success: "border-hub-success/35 bg-hub-success/[0.06]",
  warn: "border-hub-warn/40 bg-hub-warn/[0.06]",
  danger: "border-hub-danger/45 bg-hub-danger/[0.07]",
};

const CALLOUT_ICON_TONE: Record<Exclude<HubTone, "magenta">, string> = {
  accent: "text-primary",
  neutral: "text-muted-foreground",
  success: "text-hub-success",
  warn: "text-hub-warn",
  danger: "text-hub-danger",
};

const CALLOUT_DEFAULT_ICON: Record<Exclude<HubTone, "magenta">, string> = {
  accent: "◈",
  neutral: "◦",
  success: "✓",
  warn: "!",
  danger: "!",
};

/** A tinted one-line finding with trailing actions — "14 files match no rule · Review · Exclude all". */
export function Callout({
  tone = "warn",
  icon,
  children,
  actions,
  className,
}: {
  tone?: Exclude<HubTone, "magenta">;
  icon?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-[9px] border px-3 py-2", CALLOUT_TONE[tone], className)}>
      <span className={cn("shrink-0 text-[13px] leading-none", CALLOUT_ICON_TONE[tone])}>{icon ?? CALLOUT_DEFAULT_ICON[tone]}</span>
      <div className="min-w-0 flex-1 basis-48 break-words text-[12.5px] leading-snug text-foreground/90">{children}</div>
      {actions && <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">{actions}</div>}
    </div>
  );
}

/** The "◈ …" explanatory footer every design screen ends its side panel with. */
export function Hint({ children, icon = "◈", iconClassName, className }: { children: ReactNode; icon?: ReactNode; iconClassName?: string; className?: string }) {
  return (
    <div className={cn("flex items-start gap-2 rounded-[9px] border border-border bg-foreground/[0.03] px-3 py-2.5 text-[11.5px] leading-snug text-muted-foreground", className)}>
      <span className={cn("shrink-0 text-primary", iconClassName)}>{icon}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

export function ProgressBar({ pct, className, tone = "gradient" }: { pct: number; className?: string; tone?: "gradient" | "success" | "warn" }) {
  return (
    <span className={cn("block h-1 overflow-hidden rounded-full bg-foreground/[0.07]", className)}>
      <span
        style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
        className={cn(
          "block h-full rounded-full transition-[width] duration-300 ease-out motion-reduce:transition-none",
          tone === "gradient" && "hub-gradient",
          tone === "success" && "bg-hub-success",
          tone === "warn" && "bg-hub-warn",
        )}
      />
    </span>
  );
}

export function StatBox({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <span className={cn("flex min-w-0 flex-col gap-0.5 rounded-[9px] border border-border px-3 py-2", className)}>
      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground/80">{label}</span>
      <span className="break-words font-mono text-sm text-foreground [overflow-wrap:anywhere]">{value}</span>
    </span>
  );
}

export function CenterMessage({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-1 items-center justify-center gap-2 px-8 text-center text-xs text-muted-foreground", className)}>{children}</div>;
}

export function LoadingMessage({ children }: { children: ReactNode }) {
  return (
    <CenterMessage>
      <Loader2 className="h-3.5 w-3.5 animate-spin" /> {children}
    </CenterMessage>
  );
}
