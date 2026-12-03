// dashboard/CalculatedFieldEditor.tsx
// Tableau-style "Create Calculated Field" popover — a name + formula bar with
// live validation/type-inference, plus a clickable list of available fields
// to insert bracket-references without typing field names by hand.
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { FunctionSquare, Trash2 } from "lucide-react";
import { FormulaEditor } from "@/components/studio/formula/FormulaEditor";
import type { CalculatedField, Field } from "./types";
import { inferResultType, isMeasureExpression, parseExpression } from "./calculatedFields";
import { QUICK_MEASURES, isDatasetMeasureFieldId } from "@/lib/formula/datasetMeasures";
import { setFieldDrag } from "@/lib/formula/dragFields";

/** Where a measure is kept. */
export type MeasureScope = "dashboard" | "dataset";

interface CalculatedFieldEditorProps {
  trigger: React.ReactNode;
  existing?: CalculatedField;
  availableFields: Field[];
  sampleRows: Record<string, unknown>[];
  onSave: (name: string, expression: string, resultType: "measure" | "dimension", scope: MeasureScope) => void;
  onDelete?: () => void;
  /** Whether a measure can be kept on the dataset, for every dashboard that uses it. */
  canSaveOnDataset?: boolean;
}

export function CalculatedFieldEditor({
  trigger,
  existing,
  availableFields,
  sampleRows,
  onSave,
  onDelete,
  canSaveOnDataset = false,
}: CalculatedFieldEditorProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(existing?.name ?? "");
  const [expression, setExpression] = useState(existing?.expression ?? "");
  const [resultTypeOverride, setResultTypeOverride] = useState<"measure" | "dimension" | null>(
    existing?.resultType ?? null,
  );

  // A measure that already lives on the dataset stays there; a new one is kept in this dashboard unless the person chooses the dataset.
  const savedOnDataset = !!existing && isDatasetMeasureFieldId(existing.id);
  const [scope, setScope] = useState<MeasureScope>(savedOnDataset ? "dataset" : "dashboard");
  const [quickPick, setQuickPick] = useState("");
  const [quickFields, setQuickFields] = useState<string[]>([]);

  // A measure (saved on the dataset or made here) is named in a formula like a column, so the editor suggests it and lists it as a measure.
  const fieldColumns = useMemo(() => availableFields.map((f) => ({ name: f.name, type: f.type, kind: f.formulaMeasure ? ("measure" as const) : ("column" as const) })), [availableFields]);
  const validation = expression.trim() ? inferResultType(expression, sampleRows) : null;
  // A formula built from whole-column functions is a measure: worked out for each bar, slice or card. One that reads each row is a column.
  const measureNames = useMemo(() => new Set(availableFields.filter((f) => f.formulaMeasure).map((f) => f.name)), [availableFields]);
  const kind = useMemo<"measure" | "column" | null>(() => {
    if (!expression.trim()) return null;
    try {
      return isMeasureExpression(parseExpression(expression), measureNames) ? "measure" : "column";
    } catch {
      return null;
    }
  }, [expression, measureNames]);
  const resultType = resultTypeOverride ?? (validation?.ok ? validation.resultType : "measure");
  const canSave = name.trim().length > 0 && expression.trim().length > 0 && (!validation || validation.ok);

  const insertField = (fieldName: string) => {
    setExpression((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}[${fieldName}]`);
  };

  const quick = QUICK_MEASURES.find((q) => q.id === quickPick);
  const numberFields = availableFields.filter((f) => f.type === "measure" && !f.formulaMeasure && !f.calc).map((f) => f.name);
  const anyFields = availableFields.filter((f) => !f.formulaMeasure && !f.calc).map((f) => f.name);
  const fieldsFor = (need: "number" | "any" | "text"): string[] => (need === "number" ? numberFields : anyFields);
  const chooseQuick = (id: string) => {
    setQuickPick(id);
    const q = QUICK_MEASURES.find((m) => m.id === id);
    setQuickFields(q ? q.needs.map((need, i) => fieldsFor(need).find((n) => !(i > 0 && n === fieldsFor(need)[0])) ?? "") : []);
  };
  const applyQuick = (fields: string[]) => {
    if (!quick || fields.some((f) => !f)) return;
    const built = quick.build(fields);
    setExpression(built.expression);
    if (!name.trim()) setName(built.name);
    setResultTypeOverride("measure");
  };

  const reset = () => {
    setScope(savedOnDataset ? "dataset" : "dashboard");
    setQuickPick("");
    setName(existing?.name ?? "");
    setExpression(existing?.expression ?? "");
    setResultTypeOverride(existing?.resultType ?? null);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) reset();
      }}
    >
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        className="w-80 max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-3 space-y-2.5"
        align="start"
        // The Formulas window opens from inside this popover. Clicking in it is not "outside".
        onInteractOutside={(e) => {
          if ((e.target as HTMLElement | null)?.closest('[role="dialog"]')) e.preventDefault();
        }}
      >
        <div className="flex items-center justify-between">
          <div className="text-xs font-semibold flex items-center gap-1.5">
            <FunctionSquare className="h-3.5 w-3.5 text-primary" />
            {existing ? "Edit Calculated Field" : "New Calculated Field"}
          </div>
          {existing && onDelete && (
            <button
              className="text-muted-foreground hover:text-destructive transition-colors"
              onClick={() => {
                onDelete();
                setOpen(false);
              }}
              title="Delete calculated field"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <Input
          className="h-7 text-xs"
          placeholder="Field name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {!existing && (
          <div className="space-y-1">
            <select
              className="h-7 w-full rounded-md border border-input bg-background px-2 text-xs"
              value={quickPick}
              onChange={(e) => chooseQuick(e.target.value)}
              aria-label="Start from a quick measure"
            >
              <option value="">Start from a quick measure…</option>
              {QUICK_MEASURES.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.label}
                </option>
              ))}
            </select>
            {quick && (
              <div className="space-y-1">
                <p className="text-[10px] leading-snug text-muted-foreground">{quick.summary}</p>
                {quick.needs.map((need, i) => (
                  <select
                    key={i}
                    className="h-6 w-full rounded-md border border-input bg-background px-2 text-[11px]"
                    value={quickFields[i] ?? ""}
                    onChange={(e) => {
                      const next = [...quickFields];
                      next[i] = e.target.value;
                      setQuickFields(next);
                      applyQuick(next);
                    }}
                    aria-label={`Field ${i + 1}`}
                  >
                    <option value="">Choose a field…</option>
                    {fieldsFor(need).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                ))}
                {quick.needs.length === 0 && (
                  <button className="text-[10px] text-primary hover:underline" onClick={() => applyQuick([])}>
                    Use it
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        <FormulaEditor
          value={expression}
          onChange={setExpression}
          columns={fieldColumns}
          sampleRows={sampleRows.slice(0, 3)}
          placeholder={'e.g. [Sales] - [Discount]\nor IF [Sales] > 5000 THEN "Outlier" ELSE "Normal" END'}
          rows={4}
        />
        {kind && validation?.ok && (
          <p className="text-[10px] leading-snug text-muted-foreground">
            {kind === "measure"
              ? "A measure: it is worked out for each bar, slice or card, so a rate stays a rate. Charts do not sum it again."
              : "A calculated column: one value per row, which a chart then sums or averages with the function you pick."}
          </p>
        )}
        {kind === "measure" && canSaveOnDataset && (
          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <span>Keep it:</span>
            {(["dashboard", "dataset"] as const).map((s) => (
              <button
                key={s}
                disabled={savedOnDataset && s === "dashboard"}
                className={`px-1.5 py-0.5 rounded border transition-colors disabled:opacity-40 ${scope === s ? "bg-primary/15 border-primary/40 text-primary" : "border-studio-border"}`}
                onClick={() => setScope(s)}
                title={s === "dataset" ? "Every dashboard that uses this dataset sees it, and it is listed in Transform" : "Only this dashboard has it"}
              >
                {s === "dashboard" ? "in this dashboard" : "on the dataset"}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <span>Result:</span>
          {(["measure", "dimension"] as const).map((rt) => (
            <button
              key={rt}
              className={`px-1.5 py-0.5 rounded border transition-colors ${
                resultType === rt ? "bg-primary/15 border-primary/40 text-primary" : "border-studio-border"
              }`}
              onClick={() => setResultTypeOverride(rt)}
            >
              {rt}
            </button>
          ))}
        </div>
        <div>
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground/70 mb-1">Insert field</div>
          <ScrollArea className="h-20 border border-studio-border rounded p-1">
            {availableFields.map((f) => (
              <button
                key={f.id}
                className="flex items-center gap-1.5 w-full text-left px-1.5 py-0.5 text-[10px] rounded hover:bg-muted/50 transition-colors cursor-grab"
                draggable
                title="Click to add, or drag into the formula"
                onDragStart={(e) => setFieldDrag(e.dataTransfer, [f.name])}
                onClick={() => insertField(f.name)}
              >
                <div className={`h-1.5 w-1.5 rounded-sm shrink-0 ${f.type === "dimension" ? "bg-accent" : "bg-primary"}`} />
                <span className="truncate">{f.name}</span>
              </button>
            ))}
            {availableFields.length === 0 && (
              <div className="text-[10px] text-muted-foreground/60 p-1.5">No fields loaded yet.</div>
            )}
          </ScrollArea>
        </div>
        <Button
          size="sm"
          className="h-7 w-full text-xs"
          disabled={!canSave}
          onClick={() => {
            onSave(name.trim(), expression.trim(), resultType, kind === "measure" && canSaveOnDataset ? scope : savedOnDataset ? "dataset" : "dashboard");
            setOpen(false);
          }}
        >
          Save
        </Button>
      </PopoverContent>
    </Popover>
  );
}
