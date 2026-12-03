"use client";

// Quick add: type a few letters, press Enter, the layer is on the canvas. It opens from the
// keyboard (Ctrl/⌘ K), from a double-click on empty canvas, and from the "+" on a connection —
// and says, before anything is chosen, where the layer will go.
//
// With nothing typed it lists every layer by category. Once something is typed the list is ranked
// here — a layer whose name is what was typed comes first, then names that start with it, then
// looser matches — so Enter always takes the best match, whichever category it sits in.

import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Kbd } from "../datahub/ui/hub";
import { CATEGORIES, LAYER_REGISTRY, getLayersByCategory, type LayerDef } from "./layerRegistry";
import { matchScore, ranked } from "./search";
import { TEMPLATES } from "./templates";
import { LayerBadge, LayerStrip } from "./ui";

/** Where the chosen layer goes. */
export type QuickAddTarget =
  /** After the selected layer or the model's last one, wherever that is. */
  | { kind: "append"; after: string | null }
  | { kind: "at"; position: { x: number; y: number } }
  | { kind: "insert"; connectionId: string; between: [string, string] };

interface QuickAddProps {
  target: QuickAddTarget | null;
  onClose: () => void;
  onChoose: (layer: string, target: QuickAddTarget) => void;
  onLoadTemplate: (index: number) => void;
}

const ITEM_CLASS = "gap-2.5 rounded-lg px-2 py-1.5 data-[selected=true]:!bg-primary/[0.12] data-[selected=true]:!text-foreground";
const HEADING_CLASS = "[&_[cmdk-group-heading]]:font-mono [&_[cmdk-group-heading]]:text-[9.5px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.12em]";

function placement(target: QuickAddTarget): string {
  if (target.kind === "insert") return `Goes between ${target.between[0]} and ${target.between[1]}`;
  if (target.kind === "at") return "Goes where you double-clicked";
  return target.after ? `Connects after ${target.after}` : "Goes in the middle of the canvas";
}

/** A layer can sit on a connection only if a tensor passes through it. */
function passesThrough(layer: LayerDef): boolean {
  return layer.inputs > 0 && layer.outputs > 0;
}

function LayerItem({ layer, onSelect }: { layer: LayerDef; onSelect: () => void }) {
  return (
    <CommandItem value={layer.type} onSelect={onSelect} className={ITEM_CLASS}>
      <LayerBadge type={layer.type} size={24} />
      <span className="shrink-0 text-[12.5px] font-medium">{layer.label}</span>
      <span className="min-w-0 truncate text-[11.5px] text-muted-foreground">{layer.description}</span>
    </CommandItem>
  );
}

function QuickAddList({ target, onClose, onChoose, onLoadTemplate }: Omit<QuickAddProps, "target"> & { target: QuickAddTarget }) {
  const [query, setQuery] = useState("");
  const inserting = target.kind === "insert";
  const layers = useMemo(() => (inserting ? LAYER_REGISTRY.filter(passesThrough) : LAYER_REGISTRY), [inserting]);
  const byCategory = useMemo(() => getLayersByCategory(), []);
  const searching = query.trim() !== "";

  const layerMatches = useMemo(() => (searching ? ranked(layers, (layer) => matchScore(query, layer.label, layer.type, [layer.category, layer.description])) : []), [layers, query, searching]);
  // A template replaces the canvas, so it is offered only when adding to the model as a whole.
  const templates = useMemo(() => TEMPLATES.map((template, index) => ({ template, index })), []);
  const templateMatches = useMemo(
    () => (target.kind !== "append" ? [] : searching ? ranked(templates, ({ template }) => matchScore(query, template.name, "template", [template.category, template.description])) : templates),
    [query, searching, target.kind, templates],
  );

  // The list in the order it is shown. The first entry is selected until the arrows or the pointer
  // move the selection — and again as soon as the search changes, so Enter takes the best match.
  const shownLayers = searching ? layerMatches : CATEGORIES.flatMap((category) => (byCategory[category] ?? []).filter((layer) => !inserting || passesThrough(layer)));
  const shown = [...shownLayers.map((layer) => layer.type), ...templateMatches.map(({ index }) => `template:${index}`)];
  const [moved, setMoved] = useState<{ query: string; value: string } | null>(null);
  const selected = moved && moved.query === query && shown.includes(moved.value) ? moved.value : (shown[0] ?? "");

  const templateItems = templateMatches.map(({ template, index }) => (
    <CommandItem
      key={template.name}
      value={`template:${index}`}
      onSelect={() => {
        onLoadTemplate(index);
        onClose();
      }}
      className={ITEM_CLASS}
    >
      <LayerStrip types={template.nodes.map((node) => node.type)} max={8} className="w-[72px] shrink-0" />
      <span className="shrink-0 text-[12.5px] font-medium">{template.name}</span>
      <span className="min-w-0 truncate text-[11.5px] text-muted-foreground">{template.description}</span>
    </CommandItem>
  ));

  return (
    // The list is filtered and ordered above; cmdk supplies the keyboard and the selection.
    <Command shouldFilter={false} loop value={selected} onValueChange={(value) => setMoved({ query, value })} className="rounded-none bg-popover">
      <CommandInput value={query} onValueChange={setQuery} placeholder={`Add layer, type to search ${layers.length} layers`} className="h-12 text-[13.5px]" />
      <CommandList className="max-h-[min(52vh,420px)] p-1.5">
        <CommandEmpty className="py-8 text-center text-[12.5px] text-muted-foreground">No layer matches “{query.trim()}”.</CommandEmpty>
        {searching ? (
          <>
            {layerMatches.length > 0 && (
              <CommandGroup heading={layerMatches.length === 1 ? "1 layer" : `${layerMatches.length} layers`} className={HEADING_CLASS}>
                {layerMatches.map((layer) => (
                  <LayerItem key={layer.type} layer={layer} onSelect={() => onChoose(layer.type, target)} />
                ))}
              </CommandGroup>
            )}
            {templateItems.length > 0 && (
              <CommandGroup heading="Templates, replace the canvas" className={HEADING_CLASS}>
                {templateItems}
              </CommandGroup>
            )}
          </>
        ) : (
          <>
            {CATEGORIES.map((category) => {
              const inCategory = (byCategory[category] ?? []).filter((layer) => !inserting || passesThrough(layer));
              if (inCategory.length === 0) return null;
              return (
                <CommandGroup key={category} heading={category} className={HEADING_CLASS}>
                  {inCategory.map((layer) => (
                    <LayerItem key={layer.type} layer={layer} onSelect={() => onChoose(layer.type, target)} />
                  ))}
                </CommandGroup>
              );
            })}
            {templateItems.length > 0 && (
              <CommandGroup heading="Templates, replace the canvas" className={HEADING_CLASS}>
                {templateItems}
              </CommandGroup>
            )}
          </>
        )}
      </CommandList>
      <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-[11.5px] text-muted-foreground">
        <span className="min-w-0 truncate">{placement(target)}</span>
        <span className="flex-1" />
        <Kbd>↑↓</Kbd>
        <Kbd>↵</Kbd>
        <span>add</span>
        <Kbd>esc</Kbd>
      </div>
    </Command>
  );
}

export function QuickAdd({ target, onClose, onChoose, onLoadTemplate }: QuickAddProps) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="top-[22%] max-w-[560px] translate-y-0 gap-0 overflow-hidden rounded-[14px] border-border p-0 sm:rounded-[14px] [&>button:last-child]:hidden">
        <DialogTitle className="sr-only">Add a layer</DialogTitle>
        <DialogDescription className="sr-only">Search the layer types and press Enter to add one.</DialogDescription>
        {/* Mounted per opening, so each one starts with an empty search. */}
        {target && <QuickAddList target={target} onClose={onClose} onChoose={onChoose} onLoadTemplate={onLoadTemplate} />}
      </DialogContent>
    </Dialog>
  );
}
