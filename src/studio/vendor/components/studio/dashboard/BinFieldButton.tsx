// dashboard/BinFieldButton.tsx
// "New group → Bin" on a number field, as in Power BI: pick a size and get a field such as "tenure (bins)" whose values are 0–5, 6–11, 12–17 that
// can go on an axis or a legend. It is an ordinary calculated field (BIN([tenure], 6)), so it can be edited in the field list afterwards.
import { useMemo, useState } from "react";
import { Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { binLabelFor, sequenceKeys, type BinLabelStyle } from "@/lib/formula/binning";
import { toNumber } from "@/lib/formula/values";
import type { Field } from "./types";

interface BinFieldButtonProps {
  field: Field;
  sampleRows: Record<string, unknown>[];
  /** Makes the calculated dimension. `definition` is what was asked for, so a caller that keeps the bins on the dataset can save the bin itself and not just its formula. */
  onCreate: (name: string, expression: string, definition: { size: number; start: number | null; style: BinLabelStyle }) => void;
}

const STYLES: { value: BinLabelStyle; label: string }[] = [
  { value: "auto", label: "0–5 (or 0 to <6 for decimals)" },
  { value: "to", label: "0 to <6" },
  { value: "start", label: "0 (where it starts)" },
];

/** The formula for a bin: BIN([tenure], 6), with a start and a label style only when they differ from the defaults. */
export function binExpression(column: string, size: number, start: number | null, style: BinLabelStyle): string {
  const parts = [`[${column}]`, String(size)];
  if (start !== null || style !== "auto") parts.push(String(start ?? 0));
  if (style !== "auto") parts.push(`"${style}"`);
  return `BIN(${parts.join(", ")})`;
}

export function BinFieldButton({ field, sampleRows, onCreate }: BinFieldButtonProps) {
  const [open, setOpen] = useState(false);
  const [sizeText, setSizeText] = useState("10");
  const [startText, setStartText] = useState("");
  const [style, setStyle] = useState<BinLabelStyle>("auto");

  const size = Number(sizeText);
  const start = startText.trim() === "" ? null : Number(startText);
  const valid = Number.isFinite(size) && size > 0 && (start === null || Number.isFinite(start));

  // Worked out only while the popover is open: the Fields list has this button on every numeric field, and computing every field's
  // bins over every row on each render froze the Dashboard on a wide table (107 numeric fields after one-hot encoding).
  const preview = useMemo(() => {
    if (!open || !valid) return [];
    const values = sampleRows.map((row) => toNumber(row[field.id])).filter((v): v is number => v !== null);
    if (values.length === 0) return [];
    const labels = [...new Set(values.map((v) => binLabelFor(v, size, start ?? 0, style)).filter((l): l is string => l !== null))];
    const keys = sequenceKeys(labels);
    return keys ? labels.map((label, i) => ({ label, key: keys[i] })).sort((a, b) => a.key - b.key).map((entry) => entry.label) : labels;
  }, [open, valid, sampleRows, field.id, size, start, style]);

  const create = () => {
    if (!valid) return;
    // Bins start at 0 and run in steps of the size, in both directions, so negative values are covered without a start.
    onCreate(`${field.name} (bins)`, binExpression(field.name, size, start, style), { size, start, style });
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity shrink-0"
              aria-label={`Group ${field.name} into bins`}
              onClick={(e) => e.stopPropagation()}
            >
              <Layers className="h-3 w-3" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="right" className="text-[10px]">
          Group into bins
        </TooltipContent>
      </Tooltip>
      <PopoverContent className="w-64 space-y-2.5 p-3" align="start" onClick={(e) => e.stopPropagation()}>
        <div className="text-xs font-semibold">Group {field.name} into bins</div>
        <label className="block text-[11px] text-muted-foreground">
          Bin size
          <Input className="mt-1 h-7 text-xs" inputMode="decimal" value={sizeText} onChange={(e) => setSizeText(e.target.value)} aria-label="Bin size" />
        </label>
        <label className="block text-[11px] text-muted-foreground">
          First bin starts at <span className="text-muted-foreground/60">(optional)</span>
          <Input className="mt-1 h-7 text-xs" inputMode="decimal" placeholder="0" value={startText} onChange={(e) => setStartText(e.target.value)} aria-label="First bin starts at" />
        </label>
        <label className="block text-[11px] text-muted-foreground">
          Label
          <select className="mt-1 h-7 w-full rounded-md border border-input bg-background px-2 text-xs" value={style} onChange={(e) => setStyle(e.target.value as BinLabelStyle)} aria-label="Label style">
            {STYLES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div className="rounded border border-studio-border p-1.5 text-[10px] leading-snug text-muted-foreground" aria-live="polite">
          {valid ? (preview.length > 0 ? `${preview.slice(0, 6).join(", ")}${preview.length > 6 ? ", ..." : ""}` : "No numbers to group yet.") : "Enter a size above 0."}
        </div>
        <Button size="sm" className="h-7 w-full text-xs" disabled={!valid} onClick={create}>
          Create {field.name} (bins)
        </Button>
      </PopoverContent>
    </Popover>
  );
}
