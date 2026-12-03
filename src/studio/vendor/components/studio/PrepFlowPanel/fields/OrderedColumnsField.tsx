"use client";
import { useState } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { useSchemaColumnNames } from "./useSchemaColumns";

interface OrderedColumnsFieldProps {
  /** The columns in the order wanted. Columns not listed keep their place after these. */
  value: string[] | undefined;
  onChange: (next: string[]) => void;
}

/** The order of the columns as a list to rearrange: drag a row, or use the arrows; "To the start" / "To the end" and "Sort A → Z" for the long lists. The setting saves every column in the order
 *  shown, so what you see is what the step does. */
export function OrderedColumnsField({ value, onChange }: OrderedColumnsFieldProps) {
  const columns = useSchemaColumnNames();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const listed = (value ?? []).filter((c) => columns.includes(c));
  const order = [...listed, ...columns.filter((c) => !listed.includes(c))];

  const move = (name: string, to: number) => {
    const without = order.filter((c) => c !== name);
    const at = Math.max(0, Math.min(to, without.length));
    onChange([...without.slice(0, at), name, ...without.slice(at)]);
  };

  if (columns.length === 0) return <div className="rounded-md border p-2 text-xs text-muted-foreground">Load a dataset to see columns</div>;

  const small = "rounded px-1.5 py-0.5 text-[11px] text-primary hover:bg-primary/10 disabled:opacity-40";
  return (
    <div className="flex flex-col gap-1.5 rounded-md border p-2" data-testid="ordered-columns">
      <div className="flex flex-wrap items-center gap-x-1">
        <span className="mr-1 text-[11px] text-muted-foreground">{order.length} columns</span>
        <button type="button" className={small} onClick={() => onChange([...order].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true })))}>
          Sort A → Z
        </button>
        <button type="button" className={small} onClick={() => onChange(columns)}>
          Back to the data&apos;s order
        </button>
      </div>
      <ol className="max-h-56 overflow-y-auto" aria-label="Column order">
        {order.map((name, i) => (
          <li
            key={name}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData("text/plain", name);
              e.dataTransfer.effectAllowed = "move";
              setDragging(name);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (over !== name) setOver(name);
            }}
            onDragLeave={() => setOver((c) => (c === name ? null : c))}
            onDrop={(e) => {
              e.preventDefault();
              const from = e.dataTransfer.getData("text/plain") || dragging;
              setOver(null);
              setDragging(null);
              if (from && from !== name) move(from, i);
            }}
            onDragEnd={() => (setOver(null), setDragging(null))}
            className={`group flex items-center gap-1.5 rounded px-1 py-0.5 text-xs hover:bg-primary/10 ${over === name ? "shadow-[inset_0_2px_0_var(--color-primary)]" : ""} ${dragging === name ? "opacity-50" : ""}`}
          >
            <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-muted-foreground" aria-hidden />
            <span className="w-6 shrink-0 text-right tabular-nums text-muted-foreground">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate" title={name}>
              {name}
            </span>
            <button type="button" aria-label={`Move ${name} to the start`} title="To the start" disabled={i === 0} onClick={() => move(name, 0)} className="hidden rounded px-1 text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-30 group-hover:block">
              start
            </button>
            <button type="button" aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => move(name, i - 1)} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30">
              <ArrowUp className="h-3 w-3" />
            </button>
            <button type="button" aria-label={`Move ${name} down`} disabled={i === order.length - 1} onClick={() => move(name, i + 1)} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30">
              <ArrowDown className="h-3 w-3" />
            </button>
            <button type="button" aria-label={`Move ${name} to the end`} title="To the end" disabled={i === order.length - 1} onClick={() => move(name, order.length - 1)} className="hidden rounded px-1 text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-30 group-hover:block">
              end
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
