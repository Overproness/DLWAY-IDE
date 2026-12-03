"use client";

import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  FORMULA_CATEGORIES,
  buildCall,
  searchFormulaFunctions,
  signatureOf,
  type FormulaArg,
  type FormulaCategory,
  type FormulaFunction,
} from "@/lib/formula/catalog";
import type { ColumnInfo } from "@/lib/formula/autocomplete";
import { aggregateContextFor, evalNode, parseExpression } from "@/components/studio/dashboard/calculatedFields";

interface FormulaBrowserProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  columns: ColumnInfo[];
  sampleRows?: Record<string, unknown>[];
  onInsert: (text: string) => void;
}

const KIND_HELP: Record<FormulaArg["kind"], string> = {
  column: "a column",
  any: "a column, a number or some text",
  number: "a number or a numeric column",
  text: "some text or a text column",
  condition: "a test such as [price] > 10",
};

function ArgField({ arg, value, columns, onChange }: { arg: FormulaArg; value: string; columns: ColumnInfo[]; onChange: (value: string) => void }) {
  const picker = (
    <select
      aria-label={`Column for ${arg.name}`}
      className="h-8 min-w-0 max-w-[11rem] rounded-md border border-input bg-background px-1.5 text-xs"
      value=""
      onChange={(e) => e.target.value && onChange(`[${e.target.value}]`)}
    >
      <option value="">{arg.kind === "column" ? "Choose a column" : "Pick column"}</option>
      {columns.map((c) => (
        <option key={c.name} value={c.name}>
          {c.name}
        </option>
      ))}
    </select>
  );
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2">
        <span className="text-xs font-medium">{arg.name}</span>
        <span className="text-[11px] text-muted-foreground">
          {arg.optional ? "optional, " : ""}
          {KIND_HELP[arg.kind]}
        </span>
      </div>
      {arg.hint && <span className="text-[11px] text-muted-foreground">{arg.hint}</span>}
      <div className="flex items-center gap-1.5">
        <Input
          aria-label={arg.name}
          value={value}
          spellCheck={false}
          placeholder={arg.kind === "column" ? "[Column]" : arg.kind === "text" ? '"text" or [Column]' : "[Column] or a value"}
          className="h-8 min-w-0 flex-1 font-mono text-xs"
          onChange={(e) => onChange(e.target.value)}
        />
        {picker}
      </div>
    </div>
  );
}

/** Excel-style function browser: search, pick a function, fill in its columns, then add it to the formula. */
export function FormulaBrowser({ open, onOpenChange, columns, sampleRows = [], onInsert }: FormulaBrowserProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<FormulaCategory | "all">("all");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [values, setValues] = useState<string[]>([]);

  const results = useMemo(() => searchFormulaFunctions(query, category), [query, category]);
  const selected: FormulaFunction | null = results.find((fn) => fn.name === selectedName) ?? results[0] ?? null;

  const select = (fn: FormulaFunction) => {
    setSelectedName(fn.name);
    setValues([]);
  };

  // Repeatable arguments (CONCAT(a, b, ...)) get one more box for every value so far.
  const argSlots = useMemo(() => {
    if (!selected) return [];
    const slots = [...selected.args];
    const last = slots[slots.length - 1];
    if (last?.repeat) {
      const filled = values.filter((v, i) => i >= slots.length - 1 && v.trim() !== "").length;
      for (let extra = 0; extra < filled + 1 && extra < 8; extra++) slots.push({ ...last, name: `${last.name.replace(/\d+$/, "")}${slots.length}` });
    }
    return slots;
  }, [selected, values]);

  const formula = selected ? buildCall(selected, values) : "";
  const hasWholeColumnCall = selected?.category === "column";
  const example = useMemo(() => {
    if (!selected || hasWholeColumnCall || sampleRows.length === 0 || /\(\s*\)$/.test(formula)) return null;
    try {
      const ast = parseExpression(formula);
      const ctx = aggregateContextFor(sampleRows);
      return sampleRows.slice(0, 3).map((row) => {
        const v = evalNode(ast, row, ctx);
        return v === null || v === undefined || v === "" ? "empty" : typeof v === "number" ? String(Number(v.toFixed(4))) : String(v);
      });
    } catch {
      return null;
    }
  }, [selected, hasWholeColumnCall, sampleRows, formula]);

  const requiredMissing = selected ? selected.args.some((arg, i) => !arg.optional && !arg.repeat && (values[i] ?? "").trim() === "") : false;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Formulas</DialogTitle>
          <DialogDescription>Find a function, choose the columns it works on, then add it to your formula.</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 gap-4 sm:grid-cols-[15rem_minmax(0,1fr)]" style={{ height: "min(26rem, 60vh)" }}>
          <div className="flex min-h-0 flex-col gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              <Input
                autoFocus
                aria-label="Search formulas"
                placeholder="Search, e.g. round or total"
                className="h-8 pl-7 text-xs"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                  e.preventDefault();
                  const index = Math.max(0, results.findIndex((fn) => fn.name === selected?.name));
                  const next = results[(index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length];
                  if (next) select(next);
                }}
              />
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Category">
              {[{ id: "all" as const, label: "All" }, ...FORMULA_CATEGORIES].map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={category === c.id}
                  onClick={() => setCategory(c.id)}
                  className={cn("rounded-full border px-2 py-0.5 text-[11px]", category === c.id ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground")}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <ul role="listbox" aria-label="Functions" className="min-h-0 flex-1 overflow-auto rounded-md border border-border p-1">
              {results.map((fn) => (
                <li key={fn.name} role="option" aria-selected={fn.name === selected?.name}>
                  <button
                    type="button"
                    onClick={() => select(fn)}
                    className={cn("flex w-full flex-col items-start rounded px-2 py-1.5 text-left", fn.name === selected?.name ? "bg-primary/10" : "hover:bg-muted")}
                  >
                    <span className={cn("font-mono text-xs", fn.name === selected?.name && "text-primary")}>{fn.name}</span>
                    <span className="line-clamp-1 text-[11px] text-muted-foreground">{fn.summary}</span>
                  </button>
                </li>
              ))}
              {results.length === 0 && <li className="px-2 py-3 text-xs text-muted-foreground">Nothing matches. Try another word, like &quot;round&quot; or &quot;join&quot;.</li>}
            </ul>
          </div>

          <div className="min-h-0 overflow-auto pr-1">
            {selected ? (
              <div className="flex flex-col gap-3">
                <div>
                  <div className="font-mono text-sm font-semibold">{signatureOf(selected)}</div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{selected.summary}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Example: <span className="font-mono text-foreground/80">{selected.example}</span>
                    {selected.exampleResult && <span>{`  (${selected.exampleResult})`}</span>}
                  </p>
                </div>

                <div className="flex flex-col gap-2.5">
                  {argSlots.map((arg, i) => (
                    <ArgField
                      key={`${selected.name}-${i}`}
                      arg={arg}
                      value={values[i] ?? ""}
                      columns={columns}
                      onChange={(next) =>
                        setValues((prev) => {
                          const copy = [...prev];
                          while (copy.length < i) copy.push("");
                          copy[i] = next;
                          return copy;
                        })
                      }
                    />
                  ))}
                </div>

                <div className="rounded-md border border-border bg-muted/40 px-2.5 py-2">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Will add</div>
                  <div className="mt-0.5 break-all font-mono text-xs">{formula}</div>
                  {example && (
                    <div className="mt-1 text-[11px] text-muted-foreground">
                      On sample rows: <span className="font-mono text-foreground/80">{example.join(", ")}</span>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Pick a function on the left.</p>
            )}
          </div>
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-[11px] text-muted-foreground">{requiredMissing ? "Fill in the arguments, or add it as it is and edit it in the box." : "Ready to add."}</span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!selected}
              onClick={() => {
                onInsert(formula);
                onOpenChange(false);
              }}
            >
              Add to formula
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
