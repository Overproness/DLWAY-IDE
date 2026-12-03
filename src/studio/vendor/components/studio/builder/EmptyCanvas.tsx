"use client";

// What an empty canvas says: the three ways to begin, and the templates as a gallery — each one
// sketched layer by layer, so a template can be told from its neighbour before it is loaded.

import { useState } from "react";
import { Boxes, FileJson, Plus } from "lucide-react";
import { HubButton, Kbd, Pill } from "../datahub/ui/hub";
import { TEMPLATES } from "./templates";
import { LayerStrip, MOD_KEY, MicroLabel } from "./ui";

interface EmptyCanvasProps {
  /** The canvas cannot be edited right now, so there is nothing to start. */
  disabled: boolean;
  onQuickAdd: () => void;
  onImport: () => void;
  onLoadTemplate: (index: number) => void;
}

const FAMILIES = ["All", ...new Set(TEMPLATES.map((template) => template.category))];

export function EmptyCanvas({ disabled, onQuickAdd, onImport, onLoadTemplate }: EmptyCanvasProps) {
  const [family, setFamily] = useState("All");
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-[920px] flex-col items-center justify-center px-8 py-16">
        <span aria-hidden className="grid h-[46px] w-[46px] place-items-center rounded-[13px] border border-border bg-card text-primary shadow-[0_0_44px_hsl(var(--primary)/0.22)]">
          <Boxes className="h-5 w-5" />
        </span>
        <h2 className="mt-5 text-center font-display text-[26px] font-semibold tracking-tight text-foreground">Design your first model</h2>
        <p className="mt-2 max-w-[56ch] text-center text-[13px] leading-relaxed text-muted-foreground">
          Start from a template, add layers one at a time, or load a model you exported, copied JSON pastes straight onto the canvas with {MOD_KEY} V. Drag a layer from the rail to place it; double-click the canvas to add one where you point.
        </p>

        <div className="pointer-events-auto mt-5 flex flex-wrap items-center justify-center gap-2">
          <HubButton variant="gradient" size="lg" disabled={disabled} onClick={onQuickAdd}>
            <Plus aria-hidden className="h-3.5 w-3.5" />
            Add a layer
            <Kbd className="border-primary-foreground/30 text-primary-foreground/85">{MOD_KEY} K</Kbd>
          </HubButton>
          <HubButton size="lg" disabled={disabled} onClick={onImport}>
            <FileJson aria-hidden className="h-3.5 w-3.5" />
            Import JSON
          </HubButton>
        </div>

        <div className="pointer-events-auto mt-12 w-full">
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <MicroLabel>Or start from a template</MicroLabel>
            <span role="radiogroup" aria-label="Template family" className="flex flex-wrap gap-1">
              {FAMILIES.map((name) => (
                <Pill key={name} size="sm" role="radio" aria-checked={family === name} active={family === name} onClick={() => setFamily(name)}>
                  {name}
                </Pill>
              ))}
            </span>
          </div>
          <ul className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-2.5">
            {TEMPLATES.map((template, index) =>
              family === "All" || template.category === family ? (
                <li key={template.name}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onLoadTemplate(index)}
                    title={template.description}
                    className="block h-full w-full rounded-[11px] border border-border bg-card/70 px-3.5 py-3 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.05] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <LayerStrip types={template.nodes.map((node) => node.type)} />
                    <span className="mt-3 block font-display text-[13.5px] font-semibold tracking-tight text-foreground">{template.name}</span>
                    <span className="mt-1 block font-mono text-[10.5px] text-muted-foreground">
                      {template.category} · {template.nodes.length} layers
                    </span>
                  </button>
                </li>
              ) : null,
            )}
          </ul>
        </div>
      </div>
    </div>
  );
}
