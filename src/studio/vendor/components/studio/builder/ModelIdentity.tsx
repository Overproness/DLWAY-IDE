"use client";

// The open model, in the Builder's header: its name (edited in place), the project's other models behind the
// chevron, and what the model adds up to on the line below. One place for all three, so nothing about the model
// has to float over the canvas.

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { DesignMenu } from "./DesignMenu";

export function ModelIdentity({
  name,
  onRename,
  editable,
  facts,
  locked,
  empty,
}: {
  name: string;
  onRename: (name: string) => void;
  /** False for a pinned Research architecture: its name is set there. */
  editable: boolean;
  /** "4 layers · 513 params · ~16 KB", or the run's progress. */
  facts: ReactNode;
  /** A run is going: the open model cannot be swapped. */
  locked: boolean;
  /** Nothing on the canvas yet. */
  empty: boolean;
}) {
  return (
    <div className="flex min-w-[7rem] flex-col justify-center leading-none">
      <div className="flex min-w-0 items-center gap-0.5">
        {empty ? (
          <span className="truncate px-1 font-display text-[14px] font-semibold tracking-tight text-muted-foreground">No model yet</span>
        ) : (
          <input
            value={name}
            onChange={(event) => onRename(event.target.value)}
            disabled={!editable}
            aria-label="Model name"
            title="Names the saved model and its checkpoints. Click to rename."
            spellCheck={false}
            size={Math.max(4, Math.min(name.length, 40))}
            className={cn(
              "min-w-[3.5rem] max-w-full truncate rounded-md border border-transparent bg-transparent px-1 py-0.5 font-display text-[14px] font-semibold tracking-tight text-foreground outline-none transition-colors",
              editable && "hover:border-border focus:border-primary/50 focus:bg-card/70",
            )}
          />
        )}
        <DesignMenu locked={locked} trigger="chevron" />
      </div>
      {!empty && <div className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate px-1 font-mono text-[10.5px] text-muted-foreground">{facts}</div>}
    </div>
  );
}
