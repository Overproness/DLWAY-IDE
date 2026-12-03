"use client";

// The project's fine-tuning runs, newest first: the one in progress, then those recorded — here, by a
// pipeline, or as an exported script. A run is opened to see its epochs and how the tuned model did.

import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { Dot, HubButton, SectionLabel, type HubTone } from "../datahub/ui/hub";
import { headline, type RunView } from "./runView";

const TONE: Record<RunView["status"], HubTone> = { running: "accent", done: "success", stopped: "warn", failed: "danger" };

function Row({ view, active, onOpen }: { view: RunView; active: boolean; onOpen: () => void }) {
  const how = view.method === "export-script" ? "script" : view.method === "head" ? "head · browser" : view.method === "lora" ? `LoRA · ${view.kernel?.label ?? "kernel"}` : "browser";
  return (
    <li>
      <button
        type="button"
        aria-current={active ? "true" : undefined}
        onClick={onOpen}
        className={cn("w-full rounded-[10px] border px-3 py-2 text-left transition-colors", active ? "border-primary/55 bg-primary/[0.07]" : "border-transparent hover:border-border hover:bg-foreground/[0.03]")}
      >
        <span className="flex items-center gap-2">
          <Dot tone={TONE[view.status]} glow={view.status === "running"} />
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">{view.title}</span>
        </span>
        <span className="mt-0.5 block truncate pl-[14px] font-mono text-[10.5px] text-muted-foreground">
          {view.baseModelName ? `from ${view.baseModelName} · ` : ""}
          {how}
        </span>
        <span className="mt-0.5 block truncate pl-[14px] text-[11.5px] text-foreground/70">{view.status === "running" ? "running…" : headline(view) || (view.status === "stopped" ? "stopped" : "")}</span>
      </button>
    </li>
  );
}

export function RunsRail({ current, listed, openKey, onOpen, onNew, setupOpen }: { current: RunView | null; listed: RunView[]; openKey: string | null; onOpen: (key: string) => void; onNew: () => void; setupOpen: boolean }) {
  const none = !current && listed.length === 0;
  return (
    <nav aria-label="Fine-tuning runs" className="flex w-[248px] shrink-0 flex-col gap-3 overflow-y-auto border-r border-border/70 p-3">
      <HubButton variant={setupOpen ? "gradient" : "outline"} size="md" onClick={onNew} className="w-full">
        <Plus aria-hidden className="h-3.5 w-3.5" /> New fine-tune
      </HubButton>
      <SectionLabel right={current ? listed.length + 1 : listed.length}>Runs</SectionLabel>
      {none ? (
        <p className="px-1 text-[12px] leading-relaxed text-muted-foreground">Nothing has been fine-tuned in this project yet. Each run, here, in a pipeline, or exported as a script, is listed here.</p>
      ) : (
        <ul className="space-y-1">
          {current && <Row view={current} active={openKey === current.key} onOpen={() => onOpen(current.key)} />}
          {listed.map((view) => (
            <Row key={view.key} view={view} active={openKey === view.key} onOpen={() => onOpen(view.key)} />
          ))}
        </ul>
      )}
    </nav>
  );
}
