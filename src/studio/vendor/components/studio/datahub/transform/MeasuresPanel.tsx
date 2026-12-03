"use client";

// Left-rail "Measures" block of the Transform window: the measures saved on the dataset. A measure is a named formula that gives ONE number for whichever rows
// are in view (a rate, a count, a share), so it is not a step: it changes no rows. It is listed here with its value on the preview, and every dashboard built on
// the dataset sees it. A measure whose formula needs a column the dataset no longer has is shown as broken, with the reason.

import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { compileMeasures, evaluateMeasure, parseExpression } from "@/components/studio/dashboard/calculatedFields";
import { FormulaEditor } from "@/components/studio/formula/FormulaEditor";
import { QUICK_MEASURES, checkMeasure, createMeasureId, measuresAsFields, missingFor } from "@/lib/formula/datasetMeasures";
import { ValueFormatEditor } from "@/components/studio/dashboard/ValueFormatEditor";
import { formatCellValue, type ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import { HubButton } from "../ui/hub";

type Row = Record<string, unknown>;

const smallInput = "w-full min-w-0 rounded-md border border-border bg-background px-1.5 py-[3px] font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-primary/60";

const shown = (v: number | null, format?: ColumnFormatSpec): string => (v === null ? "–" : format ? formatCellValue(v, format) : Number.isInteger(v) ? v.toLocaleString() : String(Number(v.toPrecision(4))));

export function MeasuresPanel({ datasetId, columns, rows }: { datasetId: string; columns: string[]; rows: Row[] }) {
  const measures = useDatasetStore((s) => s.datasets[datasetId]?.measures);
  const setMeasures = useDatasetStore((s) => s.setMeasures);
  const list = useMemo(() => measures ?? [], [measures]);
  const [editing, setEditing] = useState<{ id?: string; name: string; expression: string; format?: ColumnFormatSpec } | null>(null);
  const [quick, setQuick] = useState("");

  const compiled = useMemo(() => compileMeasures(measuresAsFields(datasetId, list)), [datasetId, list]);
  const everyName = list.map((m) => m.name);
  const valueOf = (expression: string): number | null => {
    try {
      const ast = parseExpression(expression);
      return evaluateMeasure(ast, rows, compiled.byName, () => rows);
    } catch {
      return null;
    }
  };

  const check = editing ? checkMeasure(editing.name, editing.expression, columns, list, editing.id) : null;
  const columnTypes = useMemo(() => columns.map((name) => ({ name, type: "dimension" as const })), [columns]);
  // Every other measure can be named in this one's formula, like a column: [Total Customers].
  const otherMeasures = useMemo(() => list.filter((m) => m.id !== editing?.id), [list, editing?.id]);

  const save = async () => {
    if (!editing || !check?.ok) return;
    const name = editing.name.trim();
    const expression = editing.expression.trim();
    const format = editing.format;
    await setMeasures(datasetId, editing.id ? list.map((m) => (m.id === editing.id ? { ...m, name, expression, format } : m)) : [...list, { id: createMeasureId(), name, expression, ...(format ? { format } : {}) }]);
    setEditing(null);
  };

  const startQuick = (id: string) => {
    setQuick("");
    const q = QUICK_MEASURES.find((m) => m.id === id);
    if (!q) return;
    const numbers = columns.filter((c) => rows.some((r) => typeof r[c] === "number"));
    const fields = q.needs.map((need, i) => (need === "number" ? numbers[Math.min(i, numbers.length - 1)] : columns[0]) ?? "");
    const built = q.build(fields);
    setEditing({ name: built.name, expression: built.expression });
  };

  return (
    <div className="flex flex-col gap-1.5">
      {list.length === 0 && !editing && <span className="text-[11px] leading-normal text-muted-foreground">None yet. A measure gives one number for the rows in view, like a churn rate. Dashboards on this dataset can use it.</span>}
      {list.map((m) => {
        const missing = missingFor(m, columns, everyName);
        return (
          <div key={m.id} className="rounded-md border border-border px-2 py-1.5" aria-label={`Measure ${m.name}`}>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <button type="button" className="min-w-0 flex-1 basis-24 break-words text-left text-[11.5px] font-semibold hover:text-primary" onClick={() => setEditing({ id: m.id, name: m.name, expression: m.expression, format: m.format })} title="Edit">
                {m.name}
              </button>
              {missing.length === 0 && <span className="max-w-full break-all font-mono text-[11.5px] tabular-nums text-primary">{shown(valueOf(m.expression), m.format)}</span>}
              <button type="button" aria-label={`Remove ${m.name}`} className="text-muted-foreground hover:text-hub-danger" onClick={() => void setMeasures(datasetId, list.filter((x) => x.id !== m.id))}>
                <X className="h-3 w-3" />
              </button>
            </div>
            <div className="break-words font-mono text-[10px] text-muted-foreground [overflow-wrap:anywhere]" title={m.expression}>
              {m.expression}
            </div>
            {missing.length > 0 && <div className="break-words text-[10.5px] text-hub-danger">Broken: this dataset has no {missing.map((n) => `[${n}]`).join(", ")}.</div>}
          </div>
        );
      })}

      {editing ? (
        <div className="flex flex-col gap-1.5 rounded-md border border-primary/40 p-2">
          <input className={smallInput} placeholder="Measure name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label="Measure name" />
          <FormulaEditor value={editing.expression} onChange={(expression) => setEditing({ ...editing, expression })} columns={columnTypes} measures={otherMeasures} sampleRows={rows.slice(0, 3)} placeholder={'DIVIDE(COUNTIF([Churn] = "Yes"), COUNTROWS())'} rows={3} />
          <div className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Number format</span>
            <ValueFormatEditor value={editing.format} onChange={(format) => setEditing({ ...editing, format })} />
          </div>
          {check && !check.ok ? <span className="break-words text-[10.5px] text-hub-warn">{check.message}</span> : check?.ok ? <span className="break-words text-[10.5px] text-muted-foreground">On the preview rows: <span className="font-mono text-foreground">{shown(valueOf(editing.expression))}</span></span> : null}
          <div className="flex flex-wrap gap-1.5">
            <HubButton variant="solid" size="sm" disabled={!check?.ok} onClick={() => void save()}>
              Save measure
            </HubButton>
            <HubButton variant="ghost" size="sm" onClick={() => setEditing(null)}>
              Cancel
            </HubButton>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <HubButton variant="outline" size="sm" onClick={() => setEditing({ name: "", expression: "" })}>
            + Measure
          </HubButton>
          <select className="h-7 min-w-[8rem] flex-1 rounded-md border border-border bg-background px-1.5 text-[11px]" value={quick} onChange={(e) => startQuick(e.target.value)} aria-label="Start from a quick measure">
            <option value="">Quick measure…</option>
            {QUICK_MEASURES.map((q) => (
              <option key={q.id} value={q.id}>
                {q.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
