"use client";

// The layer rail: every layer type by category, searchable, each one draggable onto the canvas or
// added with a double-click — and the model templates beside them. It is the place to browse;
// quick add (QuickAdd.tsx) is the place to type. Memoized: it lists every layer type, and nothing
// the canvas does changes what it shows.

import { memo, useMemo, useState, type DragEvent } from "react";
import { Check, ChevronRight, PanelLeftClose, Plus, Search } from "lucide-react";
import { isPortableLayerType, isPyTorchOnlyLayerType, PYTORCH_ONLY_SENTENCE } from "@/lib/portable/ir/layerSupport";
import { cn } from "@/lib/utils";
import { Kbd, Segmented } from "../datahub/ui/hub";
import { CATEGORIES, LAYER_REGISTRY, getLayersByCategory, type LayerDef } from "./layerRegistry";
import { LAYER_DRAG_TYPE } from "./nodeMeta";
import { TEMPLATES } from "./templates";
import { LayerBadge, LayerStrip, MOD_KEY, MicroLabel, readStored, writeStored } from "./ui";

type RailTab = "layers" | "templates";

const DEFAULT_OPEN = ["Input/Output", "Core", "Convolutional"];
const PORTABLE_ONLY_KEY = "dlway:builder:portable-only";
const PORTABLE_COUNT = LAYER_REGISTRY.filter((layer) => isPortableLayerType(layer.type)).length;
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

interface LayerRailProps {
  /** Layers cannot be added right now (read-only canvas); the rail still lists them. */
  disabled: boolean;
  onAdd: (layer: string) => void;
  onLoadTemplate: (index: number) => void;
  onCollapse: () => void;
  onQuickAdd: () => void;
}

export const LayerRail = memo(function LayerRail({ disabled, onAdd, onLoadTemplate, onCollapse, onQuickAdd }: LayerRailProps) {
  const [tab, setTab] = useState<RailTab>("layers");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(DEFAULT_OPEN));
  // Only the layers the portable model format carries: the ones a design can use and still be carried to another runtime.
  const [portableOnly, setPortableOnly] = useState(() => readStored(PORTABLE_ONLY_KEY, false, isBoolean));
  const togglePortableOnly = () => {
    writeStored(PORTABLE_ONLY_KEY, !portableOnly);
    setPortableOnly(!portableOnly);
  };

  const byCategory = useMemo(() => getLayersByCategory(), []);
  const query = search.trim().toLowerCase();
  const matches = (layer: LayerDef) =>
    (!portableOnly || isPortableLayerType(layer.type)) &&
    (!query || layer.label.toLowerCase().includes(query) || layer.type.toLowerCase().includes(query) || layer.description.toLowerCase().includes(query));
  const matchCount = query || portableOnly ? LAYER_REGISTRY.filter(matches).length : LAYER_REGISTRY.length;

  const toggle = (category: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });

  const startDrag = (event: DragEvent, layer: string) => {
    event.dataTransfer.setData(LAYER_DRAG_TYPE, layer);
    event.dataTransfer.effectAllowed = "copy";
  };

  return (
    <aside aria-label="Layers and templates" className="flex w-[236px] shrink-0 flex-col border-r border-border/70 bg-card/40">
      <div className="flex shrink-0 items-center gap-2 px-3 pb-2 pt-3">
        <Segmented<RailTab>
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { value: "layers", label: `Layers ${LAYER_REGISTRY.length}` },
            { value: "templates", label: `Templates ${TEMPLATES.length}` },
          ]}
        />
        <span className="flex-1" />
        <button
          type="button"
          onClick={onCollapse}
          title="Hide the layer rail"
          aria-label="Hide the layer rail"
          className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </button>
      </div>

      {tab === "layers" ? (
        <>
          <div className="shrink-0 px-3 pb-2">
            <label className="relative block">
              <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search layers"
                aria-label="Search layers"
                className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-2 text-[12px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary/60 focus:ring-2 focus:ring-primary/15"
              />
            </label>
            <button
              type="button"
              role="switch"
              aria-checked={portableOnly}
              onClick={togglePortableOnly}
              title="Show only the layers the portable model format carries, so a design built from them can also be carried to another runtime"
              className={cn(
                "mt-2 flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-[11.5px] transition-colors hover:bg-foreground/[0.04]",
                portableOnly ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span aria-hidden className={cn("grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[4px] border transition-colors", portableOnly ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background")}>
                {portableOnly && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
              </span>
              Portable layers only
              <span className="ml-auto font-mono text-[10px] text-muted-foreground/70">{PORTABLE_COUNT}</span>
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            {matchCount === 0 && <p className="px-2 py-6 text-center text-[12px] text-muted-foreground">{query ? `No layer matches “${search.trim()}”${portableOnly ? " among the portable ones" : ""}.` : "No layer to show."}</p>}
            {CATEGORIES.map((category) => {
              const layers = (byCategory[category] ?? []).filter(matches);
              if (layers.length === 0) return null;
              const expanded = !!query || portableOnly || open.has(category);
              return (
                <section key={category} aria-label={category}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => toggle(category)}
                    disabled={!!query || portableOnly}
                    className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-[5px] text-left transition-colors hover:bg-foreground/[0.04] disabled:hover:bg-transparent"
                  >
                    <ChevronRight aria-hidden className={cn("h-3 w-3 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")} />
                    <MicroLabel className="truncate">{category}</MicroLabel>
                    <span className="ml-auto font-mono text-[10px] text-muted-foreground/70">{layers.length}</span>
                  </button>
                  {expanded && (
                    <ul className="mb-1.5 mt-0.5 space-y-px">
                      {layers.map((layer) => (
                        <li key={layer.type} className="group/row relative">
                          <div
                            role="button"
                            tabIndex={0}
                            draggable={!disabled}
                            aria-disabled={disabled}
                            title={`${layer.description}${isPyTorchOnlyLayerType(layer.type) ? `\n${PYTORCH_ONLY_SENTENCE} The browser has no layer for it.` : ""}\nDrag onto the canvas, or double-click to add.`}
                            onDragStart={(event) => startDrag(event, layer.type)}
                            onDoubleClick={() => !disabled && onAdd(layer.type)}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter" || disabled) return;
                              event.preventDefault();
                              onAdd(layer.type);
                            }}
                            className={cn(
                              "flex items-center gap-2 rounded-lg py-[5px] pl-1.5 pr-8 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/40",
                              disabled ? "cursor-default opacity-55" : "cursor-grab hover:bg-foreground/[0.05] active:cursor-grabbing",
                            )}
                          >
                            <LayerBadge type={layer.type} size={22} />
                            <span className="truncate text-[12px] text-foreground/90">{layer.label}</span>
                            {isPyTorchOnlyLayerType(layer.type) && (
                              <span className="ml-auto shrink-0 rounded border border-border/70 px-1 font-mono text-[9px] uppercase leading-[14px] tracking-wide text-muted-foreground" title={`${PYTORCH_ONLY_SENTENCE} The browser has no layer for it.`}>
                                PyTorch
                              </span>
                            )}
                          </div>
                          {!disabled && (
                            <button
                              type="button"
                              onClick={() => onAdd(layer.type)}
                              title={`Add ${layer.label}`}
                              aria-label={`Add ${layer.label}`}
                              className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-primary/[0.14] hover:text-primary focus-visible:opacity-100 group-hover/row:opacity-100"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onQuickAdd}
            disabled={disabled}
            className="flex shrink-0 items-center gap-2 border-t border-border/70 px-3 py-2 text-left text-[11.5px] text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus aria-hidden className="h-3.5 w-3.5" />
            Quick add
            <span className="flex-1" />
            <Kbd>{MOD_KEY} K</Kbd>
          </button>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          <p className="pb-2 text-[11.5px] leading-snug text-muted-foreground">A template replaces what is on the canvas. Undo brings it back.</p>
          <ul className="space-y-2">
            {TEMPLATES.map((template, index) => (
              <li key={template.name}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onLoadTemplate(index)}
                  className="block w-full rounded-[10px] border border-border bg-background/60 px-3 py-2.5 text-left transition-colors hover:border-primary/45 hover:bg-primary/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <LayerStrip types={template.nodes.map((node) => node.type)} />
                  <span className="mt-2 block text-[12.5px] font-semibold text-foreground">{template.name}</span>
                  <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">{template.description}</span>
                  <span className="mt-1.5 block font-mono text-[10px] text-muted-foreground/80">
                    {template.category} · {template.nodes.length} layers
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
});
