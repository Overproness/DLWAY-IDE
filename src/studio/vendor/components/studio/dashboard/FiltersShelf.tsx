// dashboard/FiltersShelf.tsx
// Power BI / Tableau-style "Filters" wells: drop zones for this visual, this page, all pages and everywhere a dataset is used. Dropping a field creates a default condition
// scoped to that zone; clicking a chip opens a popover to set the condition (is one of, contains, starts with, a wildcard, blank, a relative date, a comparison with another
// field, a range, a Top N), where it applies (one visual, several, the page, every page, every visual of the dataset) and whether viewers may change it.
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Lock, X, Filter as FilterIcon } from "lucide-react";
import type { DashboardParameter, Field, FilterCondition, FilterOp, FilterScope, RelativeDate } from "./types";
import { getDistinctValues } from "./filterEngine";

export interface FilterVisual {
  id: string;
  label: string;
}

interface FiltersShelfProps {
  visualConditions: FilterCondition[];
  pageConditions: FilterCondition[];
  allPagesConditions: FilterCondition[];
  /** Filters that follow a dataset to every visual that reads it, on every page. */
  datasetConditions?: FilterCondition[];
  selectedWidgetId: string | null;
  /** The dataset the selected visual reads, for a filter that follows the dataset. */
  selectedDatasetId?: string | null;
  records: Record<string, unknown>[];
  measureFields: Field[];
  /** The dashboard's parameters: a Top N filter can take N from a number parameter. */
  parameters?: DashboardParameter[];
  /** The visuals of the page, for a filter that applies to several of them. */
  visuals?: FilterVisual[];
  /** In reading view a locked filter cannot be changed and a hidden one is not listed. */
  readingView?: boolean;
  onAdd: (scope: FilterScope, condition: Omit<FilterCondition, "id" | "scope">) => void;
  onUpdate: (id: string, updater: (c: FilterCondition) => FilterCondition) => void;
  onRemove: (id: string) => void;
  /** Moves a filter to another scope: where it lives changes with it. */
  onMove?: (id: string, scope: FilterScope, patch?: Partial<FilterCondition>) => void;
}

export const OP_LABELS: Record<FilterOp, string> = {
  in: "is one of",
  not_in: "is not",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  wildcard: "matches (* ?)",
  is_blank: "is blank",
  not_blank: "is not blank",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  between: "is between",
  date_range: "is in the date range",
  relative_date: "relative date",
  compare_field: "compared with a field",
  top_n: "top N",
};

const TEXT_OPS: FilterOp[] = ["in", "not_in", "contains", "starts_with", "ends_with", "wildcard", "is_blank", "not_blank", "relative_date", "compare_field", "top_n"];
const NUMBER_OPS: FilterOp[] = ["gt", "gte", "lt", "lte", "between", "compare_field", "top_n"];

const SCOPE_LABELS: Record<FilterScope, string> = {
  visual: "This visual",
  visuals: "Selected visuals",
  page: "This page",
  all_pages: "All pages",
  dataset: "Every visual of this dataset",
};

export function defaultOpFor(fieldType: "dimension" | "measure"): FilterOp {
  return fieldType === "measure" ? "gt" : "in";
}

const RELATIVE_DEFAULT: RelativeDate = { unit: "month", amount: 3, mode: "last" };

/** What a chip says about its condition. */
export function conditionSummary(condition: FilterCondition, parameterName?: string): string {
  const text = String(condition.values?.[0] ?? "");
  switch (condition.op) {
    case "in":
      return `${condition.values?.length ?? 0} selected`;
    case "not_in":
      return `excl. ${condition.values?.length ?? 0}`;
    case "contains":
    case "starts_with":
    case "ends_with":
    case "wildcard":
      return `${OP_LABELS[condition.op]} "${text}"`;
    case "is_blank":
    case "not_blank":
      return OP_LABELS[condition.op];
    case "between":
      return `${condition.numValue ?? 0} to ${condition.numValue2 ?? condition.numValue ?? 0}`;
    case "relative_date": {
      const r = condition.relative ?? RELATIVE_DEFAULT;
      if (r.mode === "this") return `this ${r.unit}`;
      if (r.mode === "to_date") return `${r.unit} to date`;
      return `${r.mode} ${r.amount} ${r.unit}${r.amount === 1 ? "" : "s"}`;
    }
    case "compare_field":
      return `${{ eq: "=", neq: "≠", gt: ">", gte: "≥", lt: "<", lte: "≤" }[condition.compareOp ?? "eq"]} ${condition.otherField ?? "…"}`;
    case "top_n":
      return `${condition.topNDirection === "bottom" ? "bottom" : "top"} ${parameterName ?? condition.topN ?? 10}${condition.topNOther ? ` + ${condition.topNOther}` : ""}`;
    default:
      return `${OP_LABELS[condition.op]} ${condition.numValue ?? 0}`;
  }
}

const select = "h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-1";

function FilterChip({
  condition,
  records,
  measureFields,
  parameters,
  visuals,
  readingView,
  onUpdate,
  onRemove,
  onMove,
}: {
  condition: FilterCondition;
  records: Record<string, unknown>[];
  measureFields: Field[];
  parameters: DashboardParameter[];
  visuals: FilterVisual[];
  readingView: boolean;
  onUpdate: (id: string, updater: (c: FilterCondition) => FilterCondition) => void;
  onRemove: (id: string) => void;
  onMove?: (id: string, scope: FilterScope, patch?: Partial<FilterCondition>) => void;
}) {
  const [open, setOpen] = useState(false);
  // Full-dataset scan (getDistinctValues) — memoized so it only re-runs when the bound dataset or the filtered field actually changes, not on every unrelated re-render of this chip.
  const distinct = useMemo(() => (condition.fieldType === "dimension" ? getDistinctValues(records, condition.field) : []), [condition.fieldType, condition.field, records]);
  const fieldNames = useMemo(() => Object.keys(records[0] ?? {}).filter((k) => k !== condition.field && !k.startsWith("__")), [records, condition.field]);
  const numberParameters = parameters.filter((p) => p.kind === "number");
  const locked = readingView && !!condition.locked;
  const set = (patch: Partial<FilterCondition>) => onUpdate(condition.id, (c) => ({ ...c, ...patch }));
  const summary = conditionSummary(condition, numberParameters.find((p) => p.id === condition.topNParamId)?.name);
  const ops = condition.fieldType === "dimension" ? TEXT_OPS : NUMBER_OPS;
  const relative = condition.relative ?? RELATIVE_DEFAULT;

  return (
    <Popover open={open && !locked} onOpenChange={(o) => setOpen(o && !locked)}>
      <PopoverTrigger asChild>
        <Badge variant="outline" className="text-[10px] h-6 gap-1 cursor-pointer bg-accent/10 border-accent/30 text-accent max-w-[11rem]">
          {condition.locked && <Lock className="h-2.5 w-2.5 shrink-0" aria-label="Locked" />}
          <span className="truncate min-w-0" title={`${condition.field}: ${summary}`}>
            {condition.field}: {summary}
          </span>
          {!locked && (
            <X
              className="h-2.5 w-2.5 cursor-pointer hover:text-destructive transition-colors shrink-0"
              onClick={(e) => {
                e.stopPropagation();
                onRemove(condition.id);
              }}
            />
          )}
        </Badge>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3 space-y-3" align="start">
        <div className="text-xs font-semibold">{condition.field}</div>

        <div className="flex flex-wrap gap-1">
          {ops.map((op) => (
            <Button
              key={op}
              size="sm"
              variant={condition.op === op ? "default" : "outline"}
              className="h-6 text-[10px] px-1.5"
              onClick={() => set({ op, ...(op === "relative_date" && !condition.relative ? { relative: RELATIVE_DEFAULT } : {}) })}
            >
              {OP_LABELS[op]}
            </Button>
          ))}
        </div>

        {(condition.op === "in" || condition.op === "not_in") && (
          <ScrollArea className="h-40 border border-studio-border rounded p-1">
            {distinct.map((v) => {
              const checked = condition.values?.some((x) => String(x) === String(v)) ?? false;
              return (
                <label key={String(v)} className="flex items-center gap-2 px-1 py-1 text-xs cursor-pointer">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(c) =>
                      onUpdate(condition.id, (cond) => {
                        const values = cond.values ?? [];
                        return { ...cond, values: c ? [...values, v] : values.filter((x) => String(x) !== String(v)) };
                      })
                    }
                  />
                  <span className="truncate">{String(v)}</span>
                </label>
              );
            })}
            {distinct.length === 0 && <div className="text-[10px] text-muted-foreground p-2">No values loaded yet.</div>}
          </ScrollArea>
        )}

        {(condition.op === "contains" || condition.op === "starts_with" || condition.op === "ends_with" || condition.op === "wildcard") && (
          <Input
            className="h-7 text-xs"
            placeholder={condition.op === "wildcard" ? "Pattern, e.g. Mac* or ?ast" : "Text to match…"}
            value={String(condition.values?.[0] ?? "")}
            onChange={(e) => set({ values: [e.target.value] })}
          />
        )}

        {(condition.op === "gt" || condition.op === "gte" || condition.op === "lt" || condition.op === "lte") && (
          <Input className="h-7 text-xs" type="number" value={condition.numValue ?? 0} onChange={(e) => set({ numValue: Number(e.target.value) })} />
        )}

        {condition.op === "between" && (
          <div className="grid grid-cols-2 gap-1.5">
            <Input className="h-7 text-xs" type="number" aria-label="From" value={condition.numValue ?? 0} onChange={(e) => set({ numValue: Number(e.target.value) })} />
            <Input className="h-7 text-xs" type="number" aria-label="To" value={condition.numValue2 ?? 0} onChange={(e) => set({ numValue2: Number(e.target.value) })} />
          </div>
        )}

        {condition.op === "relative_date" && (
          <div className="space-y-1.5">
            <select className={select} aria-label="Which period" value={relative.mode} onChange={(e) => set({ relative: { ...relative, mode: e.target.value as RelativeDate["mode"] } })}>
              <option value="last">Last N periods (before the current one)</option>
              <option value="this">This period</option>
              <option value="next">Next N periods</option>
              <option value="to_date">Period to date</option>
            </select>
            <div className="grid grid-cols-2 gap-1.5">
              {(relative.mode === "last" || relative.mode === "next") && (
                <Input className="h-7 text-xs" type="number" min={1} aria-label="How many" value={relative.amount} onChange={(e) => set({ relative: { ...relative, amount: Math.max(1, Math.round(Number(e.target.value)) || 1) } })} />
              )}
              <select className={select} aria-label="Unit" value={relative.unit} onChange={(e) => set({ relative: { ...relative, unit: e.target.value as RelativeDate["unit"] } })}>
                {(["day", "week", "month", "quarter", "year"] as const).map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
          </div>
        )}

        {condition.op === "compare_field" && (
          <div className="grid grid-cols-2 gap-1.5">
            <select className={select} aria-label="Comparison" value={condition.compareOp ?? "eq"} onChange={(e) => set({ compareOp: e.target.value as FilterCondition["compareOp"] })}>
              {([["eq", "equals"], ["neq", "differs from"], ["gt", "is above"], ["gte", "is at least"], ["lt", "is below"], ["lte", "is at most"]] as const).map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
            <select className={select} aria-label="Other field" value={condition.otherField ?? ""} onChange={(e) => set({ otherField: e.target.value || undefined })}>
              <option value="">Choose a field…</option>
              {fieldNames.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </div>
        )}

        {condition.op === "top_n" && (
          <div className="space-y-2">
            <select className={select} aria-label="Top or bottom" value={condition.topNDirection ?? "top"} onChange={(e) => set({ topNDirection: e.target.value === "bottom" ? "bottom" : undefined })}>
              <option value="top">The highest</option>
              <option value="bottom">The lowest</option>
            </select>
            <Input className="h-7 text-xs" type="number" min={1} value={condition.topN ?? 10} onChange={(e) => set({ topN: Number(e.target.value) })} />
            {numberParameters.length > 0 && (
              <select className={select} value={condition.topNParamId ?? ""} onChange={(e) => set({ topNParamId: e.target.value || undefined })}>
                <option value="">N is the number above</option>
                {numberParameters.map((p) => (
                  <option key={p.id} value={p.id}>N is parameter {p.name}</option>
                ))}
              </select>
            )}
            {measureFields.length > 0 && (
              <select className={select} value={condition.topNMeasure ?? measureFields[0]?.id} onChange={(e) => set({ topNMeasure: e.target.value })}>
                {measureFields.map((m) => (
                  <option key={m.id} value={m.id}>by {m.name}</option>
                ))}
              </select>
            )}
            <select className={select} aria-label="Rows tied at the cut-off" value={condition.topNTies ?? "data"} onChange={(e) => set({ topNTies: e.target.value === "name" || e.target.value === "all" ? e.target.value : undefined })}>
              <option value="data">Tied rows: keep the order of the data</option>
              <option value="name">Tied rows: order by name</option>
              <option value="all">Tied rows: keep them all (may show more than N)</option>
            </select>
            <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <input type="checkbox" checked={!!condition.topNFirst} onChange={(e) => set({ topNFirst: e.target.checked })} />
              Rank before the other filters narrow the data
            </label>
            <Input className="h-7 text-xs" placeholder="Add the rest as one row called… (e.g. Others)" value={condition.topNOther ?? ""} onChange={(e) => set({ topNOther: e.target.value || undefined })} />
          </div>
        )}

        {condition.op !== "top_n" && (
          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <input type="checkbox" checked={!!condition.context} onChange={(e) => set({ context: e.target.checked })} />
            Context filter (runs before a Top N that ranks first)
          </label>
        )}

        {onMove && (
          <div className="space-y-1.5 border-t border-studio-border pt-2">
            <label className="block text-[10px] text-muted-foreground">
              Applies to
              <select
                className={`${select} mt-0.5`}
                aria-label="Applies to"
                value={condition.scope}
                onChange={(e) => onMove(condition.id, e.target.value as FilterScope)}
              >
                {(Object.keys(SCOPE_LABELS) as FilterScope[]).map((s) => (
                  <option key={s} value={s}>{SCOPE_LABELS[s]}</option>
                ))}
              </select>
            </label>
            {condition.scope === "visuals" && (
              <div className="max-h-28 space-y-0.5 overflow-y-auto rounded border border-studio-border p-1.5">
                {visuals.map((v) => (
                  <label key={v.id} className="flex items-center gap-1.5 text-[11px]">
                    <input
                      type="checkbox"
                      checked={(condition.widgetIds ?? []).includes(v.id)}
                      onChange={(e) => set({ widgetIds: e.target.checked ? [...(condition.widgetIds ?? []), v.id] : (condition.widgetIds ?? []).filter((x) => x !== v.id) })}
                    />
                    <span className="truncate">{v.label}</span>
                  </label>
                ))}
                {visuals.length === 0 && <div className="text-[10px] text-muted-foreground/60">No visuals on this page.</div>}
              </div>
            )}
          </div>
        )}

        {!readingView && (
          <div className="space-y-1 border-t border-studio-border pt-2">
            <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <input type="checkbox" checked={!!condition.locked} onChange={(e) => set({ locked: e.target.checked || undefined })} />
              Locked: viewers cannot change or remove it
            </label>
            <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <input type="checkbox" checked={!!condition.hidden} onChange={(e) => set({ hidden: e.target.checked || undefined })} />
              Hidden: viewers do not see it (it still applies)
            </label>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function FilterZone({
  label,
  conditions,
  records,
  measureFields,
  parameters,
  visuals,
  readingView,
  onDropField,
  onUpdate,
  onRemove,
  onMove,
}: {
  label: string;
  conditions: FilterCondition[];
  records: Record<string, unknown>[];
  measureFields: Field[];
  parameters: DashboardParameter[];
  visuals: FilterVisual[];
  readingView: boolean;
  onDropField: (field: Field) => void;
  onUpdate: (id: string, updater: (c: FilterCondition) => FilterCondition) => void;
  onRemove: (id: string) => void;
  onMove?: (id: string, scope: FilterScope, patch?: Partial<FilterCondition>) => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  const shown = readingView ? conditions.filter((c) => !c.hidden) : conditions;
  return (
    <div
      className={`border-t border-studio-border px-3 py-2.5 transition-colors ${dragOver ? "bg-primary/10" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        try {
          const field: Field = JSON.parse(e.dataTransfer.getData("application/json"));
          onDropField(field);
        } catch {}
      }}
    >
      <div className="flex items-center gap-1 text-[10px] font-semibold uppercase text-muted-foreground tracking-wider mb-2">
        <FilterIcon className="h-2.5 w-2.5" /> {label}
      </div>
      <div className="flex flex-col items-start gap-1.5">
        {shown.map((c) => (
          <FilterChip key={c.id} condition={c} records={records} measureFields={measureFields} parameters={parameters} visuals={visuals} readingView={readingView} onUpdate={onUpdate} onRemove={onRemove} onMove={onMove} />
        ))}
        {shown.length === 0 && <span className="text-[10px] text-muted-foreground/40 italic">Drag a field here</span>}
      </div>
    </div>
  );
}

export function FiltersShelf({
  visualConditions,
  pageConditions,
  allPagesConditions,
  datasetConditions = [],
  selectedWidgetId,
  selectedDatasetId = null,
  records,
  measureFields,
  parameters = [],
  visuals = [],
  readingView = false,
  onAdd,
  onUpdate,
  onRemove,
  onMove,
}: FiltersShelfProps) {
  const common = { records, measureFields, parameters, visuals, readingView, onUpdate, onRemove, onMove };
  const base = (field: Field) => ({ field: field.name, fieldType: field.type, op: defaultOpFor(field.type), values: [] as (string | number)[] });
  return (
    <ScrollArea className="h-full">
      <div className="bg-studio-sidebar">
        <FilterZone label="This visual" conditions={visualConditions} {...common} onDropField={(field) => selectedWidgetId && onAdd("visual", { ...base(field), widgetId: selectedWidgetId })} />
        <FilterZone label="This page" conditions={pageConditions} {...common} onDropField={(field) => onAdd("page", base(field))} />
        <FilterZone label="All pages" conditions={allPagesConditions} {...common} onDropField={(field) => onAdd("all_pages", base(field))} />
        <FilterZone label="This dataset, everywhere" conditions={datasetConditions} {...common} onDropField={(field) => selectedDatasetId && onAdd("dataset", { ...base(field), datasetId: selectedDatasetId })} />
      </div>
    </ScrollArea>
  );
}
