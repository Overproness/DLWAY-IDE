"use client";

import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ColumnTypeIcon } from "@/components/studio/PrepFlowPanel/ColumnTypeIcon";
import { typeLabel } from "@/lib/ml/preprocessing/castAnalysis";
import { COLUMN_TYPE_OF_TARGET, type CastTargetType } from "@/lib/ml/preprocessing/transforms/structural/castType";
import type { ColumnType } from "@/lib/ml/preprocessing/types";

const TARGETS: CastTargetType[] = ["string", "int64", "float64", "boolean", "datetime"];
/** Types written the way people write them; listed after the first five. */
const MORE_TARGETS: CastTargetType[] = ["date", "time", "duration", "currency", "percentage", "datetimezone", "binary"];

/** The type icon at the start of a column header; clicking it lists the types the column can be changed to, as Power Query's does. */
export function ColumnTypeMenu({ columnName, type, onPick }: { columnName: string; type?: ColumnType; onPick: (target: CastTargetType) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Type of ${columnName}: ${typeLabel(type)}. Click to change it`} title={`${typeLabel(type)} · click to change`} className="shrink-0 rounded hover:bg-foreground/10">
          <ColumnTypeIcon type={type} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-48 p-1 font-sans text-foreground" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="px-2 py-1 text-[11px] text-muted-foreground">Change type of {columnName}</div>
        {[...TARGETS, ...MORE_TARGETS].map((target, index) => (
          <button
            key={target}
            type="button"
            onClick={() => {
              onPick(target);
              setOpen(false);
            }}
            className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-primary/10${index === TARGETS.length ? " mt-1 border-t border-border/60 pt-2" : ""}`}
          >
            <ColumnTypeIcon type={COLUMN_TYPE_OF_TARGET[target]} />
            <span className="flex-1">{typeLabel(target)}</span>
            {typeLabel(type) === typeLabel(target) && <span className="text-[10px] text-muted-foreground">now</span>}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
