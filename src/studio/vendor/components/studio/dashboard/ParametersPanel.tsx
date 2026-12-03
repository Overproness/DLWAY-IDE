// dashboard/ParametersPanel.tsx
// Tableau/Power BI-style Parameters pane: create named values — a number or whole number in a range, a list (typed in, or taken from a field), text, true/false, a date, a date and
// time, a set of members — adjust them with a live control, and use them: in chart titles via "{paramName}", in a formula by name ([Discount rate]), as the value of a reference
// line, as N of a Top N, or set by clicking a mark. A default can come from a calculation over a dataset.
import { useState } from "react";
import { SlidersHorizontal, Plus, X, Trash2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import type { DashboardParameter } from "./types";
import { ITEM_FORMATS, PARAMETER_KINDS, coerceParameterValue, dateToMillis, describeParameterValue, evaluateParameterDefault, itemFormatId, newParameter, withItemFormat, type ParameterKind } from "./parameters";

export interface ParameterFieldSource {
  datasetId: string;
  name: string;
  fields: string[];
}

interface ParametersPanelProps {
  parameters: DashboardParameter[];
  /** The visuals a mark can be clicked in to set a parameter. */
  visuals?: { id: string; label: string }[];
  /** The datasets and their fields, for a list taken from a field and a default taken from a calculation. */
  fieldSources?: ParameterFieldSource[];
  /** The rows of a dataset, to work a calculation out over. */
  recordsOf?: (datasetId: string) => readonly Record<string, unknown>[] | undefined;
  onCreate: (p: Omit<DashboardParameter, "id">) => void;
  onUpdate: (id: string, updater: (p: DashboardParameter) => DashboardParameter) => void;
  onDelete: (id: string) => void;
}

const select = "h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-2";
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isoDateTime = (ms: number) => new Date(ms).toISOString().slice(0, 16);

function NewParameterForm({ onCreate, onDone, fieldSources, recordsOf }: { onCreate: ParametersPanelProps["onCreate"]; onDone: () => void; fieldSources: ParameterFieldSource[]; recordsOf?: ParametersPanelProps["recordsOf"] }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ParameterKind>("number");
  const [min, setMin] = useState(0);
  const [max, setMax] = useState(100);
  const [step, setStep] = useState(1);
  const [integer, setInteger] = useState(false);
  const [listValues, setListValues] = useState("");
  const [fromField, setFromField] = useState(false);
  const [datasetId, setDatasetId] = useState(fieldSources[0]?.datasetId ?? "");
  const [field, setField] = useState("");
  const [text, setText] = useState("");
  const [members, setMembers] = useState("");
  const [fromCalc, setFromCalc] = useState(false);
  const [expression, setExpression] = useState("");

  const source = fieldSources.find((s) => s.datasetId === datasetId);
  const canCreate = name.trim().length > 0 && (kind !== "list" || fromField || listValues.trim() !== "") && (!fromField || kind !== "list" || !!field) && (!fromCalc || expression.trim() !== "");
  const canUseCalc = fieldSources.length > 0 && kind !== "set" && kind !== "list";

  const create = () => {
    const base: Partial<DashboardParameter> = {};
    if (kind === "number") Object.assign(base, { numberRange: { min, max, step: step || 1 }, integer: integer || undefined, currentValue: min });
    if (kind === "list") {
      if (fromField && field) {
        const raw = recordsOf?.(datasetId) ?? [];
        const values = [...new Set(raw.map((r) => String(r[field] ?? "")).filter((v) => v !== ""))].sort((a, b) => a.localeCompare(b));
        Object.assign(base, { listFromField: { datasetId, field }, listValues: values });
      } else Object.assign(base, { listValues: listValues.split(",").map((v) => v.trim()).filter(Boolean) });
    }
    if (kind === "text") base.currentValue = text;
    if (kind === "set") base.members = members.split(",").map((v) => v.trim()).filter(Boolean);
    if (fromCalc && canUseCalc) base.defaultExpression = { datasetId, expression: expression.trim() };
    let created = newParameter(kind, name, base);
    if (created.defaultExpression) {
      const value = evaluateParameterDefault({ ...created, id: "new" }, recordsOf?.(created.defaultExpression.datasetId) ?? []);
      if (value !== null) created = { ...created, currentValue: value };
    }
    onCreate(created);
    onDone();
  };

  return (
    <div className="space-y-2 border-t border-studio-border pt-2 mt-2">
      <Input className="h-7 text-xs" placeholder="Parameter name" value={name} onChange={(e) => setName(e.target.value)} />
      <select className={select} aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as ParameterKind)}>
        {PARAMETER_KINDS.map((k) => (
          <option key={k.id} value={k.id}>{k.label}: {k.hint}</option>
        ))}
      </select>
      {kind === "number" && (
        <>
          <div className="grid grid-cols-3 gap-1.5">
            <Input className="h-7 text-xs" type="number" placeholder="Min" value={min} onChange={(e) => setMin(Number(e.target.value))} />
            <Input className="h-7 text-xs" type="number" placeholder="Max" value={max} onChange={(e) => setMax(Number(e.target.value))} />
            <Input className="h-7 text-xs" type="number" placeholder="Step" value={step} onChange={(e) => setStep(Number(e.target.value))} />
          </div>
          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <input type="checkbox" checked={integer} onChange={(e) => setInteger(e.target.checked)} /> Whole numbers only
          </label>
        </>
      )}
      {kind === "list" && (
        <>
          {fieldSources.length > 0 && (
            <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <input type="checkbox" checked={fromField} onChange={(e) => setFromField(e.target.checked)} /> Take the values from a field (refreshed with the data)
            </label>
          )}
          {fromField ? (
            <div className="grid grid-cols-2 gap-1.5">
              <select className={select} aria-label="Dataset" value={datasetId} onChange={(e) => { setDatasetId(e.target.value); setField(""); }}>
                {fieldSources.map((s) => (
                  <option key={s.datasetId} value={s.datasetId}>{s.name}</option>
                ))}
              </select>
              <select className={select} aria-label="Field" value={field} onChange={(e) => setField(e.target.value)}>
                <option value="">Field…</option>
                {(source?.fields ?? []).map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            </div>
          ) : (
            <Input className="h-7 text-xs" placeholder="Comma-separated values" value={listValues} onChange={(e) => setListValues(e.target.value)} />
          )}
        </>
      )}
      {kind === "text" && <Input className="h-7 text-xs" placeholder="Starting text" value={text} onChange={(e) => setText(e.target.value)} />}
      {kind === "set" && <Input className="h-7 text-xs" placeholder="Starting members, comma-separated (optional)" value={members} onChange={(e) => setMembers(e.target.value)} />}
      {canUseCalc && (
        <>
          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <input type="checkbox" checked={fromCalc} onChange={(e) => setFromCalc(e.target.checked)} /> Start from a calculation over a dataset
          </label>
          {fromCalc && (
            <div className="space-y-1.5">
              <select className={select} aria-label="Calculate over" value={datasetId} onChange={(e) => setDatasetId(e.target.value)}>
                {fieldSources.map((s) => (
                  <option key={s.datasetId} value={s.datasetId}>{s.name}</option>
                ))}
              </select>
              <Input className="h-7 text-xs font-mono" placeholder="e.g. AVERAGE([sales]) or MAX([order_date])" value={expression} onChange={(e) => setExpression(e.target.value)} />
            </div>
          )}
        </>
      )}
      <Button size="sm" className="h-7 w-full text-xs" disabled={!canCreate} onClick={create}>
        Create
      </Button>
    </div>
  );
}

/** The live control of a parameter. */
function ParameterControl({ p, onUpdate }: { p: DashboardParameter; onUpdate: ParametersPanelProps["onUpdate"] }) {
  const set = (value: number | string) => onUpdate(p.id, (prev) => ({ ...prev, currentValue: coerceParameterValue(prev, value) }));
  if (p.kind === "number" && p.numberRange) {
    return <Slider value={[Number(p.currentValue)]} min={p.numberRange.min} max={p.numberRange.max} step={p.integer ? Math.max(1, Math.round(p.numberRange.step)) : p.numberRange.step} onValueChange={([v]) => set(v)} />;
  }
  if (p.kind === "boolean") {
    return (
      <label className="flex items-center gap-1.5 text-xs">
        <input type="checkbox" checked={!!Number(p.currentValue)} onChange={(e) => set(e.target.checked ? 1 : 0)} /> {Number(p.currentValue) ? "Yes" : "No"}
      </label>
    );
  }
  if (p.kind === "date" || p.kind === "datetime") {
    return (
      <Input
        className="h-7 text-xs"
        type={p.kind === "date" ? "date" : "datetime-local"}
        aria-label={p.name}
        value={p.kind === "date" ? isoDate(Number(p.currentValue)) : isoDateTime(Number(p.currentValue))}
        onChange={(e) => { const ms = dateToMillis(e.target.value); if (ms !== null) set(ms); }}
      />
    );
  }
  if (p.kind === "text") return <Input className="h-7 text-xs" aria-label={p.name} value={String(p.currentValue)} onChange={(e) => set(e.target.value)} />;
  if (p.kind === "set") {
    return (
      <div className="flex flex-wrap items-center gap-1">
        {(p.members ?? []).map((m) => (
          <span key={m} className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
            {m}
            <button aria-label={`Remove ${m}`} onClick={() => onUpdate(p.id, (prev) => ({ ...prev, members: (prev.members ?? []).filter((x) => x !== m) }))}><X className="h-2.5 w-2.5" /></button>
          </span>
        ))}
        {(p.members ?? []).length === 0 && <span className="text-[10px] text-muted-foreground/60">Empty: click marks to fill it</span>}
        <input
          className="h-6 w-24 rounded border border-studio-border bg-studio-bg px-1 text-[10px]"
          placeholder="Add member"
          aria-label={`Add a member to ${p.name}`}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const value = e.currentTarget.value.trim();
            if (value) onUpdate(p.id, (prev) => ({ ...prev, members: (prev.members ?? []).includes(value) ? prev.members : [...(prev.members ?? []), value] }));
            e.currentTarget.value = "";
          }}
        />
      </div>
    );
  }
  return (
    <select className={select} value={String(p.currentValue)} onChange={(e) => set(e.target.value)}>
      {(p.listValues ?? []).map((v) => (
        <option key={v} value={v}>{v}</option>
      ))}
    </select>
  );
}

export function ParametersPanel({ parameters, visuals = [], fieldSources = [], recordsOf, onCreate, onUpdate, onDelete }: ParametersPanelProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ToolButton icon={SlidersHorizontal} label="Parameters" hint="Values a viewer can change: numbers, lists, dates" showLabel />
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3 space-y-3" align="end">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Parameters</div>
        <ScrollArea className="max-h-72">
          <div className="space-y-3">
            {parameters.map((p) => (
              <div key={p.id} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium">{p.name}</span>
                  <div className="flex items-center gap-2">
                    <span className="max-w-[9rem] truncate text-[10px] text-primary" title={describeParameterValue(p)}>{describeParameterValue(p)}</span>
                    {p.defaultExpression && (
                      <button
                        aria-label={`Reset ${p.name} to its calculated default`}
                        title={`Reset: ${p.defaultExpression.expression}`}
                        className="text-muted-foreground hover:text-primary transition-colors"
                        onClick={() => onUpdate(p.id, (prev) => { const v = evaluateParameterDefault(prev, recordsOf?.(prev.defaultExpression!.datasetId) ?? []); return v === null ? prev : { ...prev, currentValue: v }; })}
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    )}
                    <button className="text-muted-foreground hover:text-destructive transition-colors" onClick={() => onDelete(p.id)}>
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                <ParameterControl p={p} onUpdate={onUpdate} />
                {p.kind === "list" && (p.listValues ?? []).length > 0 && (
                  <details className="text-[10px] text-muted-foreground">
                    <summary className="cursor-pointer">Number format for each item</summary>
                    <div className="mt-1 space-y-1">
                      {(p.listValues ?? []).map((item) => (
                        <label key={item} className="flex items-center justify-between gap-2">
                          <span className="truncate">{item}</span>
                          <select className={`${select} w-40`} aria-label={`Format of ${item}`} value={itemFormatId(p, item)} onChange={(e) => onUpdate(p.id, (prev) => withItemFormat(prev, item, e.target.value))}>
                            {ITEM_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                            {itemFormatId(p, item) === "custom" && <option value="custom">Custom</option>}
                          </select>
                        </label>
                      ))}
                      <p className="text-muted-foreground/60">A visual whose measure this list swaps shows the pick in the item’s format.</p>
                    </div>
                  </details>
                )}
                {visuals.length > 0 && (
                  <label className="block text-[10px] text-muted-foreground">
                    Set by clicking a mark in
                    <select
                      className={`${select} mt-0.5`}
                      aria-label={`Set ${p.name} by clicking a mark`}
                      value={p.setByMarkIn ?? ""}
                      onChange={(e) => onUpdate(p.id, (prev) => ({ ...prev, setByMarkIn: e.target.value || undefined }))}
                    >
                      <option value="">(no visual)</option>
                      {visuals.map((v) => (
                        <option key={v.id} value={v.id}>{v.label}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            ))}
            {parameters.length === 0 && !creating && (
              <div className="text-[10px] text-muted-foreground p-2 text-center">
                No parameters yet, create one below, then use {"{name}"} in a chart title or [name] in a formula.
              </div>
            )}
          </div>
        </ScrollArea>
        {creating ? (
          <div className="relative">
            <button className="absolute -top-1 right-0 text-muted-foreground hover:text-foreground" onClick={() => setCreating(false)}>
              <X className="h-3.5 w-3.5" />
            </button>
            <NewParameterForm onCreate={onCreate} onDone={() => setCreating(false)} fieldSources={fieldSources} recordsOf={recordsOf} />
          </div>
        ) : (
          <Button size="sm" variant="outline" className="h-7 w-full text-xs gap-1" onClick={() => setCreating(true)}>
            <Plus className="h-3.5 w-3.5" /> New parameter
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
