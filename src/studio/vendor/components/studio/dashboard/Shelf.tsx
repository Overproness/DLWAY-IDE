import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Layers, X, Zap } from "lucide-react";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import type { AggFn, DashboardParameter, Field, ShelfRole } from "./types";
import { ValueFormatEditor } from "./ValueFormatEditor";
import { AGG_LABELS, aggName, aggOptionsFor, defaultAggFor, ROWS_FIELD_ID, shelfItemId } from "./aggFns";
import { FieldGroupingEditor } from "./FieldGroupingEditor";
import { describeGrouping, isGrouped } from "./fieldGrouping";
import type { FieldGrouping } from "./types";
import type { CalculatedItem } from "./calculatedItems";

/** Small lightning-bolt affordance that lets a field pill bind to a list-kind parameter,
 *  so its underlying column can be swapped at view time (Tableau's "use as parameter"). */
function ParamBindButton({
  field,
  parameters,
  onChangeParam,
}: {
  field: Field;
  parameters: DashboardParameter[];
  onChangeParam: (fieldId: string, paramId: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  if (parameters.length === 0) return null;
  const bound = parameters.find((p) => p.id === field.paramId);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className={`p-0 leading-none ${bound ? "text-amber-400" : "text-muted-foreground/50 hover:text-muted-foreground"}`}
          title={bound ? `Bound to parameter "${bound.name}"` : "Bind to a parameter"}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
          }}
        >
          <Zap className="h-2.5 w-2.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-40 p-1" align="start">
        <button
          className={`w-full text-left px-2 py-1 text-[10px] rounded hover:bg-muted/50 transition-colors ${
            !field.paramId ? "text-primary font-semibold" : ""
          }`}
          onClick={() => {
            onChangeParam(shelfItemId(field), undefined);
            setOpen(false);
          }}
        >
          None (fixed field)
        </button>
        {parameters.map((p) => (
          <button
            key={p.id}
            className={`w-full text-left px-2 py-1 text-[10px] rounded hover:bg-muted/50 transition-colors ${
              field.paramId === p.id ? "text-primary font-semibold" : ""
            }`}
            onClick={() => {
              onChangeParam(shelfItemId(field), p.id);
              setOpen(false);
            }}
          >
            {p.name}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

// Field pills already on a shelf are draggable back out — carries the same
// "application/json" Field payload FieldList uses, plus this shelf's own
// role so the destination shelf can tell Dashboard.tsx to move (remove from
// here, add there) instead of just copying.
const ORIGIN_SHELF_MIME = "application/dlway-origin-shelf";

interface ShelfProps {
  label: string;
  shelfRole: ShelfRole;
  fields: Field[];
  onDrop: (field: Field, originShelf?: ShelfRole) => void;
  onRemove: (fieldId: string) => void;
  onChangeAgg?: (fieldId: string, agg: AggFn) => void;
  /** Sets how a value field's numbers are written; undefined puts the chart's automatic format back. */
  onChangeFormat?: (fieldId: string, format: ColumnFormatSpec | undefined) => void;
  /** Groups a dimension's values (dates by a part, numbers into bins, items by hand); undefined puts the field's own values back. */
  onChangeGrouping?: (fieldId: string, grouping: FieldGrouping | undefined) => void;
  /** Sets a dimension's calculated items (more members worked out from the others); undefined takes them away. */
  onChangeItems?: (fieldId: string, items: CalculatedItem[] | undefined) => void;
  /** Some of the values a field holds, for the items of a group to be picked from. */
  valuesOf?: (fieldId: string) => (string | number)[];
  acceptType?: "dimension" | "measure" | "any";
  /** Whether a value can be left as it is ("Don't summarize"). Off for a chart that shows one number, which has to summarize. */
  allowRaw?: boolean;
  /** List-kind parameters available for binding — omit/empty to hide the bind affordance entirely. */
  parameters?: DashboardParameter[];
  onChangeParam?: (fieldId: string, paramId: string | undefined) => void;
  /** A calculation typed on the shelf ("[Sales] * 2"): gives a sentence when it cannot be used, null when it was put on the shelf. */
  onAddCalculation?: (expression: string) => string | null;
}

function dragFieldOut(e: React.DragEvent, field: Field, shelfRole: ShelfRole) {
  e.dataTransfer.setData("application/json", JSON.stringify(field));
  e.dataTransfer.setData(ORIGIN_SHELF_MIME, shelfRole);
  e.dataTransfer.effectAllowed = "move";
}

/** A dimension on a shelf: its name, a way to bind it to a parameter, and (when the shelf offers it) a menu to group its values. */
function DimensionBadge({
  field,
  shelfRole,
  onRemove,
  parameters,
  onChangeParam,
  onChangeGrouping,
  onChangeItems,
  valuesOf,
}: {
  field: Field;
  shelfRole: ShelfRole;
  onRemove: (id: string) => void;
  parameters?: DashboardParameter[];
  onChangeParam?: (fieldId: string, paramId: string | undefined) => void;
  onChangeGrouping?: (id: string, grouping: FieldGrouping | undefined) => void;
  onChangeItems?: (id: string, items: CalculatedItem[] | undefined) => void;
  valuesOf?: (fieldId: string) => (string | number)[];
}) {
  const [open, setOpen] = useState(false);
  const grouped = isGrouped(field.grouping) || (field.calculatedItems?.length ?? 0) > 0;
  const name = parameters?.find((p) => p.id === field.paramId)?.name ?? field.name;
  const badge = (
    <Badge
      variant="outline"
      draggable
      onDragStart={(e) => dragFieldOut(e, field, shelfRole)}
      className="text-[10px] h-5 gap-1 cursor-grab active:cursor-grabbing bg-accent/10 border-accent/30 text-accent max-w-[10rem]"
      onClick={() => onChangeGrouping && !field.paramId && setOpen(true)}
    >
      <span className="truncate min-w-0" title={grouped ? `${name}, grouped ${describeGrouping(field.grouping)}` : name}>
        {name}
      </span>
      {grouped && <Layers aria-label="Grouped" className="h-2.5 w-2.5 shrink-0" />}
      {parameters && onChangeParam && <ParamBindButton field={field} parameters={parameters} onChangeParam={onChangeParam} />}
      <X
        className="h-2.5 w-2.5 cursor-pointer hover:text-destructive transition-colors"
        onClick={(e) => {
          e.stopPropagation();
          onRemove(field.id);
        }}
      />
    </Badge>
  );
  if (!onChangeGrouping || field.paramId) return badge;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{badge}</PopoverTrigger>
      <PopoverContent className="w-72 p-2" align="start">
        <FieldGroupingEditor
          value={field.grouping}
          values={valuesOf?.(field.id) ?? []}
          onChange={(next) => onChangeGrouping(field.id, next)}
          items={field.calculatedItems}
          onChangeItems={onChangeItems ? (next) => onChangeItems(field.id, next) : undefined}
        />
      </PopoverContent>
    </Popover>
  );
}

function AggBadge({
  field,
  shelfRole,
  onRemove,
  onChangeAgg,
  onChangeFormat,
  allowRaw,
  parameters,
  onChangeParam,
}: {
  field: Field;
  shelfRole: ShelfRole;
  onRemove: (id: string) => void;
  onChangeAgg?: (id: string, agg: AggFn) => void;
  onChangeFormat?: (id: string, format: ColumnFormatSpec | undefined) => void;
  allowRaw: boolean;
  parameters?: DashboardParameter[];
  onChangeParam?: (fieldId: string, paramId: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const agg = field.agg ?? "sum";
  // What this pill is on the shelf: the same column can be on it more than once (an average and a median), each copy changed on its own.
  const itemId = shelfItemId(field);
  const boundParam = parameters?.find((p) => p.id === field.paramId);
  // "Number of rows" and a formula measure have no function to pick (the row count is a count, a measure is worked out per bar) and read as
  // just their name.
  const isRows = field.id === ROWS_FIELD_ID || !!field.formulaMeasure;
  const label = boundParam ? boundParam.name : isRows ? field.name : field.booleanWords ? `${aggName(agg, field)} (${field.name})` : `${AGG_LABELS[agg]}(${field.name})`;
  const notSummarized = !isRows && !boundParam && agg === "none";
  const canPickAgg = !!onChangeAgg && !isRows;
  const hasMenu = canPickAgg || !!onChangeFormat;
  const formatted = !!field.format;

  const badge = (
    <Badge
      variant="outline"
      draggable
      onDragStart={(e) => dragFieldOut(e, field, shelfRole)}
      className={`text-[10px] h-5 gap-1 cursor-grab active:cursor-grabbing bg-primary/10 border-primary/30 text-primary max-w-[10rem]`}
      onClick={() => hasMenu && setOpen(true)}
    >
      <span className="truncate min-w-0" title={[label, notSummarized ? "not summarized: every value is shown as it is" : "", formatted ? "number format set" : ""].filter(Boolean).join(", ")}>{label}</span>
      {formatted && <span aria-label="Number format set" className="shrink-0 text-[9px] font-semibold leading-none">#</span>}
      {parameters && onChangeParam && (
        <ParamBindButton field={field} parameters={parameters} onChangeParam={onChangeParam} />
      )}
      <X
        className="h-2.5 w-2.5 cursor-pointer hover:text-destructive transition-colors"
        onClick={(e) => {
          e.stopPropagation();
          onRemove(itemId);
        }}
      />
    </Badge>
  );

  if (!hasMenu) return badge;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{badge}</PopoverTrigger>
      <PopoverContent className={onChangeFormat ? "w-64 p-1" : "w-40 p-1"} align="start">
        {canPickAgg &&
          aggOptionsFor(field)
            .filter((opt) => allowRaw || opt !== "none" || agg === "none")
            .map((opt) => (
            <button
              key={opt}
              className={`w-full text-left px-2 py-1 text-[10px] rounded hover:bg-muted/50 transition-colors ${
                agg === opt ? "text-primary font-semibold" : ""
              }`}
              onClick={() => {
                onChangeAgg!(itemId, opt);
                setOpen(false);
              }}
            >
              {aggName(opt, field)}
            </button>
          ))}
        {onChangeFormat && (
          <div className={canPickAgg ? "mt-1 border-t border-border/60 px-2 pb-2 pt-2" : "px-2 pb-2 pt-1"}>
            <p className="mb-1.5 text-[10px] font-semibold uppercase text-muted-foreground">Number format</p>
            <ValueFormatEditor value={field.format} onChange={(next) => onChangeFormat(itemId, next)} />
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function Shelf({
  label,
  shelfRole,
  fields,
  onDrop,
  onRemove,
  onChangeAgg,
  onChangeFormat,
  onChangeGrouping,
  onChangeItems,
  valuesOf,
  acceptType = "any",
  allowRaw = true,
  parameters,
  onChangeParam,
  onAddCalculation,
}: ShelfProps) {
  const [dragOver, setDragOver] = useState(false);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <div
      className={`flex items-center gap-2 px-3 py-1.5 min-h-[32px] transition-colors ${
        dragOver ? "bg-primary/10" : ""
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = e.dataTransfer.types.includes(ORIGIN_SHELF_MIME) ? "move" : "copy";
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        try {
          const field: Field = JSON.parse(e.dataTransfer.getData("application/json"));
          const originShelf = (e.dataTransfer.getData(ORIGIN_SHELF_MIME) || undefined) as ShelfRole | undefined;
          if (acceptType === "any" || field.type === acceptType) {
            onDrop(field, originShelf);
          } else if (acceptType === "measure" && field.type === "dimension") {
            // Any field can be a value, as in Power BI: a text, date or true/false field is COUNTED (Count of customerID, Count of Churn), and
            // can be switched to Count (distinct) from its badge.
            onDrop({ ...field, type: "measure", agg: defaultAggFor(field) }, originShelf);
          }
        } catch {}
      }}
    >
      <span className="text-[10px] font-semibold uppercase text-muted-foreground w-16 shrink-0">{label}</span>
      <div className="flex items-center gap-1.5 flex-wrap flex-1">
        {fields.map((f) =>
          f.type === "measure" ? (
            <AggBadge
              key={shelfItemId(f)}
              field={f}
              shelfRole={shelfRole}
              onRemove={onRemove}
              onChangeAgg={onChangeAgg}
              onChangeFormat={onChangeFormat}
              allowRaw={allowRaw}
              parameters={parameters}
              onChangeParam={onChangeParam}
            />
          ) : (
            <DimensionBadge
              key={f.id}
              field={f}
              shelfRole={shelfRole}
              onRemove={onRemove}
              parameters={parameters}
              onChangeParam={onChangeParam}
              onChangeGrouping={shelfRole === "columns" || shelfRole === "color" ? onChangeGrouping : undefined}
              onChangeItems={shelfRole === "columns" || shelfRole === "color" ? onChangeItems : undefined}
              valuesOf={valuesOf}
            />
          ),
        )}
        {onAddCalculation &&
          (typing ? (
            <span className="flex items-center gap-1">
              <input
                autoFocus
                aria-label={`Calculation for ${label}`}
                value={text}
                placeholder="[Sales] * 2"
                spellCheck={false}
                className="h-5 w-44 rounded border border-border bg-background px-1.5 font-mono text-[10px] outline-none focus:border-primary/60"
                onChange={(e) => {
                  setText(e.target.value);
                  setProblem(null);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") {
                    setTyping(false);
                    setText("");
                    setProblem(null);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const error = onAddCalculation(text);
                    if (error) setProblem(error);
                    else {
                      setTyping(false);
                      setText("");
                      setProblem(null);
                    }
                  }
                }}
                onBlur={() => !text && setTyping(false)}
              />
              {problem && <span className="text-[10px] text-destructive">{problem}</span>}
            </span>
          ) : (
            <button type="button" title="Type a calculation" aria-label={`Type a calculation on ${label}`} onClick={() => setTyping(true)} className="rounded px-1 font-mono text-[10px] text-muted-foreground/60 hover:bg-muted/50 hover:text-foreground">
              ƒx
            </button>
          ))}
        {fields.length === 0 && !typing && (
          <span className="text-[10px] text-muted-foreground/40 italic">
            {acceptType === "any" ? "Drop fields here" : acceptType === "measure" ? "Drop a measure here, or any field to count" : `Drop ${acceptType}s here`}
          </span>
        )}
      </div>
    </div>
  );
}
