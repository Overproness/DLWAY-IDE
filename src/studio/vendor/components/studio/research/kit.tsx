"use client";

// Small building blocks shared by the Research screens. They sit on the Studio's shared kit
// (../datahub/ui/hub.tsx — buttons, tags, callouts, the mono section labels) and add what Research
// needs on top: form fields that keep a native <label>, a choice group for either/or decisions,
// meters for the source and budget caps, definition lists, disclosures and copyable code.

import {
  Fragment,
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { HubButton, ProgressBar, type HubButtonProps } from "../datahub/ui/hub";

// ─── Layout ─────────────────────────────────────────────────────────────────

export function PageColumn({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mx-auto w-full max-w-[1240px] px-6 py-6", className)}>{children}</div>;
}

export function Card({
  children,
  className,
  tone,
}: {
  children: ReactNode;
  className?: string;
  tone?: "accent" | "warn" | "danger";
}) {
  return (
    <div
      className={cn(
        "rounded-[12px] border",
        tone === "accent"
          ? "border-primary/40 bg-primary/[0.05]"
          : tone === "warn"
            ? "border-hub-warn/40 bg-hub-warn/[0.05]"
            : tone === "danger"
              ? "border-hub-danger/45 bg-hub-danger/[0.05]"
              : "border-border bg-card/70",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A section's heading row. The heading holds the title only, so its accessible name is the title. */
export function SectionHeader({
  title,
  level = 3,
  count,
  description,
  right,
  className,
}: {
  title: string;
  level?: 2 | 3;
  count?: ReactNode;
  description?: ReactNode;
  right?: ReactNode;
  className?: string;
}) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <div className={cn("flex flex-wrap items-end gap-x-4 gap-y-2", className)}>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <Heading className={cn("font-display font-semibold tracking-tight text-foreground", level === 2 ? "text-[19px]" : "text-[14.5px]")}>
            {title}
          </Heading>
          {count != null && <span className="font-mono text-[11px] text-muted-foreground">{count}</span>}
        </div>
        {description && <p className="mt-1 max-w-[76ch] text-[12.5px] leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {right && <div className="flex shrink-0 flex-wrap items-center gap-2">{right}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  actions,
  className,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center rounded-[12px] border border-dashed border-border px-6 py-10 text-center", className)}>
      {icon && <span className="mb-3 grid h-10 w-10 place-items-center rounded-[11px] bg-primary/10 text-primary">{icon}</span>}
      <p className="font-display text-[14px] font-semibold text-foreground">{title}</p>
      {children && <div className="mt-1 max-w-[56ch] text-[12.5px] leading-relaxed text-muted-foreground">{children}</div>}
      {actions && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  );
}

// ─── Form controls ──────────────────────────────────────────────────────────

export const inputClass =
  "h-8 w-full min-w-0 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary/60 focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-hub-danger/60";

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput({ className, ...rest }, ref) {
  return <input ref={ref} {...rest} className={cn(inputClass, className)} />;
});

/** A native <select> in the Studio's field style. Native on purpose: it keeps its <label>, its
 *  keyboard behaviour and disabled options without extra code. */
export const SelectField = forwardRef<HTMLSelectElement, Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> & { size?: "sm" | "md" }>(
  function SelectField({ className, size = "md", children, ...rest }, ref) {
    return (
      <span className={cn("relative inline-flex min-w-0", className)}>
        <select
          ref={ref}
          {...rest}
          className={cn(
            "w-full min-w-0 appearance-none truncate rounded-lg border border-border bg-background pr-7 text-foreground outline-none transition-colors focus:border-primary/60 focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-hub-danger/60",
            size === "md" ? "h-8 pl-2.5 text-[12.5px]" : "h-7 pl-2 text-[11.5px]",
          )}
        >
          {children}
        </select>
        <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      </span>
    );
  },
);

export function Switch({
  id,
  checked,
  onChange,
  disabled,
  label,
  title,
}: {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Accessible name when no <label htmlFor> points at the switch. */
  label?: string;
  title?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-[18px] w-8 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-40",
        checked ? "bg-primary" : "bg-foreground/[0.16]",
      )}
    >
      <span className={cn("absolute top-[2px] h-[14px] w-[14px] rounded-full bg-background shadow-sm transition-[left]", checked ? "left-4" : "left-[2px]")} />
    </button>
  );
}

/** One choice out of a few, shown together — "Keep edited file / Replace with generated file". */
export function ChoiceGroup<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  label: string;
  value: T | undefined;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex shrink-0 gap-0.5 rounded-[9px] border border-border bg-foreground/[0.03] p-[3px]">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "whitespace-nowrap rounded-[7px] px-2.5 py-[3px] text-[11.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40",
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

/** A button that opens the file picker. The input carries `label` as its accessible name. */
export function FileButton({
  label,
  accept,
  multiple,
  onFiles,
  children,
  ...button
}: Omit<HubButtonProps, "onClick"> & {
  label: string;
  accept: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <HubButton {...button} onClick={() => input.current?.click()}>
        {children ?? label}
      </HubButton>
      <input
        ref={input}
        type="file"
        aria-label={label}
        accept={accept}
        multiple={multiple}
        disabled={button.disabled}
        tabIndex={-1}
        className="sr-only"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}

// ─── Status ─────────────────────────────────────────────────────────────────

export type CheckState = "done" | "todo" | "warn" | "busy";

export function CheckMark({ state, className }: { state: CheckState; className?: string }) {
  if (state === "busy") return <Loader2 aria-hidden className={cn("h-4 w-4 shrink-0 animate-spin text-primary", className)} />;
  if (state === "warn") return <AlertTriangle aria-hidden className={cn("h-4 w-4 shrink-0 text-hub-warn", className)} />;
  return (
    <span
      aria-hidden
      className={cn(
        "grid h-4 w-4 shrink-0 place-items-center rounded-full border",
        state === "done" ? "border-hub-success/50 bg-hub-success/[0.12] text-hub-success" : "border-muted-foreground/40 text-transparent",
        className,
      )}
    >
      <Check className="h-2.5 w-2.5" strokeWidth={3} />
    </span>
  );
}

/** One line of a readiness list: a state mark, what is checked and what was found. */
export function CheckItem({
  state,
  title,
  detail,
  action,
}: {
  state: CheckState;
  title: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5">
      <CheckMark state={state} className="mt-[1px]" />
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-medium leading-snug text-foreground">{title}</p>
        {detail && <p className="mt-0.5 break-words text-[11.5px] leading-snug text-muted-foreground">{detail}</p>}
      </div>
      {action}
    </li>
  );
}

/** A used/limit bar — source caps, the request and token budget. */
export function Meter({ label, value, max, display }: { label: string; value: number; max: number; display: string }) {
  const pct = max > 0 ? (value / max) * 100 : 0;
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(value, max)} aria-valuetext={display} className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] text-muted-foreground">{label}</span>
        <span className="font-mono text-[11px] tabular-nums text-foreground/90">{display}</span>
      </div>
      <ProgressBar pct={pct} tone={pct >= 85 ? "warn" : "gradient"} className="mt-1.5" />
    </div>
  );
}

// ─── Text ───────────────────────────────────────────────────────────────────

export interface Fact {
  label: string;
  value: ReactNode;
  mono?: boolean;
}

export function Facts({ items, className }: { items: Fact[]; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[12.5px]", className)}>
      {items.map((item) => (
        <Fragment key={item.label}>
          <dt className="whitespace-nowrap text-muted-foreground">{item.label}</dt>
          <dd className={cn("min-w-0 break-words text-foreground/90", item.mono && "font-mono text-[11.5px]")}>{item.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** A value, path or identifier set apart in mono. */
export function MonoChip({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex max-w-full items-center rounded-md border border-border bg-foreground/[0.03] px-1.5 py-px font-mono text-[11px] text-foreground/90", className)}>
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A caution in body text: the mark carries the warning tone, the words keep full contrast. */
export function Caution({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("flex items-start gap-1.5 text-[12px] leading-snug text-foreground/80", className)}>
      <AlertTriangle aria-hidden className="mt-[2px] h-3 w-3 shrink-0 text-hub-warn" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function NotStated({ children = "not stated" }: { children?: ReactNode }) {
  return <span className="italic text-muted-foreground/80">{children}</span>;
}

export function Disclosure({
  summary,
  children,
  defaultOpen = false,
  className,
}: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1.5 text-left text-[12.5px] font-medium text-foreground/90 hover:text-foreground"
      >
        <ChevronRight aria-hidden className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        {summary}
      </button>
      {open && (
        <div id={id} className="mt-2.5">
          {children}
        </div>
      )}
    </div>
  );
}

export function CopyButton({ text, label = "Copy", className }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1400);
        });
      }}
      className={cn(
        "grid h-6 w-6 shrink-0 place-items-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:text-foreground",
        className,
      )}
    >
      {copied ? <Check className="h-3 w-3 text-hub-success" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

export function CodeBlock({ code, className }: { code: string; className?: string }) {
  return (
    <div className={cn("relative", className)}>
      <pre className="overflow-x-auto rounded-[9px] border border-border bg-foreground/[0.03] p-3 pr-10 font-mono text-[11.5px] leading-relaxed text-foreground/90">{code}</pre>
      <CopyButton text={code} label="Copy commands" className="absolute right-2 top-2" />
    </div>
  );
}
