// dashboard/SelectionsBar.tsx
// The bar that lists what is selected on the page now — the picked marks, each slicer with picks, each filter a viewer can see, each visual drilled into — each with a button that
// clears it, and one that clears all of them. Hidden when nothing is selected.
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SelectionItem } from "./interactions";

interface SelectionsBarProps {
  items: SelectionItem[];
  onClear: (item: SelectionItem | "all") => void;
}

export function SelectionsBar({ items, onClear }: SelectionsBarProps) {
  if (items.length === 0) return null;
  return (
    <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto border-b border-studio-border bg-studio-sidebar px-3 py-1" role="region" aria-label="Current selections">
      <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Selected</span>
      {items.map((item) => (
        <span key={`${item.kind}:${item.id}`} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] text-primary" data-selection={item.kind}>
          <span className="max-w-[16rem] truncate" title={item.label}>{item.label}</span>
          <button aria-label={`Clear ${item.label}`} className="hover:text-destructive" onClick={() => onClear(item)}>
            <X className="h-2.5 w-2.5" />
          </button>
        </span>
      ))}
      <Button size="sm" variant="ghost" className="h-5 shrink-0 px-1.5 text-[10px]" onClick={() => onClear("all")}>
        Clear all
      </Button>
    </div>
  );
}
