// dashboard/WidgetSettings.tsx
// The settings of a visual that are about the page rather than the chart: whether it is drawn (always, hidden, or only while a parameter has a value or a number from the data passes a
// comparison), whether it is in the phone layout, which other chart types a viewer may switch it to, the visual that opens when a mark is pointed at, and how a matrix opens its rows.
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { restyleInWords } from "./qa/restyle";
import type { DashboardParameter, DashboardWidget, VisibilityCondition } from "./types";

interface WidgetSettingsProps {
  widget: DashboardWidget;
  parameters: DashboardParameter[];
  /** The other visuals of the page, for the tooltip visual and a download button's target. */
  others: { id: string; label: string }[];
  onChange: (patch: Partial<DashboardWidget>) => void;
}

const select = "h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-1";
const OPS: { id: VisibilityCondition["op"]; label: string }[] = [
  { id: "eq", label: "equals" },
  { id: "neq", label: "is not" },
  { id: "gt", label: "is above" },
  { id: "gte", label: "is at least" },
  { id: "lt", label: "is below" },
  { id: "lte", label: "is at most" },
  { id: "contains", label: "contains" },
  { id: "empty", label: "is empty" },
  { id: "not_empty", label: "is not empty" },
];
/** The chart types a viewer can be offered in place of the one a visual has. */
export const PERSONALIZE_CHOICES = ["column", "bar", "line", "stacked-column", "donut", "treemap", "table", "matrix"];

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-studio-border pt-3">
      <label className="mb-2 block text-[10px] uppercase tracking-wider text-muted-foreground">{title}</label>
      {children}
    </div>
  );
}

/** A visual restyled in words: "make it a line chart in green, sorted from the highest". Only style changes; what was not understood is said. */
function RestyleRow({ widget, onChange }: { widget: DashboardWidget; onChange: (patch: Partial<DashboardWidget>) => void }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const apply = () => {
    const result = restyleInWords(widget, text);
    if (result.applied.length > 0) onChange({ chartType: result.widget.chartType, marks: result.widget.marks, customPalette: result.widget.customPalette });
    setNote(result.applied.length > 0 ? `Done: ${result.applied.join("; ")}.${result.unresolved ? ` I did not know: ${result.unresolved}.` : ""}` : `I did not understand${text.trim() ? ` “${text.trim()}”` : ""}. Try: make it a line chart in green, sorted from the highest, with labels.`);
    if (result.applied.length > 0) setText("");
  };
  return (
    <Row title="Describe a change">
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); apply(); }}>
        <Input className="h-7 text-xs" aria-label="Describe a change" placeholder="a line chart in green with labels" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="h-7 shrink-0 rounded border border-studio-border px-2 text-xs hover:border-primary">Apply</button>
      </form>
      {note && <p className="mt-1 text-[10px] text-muted-foreground" role="status">{note}</p>}
    </Row>
  );
}

export function WidgetSettings({ widget, parameters, others, onChange }: WidgetSettingsProps) {
  const when = widget.visibleWhen;
  const kind = when?.kind ?? "always";
  const needsValue = when && when.op !== "empty" && when.op !== "not_empty";
  const chart = !["container", "textbox", "image", "shape", "webpage", "spacer", "download", "slicer", "button"].includes(widget.chartType);
  return (
    <div className="space-y-3 px-1 pb-4">
      <Row title="Accessibility">
        <textarea
          className="w-full rounded border border-studio-border bg-transparent px-2 py-1 text-xs"
          rows={2}
          aria-label="Alternative text"
          placeholder="What this shows, for a screen reader"
          value={widget.altText ?? ""}
          onChange={(e) => onChange({ altText: e.target.value === "" ? undefined : e.target.value })}
        />
        <label className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
          Reading order
          <input
            type="number"
            min={1}
            className="w-16 rounded border border-studio-border bg-transparent px-1.5 py-0.5 text-xs"
            aria-label="Reading order"
            placeholder="auto"
            value={widget.readingOrder ?? ""}
            onChange={(e) => onChange({ readingOrder: e.target.value === "" ? undefined : Math.max(1, Math.floor(Number(e.target.value))) })}
          />
        </label>
      </Row>

      <Row title="Visibility">
        <label className="mb-1.5 flex items-center gap-1.5 text-[11px]">
          <input type="checkbox" checked={!!widget.hidden} onChange={(e) => onChange({ hidden: e.target.checked || undefined })} /> Hidden (still on the page; the Layers list shows it again)
        </label>
        <select
          className={select}
          aria-label="Shown"
          value={kind}
          onChange={(e) => {
            const k = e.target.value;
            if (k === "always") onChange({ visibleWhen: undefined });
            else if (k === "parameter") onChange({ visibleWhen: { kind: "parameter", parameterId: parameters[0]?.id, op: "eq", value: "" } });
            else onChange({ visibleWhen: { kind: "measure", expression: "SUM([sales])", datasetId: widget.datasetId, op: "gt", value: 0 } });
          }}
        >
          <option value="always">Always</option>
          <option value="parameter" disabled={parameters.length === 0}>While a parameter …</option>
          <option value="measure">While a number from the data …</option>
        </select>
        {when && (
          <div className="mt-1.5 space-y-1.5">
            {when.kind === "parameter" ? (
              <select className={select} aria-label="Parameter" value={when.parameterId ?? ""} onChange={(e) => onChange({ visibleWhen: { ...when, parameterId: e.target.value } })}>
                {parameters.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            ) : (
              <Input className="h-7 font-mono text-xs" aria-label="Formula" value={when.expression ?? ""} onChange={(e) => onChange({ visibleWhen: { ...when, expression: e.target.value } })} />
            )}
            <div className="grid grid-cols-2 gap-1.5">
              <select className={select} aria-label="Comparison" value={when.op} onChange={(e) => onChange({ visibleWhen: { ...when, op: e.target.value as VisibilityCondition["op"] } })}>
                {OPS.map((o) => (
                  <option key={o.id} value={o.id}>{o.label}</option>
                ))}
              </select>
              {needsValue && <Input className="h-7 text-xs" aria-label="Value" value={when.value ?? ""} onChange={(e) => onChange({ visibleWhen: { ...when, value: e.target.value } })} />}
            </div>
          </div>
        )}
      </Row>

      <Row title="Phone">
        <label className="flex items-center gap-1.5 text-[11px]">
          <input type="checkbox" checked={!!widget.onPhone} onChange={(e) => onChange({ onPhone: e.target.checked || undefined })} /> Show in the phone layout
        </label>
      </Row>

      {chart && <RestyleRow widget={widget} onChange={onChange} />}

      {chart && (
        <>
          <Row title="Viewers may switch to">
            <div className="grid grid-cols-2 gap-x-2 gap-y-1">
              {PERSONALIZE_CHOICES.filter((t) => t !== widget.chartType).map((t) => (
                <label key={t} className="flex items-center gap-1.5 text-[11px]">
                  <input
                    type="checkbox"
                    checked={(widget.personalizeTypes ?? []).includes(t)}
                    onChange={(e) => {
                      const next = e.target.checked ? [...(widget.personalizeTypes ?? []), t] : (widget.personalizeTypes ?? []).filter((x) => x !== t);
                      onChange({ personalizeTypes: next.length ? next : undefined });
                    }}
                  />
                  {t}
                </label>
              ))}
            </div>
            <p className="mt-1 text-[9px] text-muted-foreground/60">Offered in reading view; the fields stay, and the choice is kept for the viewer only.</p>
          </Row>
          {others.length > 0 && (
            <Row title="Tooltip visual">
              <select className={select} aria-label="Tooltip visual" value={widget.tooltipWidgetId ?? ""} onChange={(e) => onChange({ tooltipWidgetId: e.target.value || undefined })}>
                <option value="">None (the text tooltip)</option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>{o.label}</option>
                ))}
              </select>
              <p className="mt-1 text-[9px] text-muted-foreground/60">Pointing at a mark opens this visual in a small window, filtered to that mark. Hide it on the page if it should only appear here.</p>
            </Row>
          )}
        </>
      )}

      {widget.chartType === "matrix" && widget.shelves.columns.filter((f) => f.type === "dimension").length > 1 && (
        <Row title="Rows">
          <select
            className={select}
            aria-label="Expand rows"
            value={widget.expandedRows === "all" ? "all" : (widget.expandedRows ?? []).length > 0 ? "some" : "none"}
            onChange={(e) => onChange({ expandedRows: e.target.value === "all" ? "all" : undefined })}
          >
            <option value="none">Collapsed: click a row&apos;s arrow to open it</option>
            <option value="some" disabled>Some opened</option>
            <option value="all">All opened one level down</option>
          </select>
        </Row>
      )}

      {(widget.chartType === "matrix" || widget.chartType === "treemap") && widget.shelves.columns.filter((f) => f.type === "dimension").length > 1 && (
        <Row title="Clicking a mark">
          <select className={select} aria-label="Drill mode" value={widget.drillMode ?? "drill"} onChange={(e) => onChange({ drillMode: e.target.value === "pick" ? "pick" : undefined })}>
            <option value="drill">Opens the level under it (drill mode)</option>
            <option value="pick">Picks it, like any other mark</option>
          </select>
          <p className="mt-1 text-[9px] text-muted-foreground/60">{widget.chartType === "matrix" ? "A row’s arrow opens the level under it either way." : "Use the path above the visual to go back up."}</p>
        </Row>
      )}

      {widget.chartType === "download" && others.length > 0 && (
        <Row title="Saves the data of">
          <select className={select} aria-label="Visual" value={widget.marks.downloadTarget ?? ""} onChange={(e) => onChange({ marks: { ...widget.marks, downloadTarget: e.target.value || undefined } })}>
            <option value="">Choose a visual…</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>{o.label}</option>
            ))}
          </select>
          <select className={`${select} mt-1.5`} aria-label="Data to save" value={widget.marks.downloadKind ?? "summarized"} onChange={(e) => onChange({ marks: { ...widget.marks, downloadKind: e.target.value as "summarized" | "underlying" } })}>
            <option value="summarized">The numbers it draws (up to 30,000 rows)</option>
            <option value="underlying">The rows behind it (up to 150,000 rows)</option>
          </select>
          <select className={`${select} mt-1.5`} aria-label="File type" value={widget.marks.downloadFormat ?? "csv"} onChange={(e) => onChange({ marks: { ...widget.marks, downloadFormat: e.target.value as "csv" | "xlsx" | "crosstab" } })}>
            <option value="csv">A CSV file</option>
            <option value="xlsx">An Excel workbook</option>
            <option value="crosstab">An Excel crosstab (a matrix with its rows and total)</option>
          </select>
        </Row>
      )}
    </div>
  );
}
