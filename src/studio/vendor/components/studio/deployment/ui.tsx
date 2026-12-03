"use client";

// Small pieces the Deployment screen's sections share.

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { DeploymentState } from "@/lib/deploy/records";
import type { TargetId } from "@/lib/deploy/targets";
import { Dot, Tag, type HubTone } from "../datahub/ui/hub";

export const STATE: Record<DeploymentState, { label: string; tone: HubTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  failing: { label: "Checks failing", tone: "danger" },
  ready: { label: "Ready", tone: "success" },
  published: { label: "Published", tone: "accent" },
};

export function StateTag({ state }: { state: DeploymentState }) {
  const { label, tone } = STATE[state];
  return (
    <Tag tone={tone} filled mono={false}>
      {state !== "draft" && <Dot tone={tone} size={6} />}
      {label}
    </Tag>
  );
}

export const TARGET_LABEL: Record<TargetId, string> = {
  webApp: "Web app",
  singleFile: "Single file",
  widget: "Widget",
  module: "JS module",
  modelFiles: "Model files",
  streamlit: "Streamlit",
  gradio: "Gradio",
  api: "REST API",
  notebook: "Notebook",
};

/** Underlined tabs, as the main view of a deployment is drawn: one section at a time, all always reachable. */
export function TabBar<T extends string>({ value, onChange, tabs, label }: { value: T; onChange: (value: T) => void; tabs: { id: T; label: string; badge?: ReactNode }[]; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-x-1 border-b border-border">
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={cn(
              "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12.5px] transition-colors",
              active ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
            {tab.badge}
          </button>
        );
      })}
    </div>
  );
}

/** The mono caption over a group of fields. */
export function Caption({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80", className)}>{children}</p>;
}

/** A labelled field: caption above, control below. */
export function Field({ label, htmlFor, children, className }: { label: string; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label htmlFor={htmlFor} className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">
        {label}
      </label>
      {children}
    </div>
  );
}

export function when(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
