"use client";

// Whether the design on the canvas can be carried to another runtime, shown in the header. It is the answer of lib/portable/ir/fromBuilderGraph.ts
// (portabilityOf), worked out again on every edit: a layer the portable model format does not carry, or a setting it cannot express, makes the
// design "browser only", and the popover says which layer and why. Notes are different: they say where the browser does something other than what
// the canvas shows, and they never make a design browser-only.

import { useState } from "react";
import { AlertTriangle, Check, ChevronDown, Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Portability, PortabilityDiagnostic } from "@/lib/portable/ir/fromBuilderGraph";
import { cn } from "@/lib/utils";
import { plural } from "../datahub/ui/format";
import { HubButton } from "../datahub/ui/hub";

const PILL = "flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] border px-2.5 text-[12px] font-medium transition-colors";

/** The short label the header pill carries. */
export function portabilityLabel(portability: Portability): string {
  return portability.portable ? "Portable" : `Browser only · ${portability.blockers.length}`;
}

/** The sentence a screen reader (and the pill's tooltip) gets. */
export function portabilitySentence(portability: Portability): string {
  if (portability.portable) return "Portable: every layer and setting is in the portable model format, so this design can be carried to another runtime.";
  const count = portability.blockers.length;
  return `Browser only: ${plural(count, "thing")} keep${count === 1 ? "s" : ""} this design from being carried to another runtime.`;
}

interface PortabilityBadgeProps {
  portability: Portability;
  onSelectNode: (id: string) => void;
}

export function PortabilityBadge({ portability, onSelectNode }: PortabilityBadgeProps) {
  const [open, setOpen] = useState(false);
  const { portable, blockers, notes } = portability;

  const row = (diagnostic: PortabilityDiagnostic, tone: "blocker" | "note") => (
    <li key={diagnostic.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-foreground/[0.04]">
      {tone === "blocker" ? <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-warn" /> : <Info aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
      <p className="min-w-0 flex-1 text-[12px] leading-snug text-foreground/90">{diagnostic.message}</p>
      {diagnostic.nodeId && (
        <HubButton
          size="xs"
          variant="ghost"
          onClick={() => {
            onSelectNode(diagnostic.nodeId!);
            setOpen(false);
          }}
        >
          Select
        </HubButton>
      )}
    </li>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={portabilitySentence(portability)}
          title={portabilitySentence(portability)}
          className={cn(PILL, portable ? "border-hub-success/40 bg-hub-success/[0.08] text-hub-success hover:bg-hub-success/[0.14]" : "border-hub-warn/45 bg-hub-warn/[0.08] text-hub-warn hover:bg-hub-warn/[0.14]")}
        >
          {portable ? <Check aria-hidden className="h-3.5 w-3.5" strokeWidth={2.5} /> : <AlertTriangle aria-hidden className="h-3.5 w-3.5" />}
          <span className="hidden @3xl:inline">{portabilityLabel(portability)}</span>
          {!portable && <span className="@3xl:hidden">{blockers.length}</span>}
          <ChevronDown aria-hidden className="h-3 w-3 opacity-70" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[400px] p-0">
        <div className="px-3.5 pb-2 pt-3">
          <span className="font-display text-[14px] font-semibold tracking-tight text-foreground">{portable ? "Portable design" : "Browser only for now"}</span>
          <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
            {portable
              ? "Every layer, setting and connection is in the portable model format, so this design can be carried to another runtime (PyTorch) as it is."
              : `${plural(blockers.length, "thing")} keep${blockers.length === 1 ? "s" : ""} this design from being carried to another runtime. It still trains in the browser as before.`}
          </p>
        </div>
        <ul className="max-h-[320px] space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
          {blockers.map((diagnostic) => row(diagnostic, "blocker"))}
          {notes.length > 0 && (
            <li aria-hidden className={cn("px-2 pb-0.5 pt-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground", blockers.length === 0 && "pt-0")}>
              Worth knowing
            </li>
          )}
          {notes.map((diagnostic) => row(diagnostic, "note"))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
