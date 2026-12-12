"use client";

// What the bound dataset suggests for the graph, as one short ledger on the canvas: the Input its
// features need, an Output head for each column marked as a target, a sample to pull when the
// source is too large to train on, and a note when a split column will steer training. Each row
// can be applied or put aside; the ledger folds to a single line, and is gone when it has nothing
// to say.

import { useState, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Dot, HubButton } from "../datahub/ui/hub";
import { inferTaskType, needsTarget, suggestInput, suggestTargets, DEFAULT_LOSS_BY_TASK_TYPE } from "./datasetHints";
import type { WholeTable } from "@/lib/portable/data/exportFromEngine";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import type { BuilderNodeData, SharedDataset } from "./types";
import { Floating, MicroLabel } from "./ui";

/** A selected source that is read in pages: too large to hand to training whole. */
export interface CursorSource {
  name: string;
  totalRows: number;
  sampleRows: number;
  /** The sample is drawn at random from the whole table (the data engine reads it), not the first rows of a file. */
  random?: boolean;
  materializing: boolean;
  onMaterialize: () => void;
  /** Set when the data engine holds the whole table: Train reads every row a page at a time (lib/ml/wholeTableRun.ts) and the portable export writes it all
   *  (lib/portable/data/exportFromEngine.ts), not only the sample. `open` gives the engine and the query that reads it. */
  wholeTable?: {
    headers: string[];
    mlSchema?: DatasetMLSchema;
    /** The dataset and version this table is, which a run is filed under. */
    datasetId: string;
    versionId?: string;
    versionNumber?: number;
    currentVersionNumber?: number;
    open: () => Promise<WholeTable>;
  };
}

interface SuggestionsProps {
  dataset: SharedDataset | null;
  cursor: CursorSource | null;
  nodes: BuilderNodeData[];
  disabled: boolean;
  onAddInput: (shape: string) => void;
  onAddOutputs: (columns: string[]) => void;
  /** Adds an Output layer whose target is still to be chosen. */
  onAddOutput: () => void;
  onShowNode: (id: string) => void;
}

interface Row {
  id: string;
  tone: "warn" | "accent" | "neutral";
  title: string;
  detail: ReactNode;
  action?: ReactNode;
}

function list(names: string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function Suggestions({ dataset, cursor, nodes, disabled, onAddInput, onAddOutputs, onAddOutput, onShowNode }: SuggestionsProps) {
  // The person's own fold or unfold; until they choose, see `open` below.
  const [chosen, setChosen] = useState<boolean | null>(null);
  // Rows put aside, for the source they were about; another source starts with a full ledger.
  const source = dataset?.name ?? cursor?.name ?? "";
  const [dismissed, setDismissed] = useState<{ source: string; ids: string[] }>({ source: "", ids: [] });
  const hidden = dismissed.source === source ? dismissed.ids : [];

  const rows: Row[] = [];

  if (cursor) {
    const take = Math.min(cursor.sampleRows, cursor.totalRows);
    rows.push({
      id: "sample",
      tone: "warn",
      title: cursor.wholeTable ? "Train on every row, or on a sample" : "Materialize a sample",
      detail: cursor.wholeTable
        ? `${cursor.name} has ${cursor.totalRows.toLocaleString()} rows, more than the page holds. Train reads every row from the data engine a page at a time. A sample drawn at random from all of it is quicker to try things on.`
        : `${cursor.name} has ${cursor.totalRows.toLocaleString()} rows and is read in pages, so it cannot be trained on as it is.${cursor.random ? " A sample drawn at random from all of it is trained on instead." : ""}`,
      action: (
        <HubButton size="sm" variant="solid" busy={cursor.materializing} disabled={cursor.materializing} onClick={cursor.onMaterialize}>
          {cursor.materializing ? "Materializing…" : cursor.random ? `Materialize ${take.toLocaleString()} random rows` : `Materialize ${take.toLocaleString()} rows`}
        </HubButton>
      ),
    });
  }

  if (dataset) {
    const targets = suggestTargets(dataset);
    // Which columns are features depends on the target; with none settled, that comes first.
    const targetless = !targets && needsTarget(dataset, nodes);
    if (targetless) {
      const output = nodes.find((node) => node.type === "output");
      rows.push({
        id: "target",
        tone: "warn",
        title: "Choose the target",
        detail: `The last column of ${dataset.name} is its split column, and nothing marks which column to predict. ${output ? "Pick the Output layer's target column." : "Add an Output layer and pick its target column."}`,
        action: (
          <HubButton size="sm" variant="outline" disabled={disabled && !output} onClick={() => (output ? onShowNode(output.id) : onAddOutput())}>
            {output ? "Show Output" : "Add Output"}
          </HubButton>
        ),
      });
    }

    if (!targetless && !nodes.some((node) => node.type === "input")) {
      const input = suggestInput(dataset, nodes);
      const shape = input.shape.join(", ");
      rows.push({
        id: "input",
        tone: "accent",
        title: `Input · ${input.shape.join("×")}`,
        detail: input.image
          ? `${dataset.records.length.toLocaleString()} images, each read at ${input.shape.join("×")}.`
          : `${input.features.length} feature ${input.features.length === 1 ? "column" : "columns"}${input.targets.length > 0 ? `; ${list(input.targets)} ${input.targets.length === 1 ? "is" : "are"} held back as the target` : ""}.`,
        action: (
          <HubButton size="sm" variant="outline" disabled={disabled} onClick={() => onAddInput(shape)}>
            Add Input
          </HubButton>
        ),
      });
    }

    if (targets && !nodes.some((node) => node.type === "output")) {
      const single = targets.columns.length === 1;
      const task = inferTaskType(dataset, targets.columns[0]);
      rows.push({
        id: "output",
        tone: "accent",
        title: single ? `Output head · ${targets.columns[0]}` : `${targets.columns.length} Output heads`,
        detail: single
          ? `${targets.source} marked it as the target. It reads as ${task}, so the head starts with ${DEFAULT_LOSS_BY_TASK_TYPE[task]}.`
          : `${targets.source} marked ${list(targets.columns)} as targets. One head each makes a multi-output model.`,
        action: (
          <HubButton size="sm" variant="outline" disabled={disabled} onClick={() => onAddOutputs(targets.columns)}>
            {single ? "Add Output head" : `Add ${targets.columns.length} heads`}
          </HubButton>
        ),
      });
    }

    if (dataset.headers.includes("split")) {
      rows.push({
        id: "split",
        tone: "neutral",
        title: "Split column",
        detail: "A neural model trains on its “train” rows, validates on “val” and is evaluated once on “test”. A classical model fits “train” and evaluates on the rest.",
      });
    }
  }

  const shown = rows.filter((row) => !hidden.includes(row.id));
  if (shown.length === 0) return null;
  const dismiss = (id: string) => setDismissed({ source, ids: [...hidden, id] });
  // Open while the canvas is empty or a row asks for something. A note alone folds to its title once there are layers, so that it does not cover them.
  const open = chosen ?? (nodes.length === 0 || shown.some((row) => row.action));

  return (
    <Floating className={cn("pointer-events-auto", open ? "w-[min(460px,calc(100%-3rem))]" : "w-fit max-w-[340px]")}>
      <button type="button" aria-expanded={open} onClick={() => setChosen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left">
        <MicroLabel className="min-w-0 truncate">Suggested from {source}</MicroLabel>
        <span className="font-mono text-[10px] text-muted-foreground/70">{shown.length}</span>
        <span className="flex-1" />
        <ChevronDown aria-hidden className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")} />
      </button>
      {open && (
        <ul className="border-t border-border/70">
          {shown.map((row) => (
            <li key={row.id} className="flex items-start gap-2.5 border-b border-border/60 px-3 py-2.5 last:border-b-0">
              <Dot tone={row.tone} className="mt-[6px]" />
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-semibold leading-snug text-foreground">{row.title}</p>
                <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{row.detail}</p>
              </div>
              <span className="flex shrink-0 items-center gap-1">
                {row.action}
                {row.id !== "sample" && row.id !== "target" && (
                  <button
                    type="button"
                    onClick={() => dismiss(row.id)}
                    title="Dismiss"
                    aria-label={`Dismiss: ${row.title}`}
                    className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Floating>
  );
}
