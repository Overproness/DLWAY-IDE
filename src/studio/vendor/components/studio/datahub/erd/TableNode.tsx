"use client";

// A table card on the ERD canvas (design artboard 10a): name + fact/dim role, then one row per
// column with a target Handle on the left and a source Handle on the right, so "drag field → field"
// is a real React Flow connection between two specific fields (handle ids "<column>__target" /
// "<column>__source" — ERDCanvas.tsx strips the suffix). ⚿ marks a key-looking column, ⇄ a column
// used as the many side of a relationship. Clicking a row selects the field for the side panel's
// type/format controls; once a display format is set, the row shows a real formatted sample value.

import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatFieldValue, type FieldFormatKind } from "@/lib/dataHub/erd/fieldFormat";

export interface TableNodeColumn {
  name: string;
  type: string;
  looksLikeKey: boolean;
  /** First non-null sample value — shown formatted once a display format is set. */
  sampleValue?: unknown;
  format?: FieldFormatKind;
}

export interface TableNodeData extends Record<string, unknown> {
  datasetId: string;
  datasetName: string;
  columns: TableNodeColumn[];
  loading: boolean;
  error: string | null;
  /** fact = the many side of a confirmed relationship; dim = only ever the one side. */
  role: "fact" | "dim" | null;
  /** Columns used as the many side of a relationship (shown with ⇄). */
  foreignKeyColumns: string[];
  /** Only connected through unaccepted auto-detect suggestions — drawn dashed. */
  suggestedOnly: boolean;
  selectedColumn: string | null;
  onSelectField: (column: string) => void;
  onRemove: () => void;
}

export const TABLE_NODE_WIDTH = 210;

const SHORT_TYPE: Record<string, string> = {
  int64: "int",
  float64: "float",
  string: "str",
  categorical: "cat",
  category: "cat",
  datetime: "date",
  boolean: "bool",
};

export function TableNode({ data, selected: tableSelected }: NodeProps & { data: TableNodeData }) {
  const { datasetName, columns, loading, error, role, foreignKeyColumns, suggestedOnly, selectedColumn, onSelectField, onRemove } = data;
  const fact = role === "fact";
  return (
    <div
      style={{ width: fact ? TABLE_NODE_WIDTH + 16 : TABLE_NODE_WIDTH }}
      className={cn(
        "group overflow-hidden rounded-[11px] border text-foreground shadow-[0_12px_32px_hsl(0_0%_0%/0.25)]",
        fact
          ? "border-primary/55 bg-card bg-gradient-to-b from-primary/15 to-transparent shadow-[0_12px_40px_hsl(var(--primary)/0.15)]"
          : suggestedOnly
            ? "border-dashed border-muted-foreground/40 bg-card/70"
            : "border-border bg-card",
        tableSelected && "ring-2 ring-primary/60",
      )}
    >
      <div className={cn("flex items-center gap-[7px] border-b px-3 py-2", fact ? "border-primary/35" : "border-border")}>
        <span className={cn("truncate text-[12.5px] font-semibold", suggestedOnly && "text-muted-foreground")}>{datasetName}</span>
        <span className="flex-1" />
        {role && (
          <span className={cn("rounded-full border px-[7px] py-px font-mono text-[9.5px]", fact ? "border-primary/50 text-primary" : "border-border text-muted-foreground")}>
            {role}
          </span>
        )}
        {suggestedOnly && <span className="font-mono text-[9.5px] text-primary">suggested</span>}
        <button type="button" onClick={onRemove} title="Remove from model" className="nodrag hidden text-muted-foreground hover:text-hub-danger group-hover:block">
          <X className="h-3 w-3" />
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-1.5 px-3 py-2 text-[11px] text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> reading schema…
        </div>
      ) : error ? (
        <div className="px-3 py-2 text-[10.5px] text-hub-danger">{error}</div>
      ) : (
        <div className="nowheel flex max-h-72 flex-col gap-0.5 overflow-y-auto px-1.5 py-[7px] font-mono text-[11px]">
          {columns.map((col) => {
            const isForeignKey = foreignKeyColumns.includes(col.name);
            const selected = selectedColumn === col.name;
            const format = col.format ?? "none";
            const typeText = format !== "none" && col.sampleValue !== undefined ? formatFieldValue(col.sampleValue, format) : (SHORT_TYPE[col.type] ?? col.type);
            return (
              <div
                key={col.name}
                onClick={() => onSelectField(col.name)}
                className={cn(
                  "nodrag relative flex cursor-pointer items-center gap-[7px] rounded-[5px] px-1.5 py-0.5",
                  selected ? "bg-primary/[0.12] text-foreground" : isForeignKey ? "text-primary" : col.looksLikeKey ? "text-foreground" : "text-foreground/70",
                  !selected && "hover:bg-foreground/[0.04]",
                )}
              >
                <Handle type="target" position={Position.Left} id={`${col.name}__target`} style={{ width: 8, height: 8, left: 0 }} className="!border-primary/70 !bg-background" />
                <span className={cn("w-[11px] shrink-0 text-center", isForeignKey ? "text-primary" : "text-hub-warn")}>{isForeignKey ? "⇄" : col.looksLikeKey ? "⚿" : ""}</span>
                <span className="truncate">{col.name}</span>
                <span className={cn("ml-auto shrink-0 truncate", format !== "none" || selected ? "text-primary" : "text-muted-foreground/70")}>{typeText}</span>
                <Handle type="source" position={Position.Right} id={`${col.name}__source`} style={{ width: 8, height: 8, right: 0 }} className="!border-primary/70 !bg-background" />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
