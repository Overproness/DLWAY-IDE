// dashboard/ValueFormatEditor.tsx
// How the numbers in a visual are written: percentage, currency, decimals, K / M / B. The same description the data grids use, so what is set here
// reads the same as a format set on a column. Shows an example as you change it.
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CURRENCY_SYMBOLS, formatCellValue, type ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";

type Kind = "auto" | "number" | "currency" | "percentage" | "scientific";

interface ValueFormatEditorProps {
  /** The format in force; undefined for the chart's automatic K / M / B. */
  value: ColumnFormatSpec | undefined;
  onChange: (next: ColumnFormatSpec | undefined) => void;
}

const KINDS: { value: Kind; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "number", label: "Number" },
  { value: "currency", label: "Currency" },
  { value: "percentage", label: "Percentage" },
  { value: "scientific", label: "Scientific" },
];

const UNITS: { value: NonNullable<ColumnFormatSpec["units"]>; label: string }[] = [
  { value: "auto", label: "Automatic (K, M, B)" },
  { value: "none", label: "None" },
  { value: "K", label: "Thousands (K)" },
  { value: "M", label: "Millions (M)" },
  { value: "B", label: "Billions (B)" },
];

const kindOf = (spec: ColumnFormatSpec | undefined): Kind => (spec && ["number", "currency", "percentage", "scientific"].includes(spec.kind) ? (spec.kind as Kind) : "auto");

/** A sample that shows what the format does: a rate for a percentage, a large amount for the others. */
function example(spec: ColumnFormatSpec): string {
  const value = spec.kind === "percentage" ? (spec.percentageStored === "percent" ? 24.67 : 0.2467) : spec.kind === "scientific" ? 12345.678 : 1234567.891;
  return formatCellValue(value, spec);
}

export function ValueFormatEditor({ value, onChange }: ValueFormatEditorProps) {
  const kind = kindOf(value);
  const set = (patch: Partial<ColumnFormatSpec>) => onChange({ ...(value ?? { kind: "number" }), ...patch } as ColumnFormatSpec);
  const changeKind = (next: Kind) => {
    if (next === "auto") return onChange(undefined);
    // Switching category keeps the settings that still apply, and drops the ones that do not (a symbol on a percentage).
    const keep: Partial<ColumnFormatSpec> = { thousandsSeparator: value?.thousandsSeparator, negativeStyle: value?.negativeStyle, prefix: value?.prefix, suffix: value?.suffix };
    const base: ColumnFormatSpec =
      next === "currency" ? { kind: next, currencySymbol: value?.currencySymbol ?? "$", currencyPosition: value?.currencyPosition, units: value?.units ?? "auto" }
      : next === "percentage" ? { kind: next, percentageStored: value?.percentageStored ?? "auto" }
      : next === "number" ? { kind: next, units: value?.units ?? "auto" }
      : { kind: next };
    onChange(Object.fromEntries(Object.entries({ ...keep, ...base }).filter(([, v]) => v !== undefined)) as unknown as ColumnFormatSpec);
  };

  return (
    <div className="space-y-2">
      <Select value={kind} onValueChange={(v) => changeKind(v as Kind)}>
        <SelectTrigger className="h-7 text-xs" aria-label="Number format">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {KINDS.map((k) => (
            <SelectItem key={k.value} value={k.value}>
              {k.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {value && kind !== "auto" && (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-1.5">
            <label className="text-[10px] text-muted-foreground">
              Decimals
              <Input
                className="mt-0.5 h-7 text-xs"
                type="number"
                min={0}
                max={10}
                placeholder="Auto"
                aria-label="Decimal places"
                value={value.decimalPlaces ?? ""}
                onChange={(e) => set({ decimalPlaces: e.target.value === "" ? undefined : Math.min(10, Math.max(0, Math.round(Number(e.target.value)))) })}
              />
            </label>
            {(kind === "number" || kind === "currency") && (
              <label className="text-[10px] text-muted-foreground">
                Units
                <Select value={value.units ?? "none"} onValueChange={(v) => set({ units: v as ColumnFormatSpec["units"] })}>
                  <SelectTrigger className="mt-0.5 h-7 text-xs" aria-label="Display units">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {UNITS.map((u) => (
                      <SelectItem key={u.value} value={u.value}>
                        {u.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            )}
          </div>

          {kind === "currency" && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-1.5">
              <label className="text-[10px] text-muted-foreground">
                Symbol
                <Input
                  className="mt-0.5 h-7 text-xs"
                  list="value-format-symbols"
                  aria-label="Currency symbol"
                  value={value.currencySymbol ?? "$"}
                  onChange={(e) => set({ currencySymbol: e.target.value })}
                />
                <datalist id="value-format-symbols">
                  {CURRENCY_SYMBOLS.map((c) => (
                    <option key={c.symbol} value={c.symbol}>
                      {c.label}
                    </option>
                  ))}
                </datalist>
              </label>
              <label className="text-[10px] text-muted-foreground">
                Position
                <Select value={value.currencyPosition ?? "before"} onValueChange={(v) => set({ currencyPosition: v as "before" | "after" })}>
                  <SelectTrigger className="mt-0.5 h-7 text-xs" aria-label="Symbol position">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="before">Before: $100</SelectItem>
                    <SelectItem value="after">After: 100 $</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
          )}

          {kind === "percentage" && (
            <label className="block text-[10px] text-muted-foreground">
              The values are
              <Select value={value.percentageStored ?? "auto"} onValueChange={(v) => set({ percentageStored: v as ColumnFormatSpec["percentageStored"] })}>
                <SelectTrigger className="mt-0.5 h-7 text-xs" aria-label="Percentage stored as">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Worked out from the numbers</SelectItem>
                  <SelectItem value="fraction">Fractions: 0.42 shows as 42%</SelectItem>
                  <SelectItem value="percent">Already percentages: 42 shows as 42%</SelectItem>
                </SelectContent>
              </Select>
            </label>
          )}

          <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-1.5">
            <label className="text-[10px] text-muted-foreground">
              Before
              <Input className="mt-0.5 h-7 text-xs" aria-label="Text before the number" value={value.prefix ?? ""} onChange={(e) => set({ prefix: e.target.value || undefined })} />
            </label>
            <label className="text-[10px] text-muted-foreground">
              After
              <Input className="mt-0.5 h-7 text-xs" aria-label="Text after the number" placeholder="e.g. months" value={value.suffix ?? ""} onChange={(e) => set({ suffix: e.target.value || undefined })} />
            </label>
          </div>

          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <input type="checkbox" checked={!!value.locale} onChange={(e) => set({ locale: e.target.checked ? "auto" : undefined })} />
            Follow each viewer&apos;s locale (separators)
          </label>

          <div className="break-words rounded border border-studio-border px-2 py-1 text-[10px] text-muted-foreground" aria-live="polite">
            Example: <span className="font-medium text-foreground">{example(value)}</span>
          </div>
        </>
      )}
    </div>
  );
}
