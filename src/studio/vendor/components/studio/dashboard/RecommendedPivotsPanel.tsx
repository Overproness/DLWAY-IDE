// dashboard/RecommendedPivotsPanel.tsx
// The toolbar button that offers a few pivots worth building over the data in use (recommendedPivots.ts), each with the reason it was picked and a button that adds it to the page.
import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import type { PivotSuggestion } from "./recommendedPivots";

interface RecommendedPivotsPanelProps {
  /** The suggestions for the data in use, worked out when the panel opens. */
  suggest: () => PivotSuggestion[];
  onAdd: (suggestion: PivotSuggestion) => void;
}

export function RecommendedPivotsPanel({ suggest, onAdd }: RecommendedPivotsPanelProps) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<PivotSuggestion[]>([]);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setList(suggest());
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <ToolButton icon={Sparkles} label="Recommended pivots" hint="Pivots worth a look over the data in use" />
      </PopoverTrigger>
      <PopoverContent className="w-[24rem] max-h-[70vh] overflow-auto p-3" align="end">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Pivots worth a look</div>
        {list.length === 0 && <p className="text-xs text-muted-foreground">Load a dataset with a few rows to get suggestions.</p>}
        <ul className="space-y-2">
          {list.map((s) => (
            <li key={s.id} className="rounded border border-border/60 p-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-medium">{s.title}</p>
                  <p className="text-[11px] text-muted-foreground">{s.why}</p>
                </div>
                <Button size="sm" variant="secondary" className="h-6 shrink-0 px-2 text-[10px]" onClick={() => onAdd(s)}>
                  Add
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
