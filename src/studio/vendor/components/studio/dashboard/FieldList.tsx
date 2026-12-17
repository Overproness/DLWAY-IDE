// dashboard/FieldList.tsx
import { memo, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { GripVertical, ArrowLeftRight, FunctionSquare, Plus } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { CalculatedField, Field } from "./types";
import { calculatedFieldColumnId } from "./calculatedFields";
import { CalculatedFieldEditor } from "./CalculatedFieldEditor";
import { BinFieldButton } from "./BinFieldButton";
import { GroupMembersButton } from "./GroupMembersButton";
import { ROWS_FIELD_ID } from "./aggFns";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger } from "@/components/ui/context-menu";
import { quickMeasuresForField } from "@/lib/formula/datasetMeasures";

interface FieldListProps {
  dimensions: Field[];
  measures: Field[];
  onDragStart: (field: Field) => void;
  onToggleType?: (field: Field) => void;
  calculatedFields?: CalculatedField[];
  sampleRows?: Record<string, unknown>[];
  onSaveCalculatedField?: (existing: CalculatedField | undefined, name: string, expression: string, resultType: "measure" | "dimension", scope?: "dashboard" | "dataset") => void;
  /** Measures can be kept on the dataset, for every dashboard. */
  canSaveOnDataset?: boolean;
  onDeleteCalculatedField?: (id: string) => void;
  /** Keeps a bin on the dataset (every dashboard and Profile see it). Returns false when it cannot (the name is taken), and the bin is then made on this dashboard only. */
  onSaveBinField?: (field: Field, name: string, definition: { size: number; start: number | null; style: "auto" | "range" | "to" | "start" }) => boolean;
  /** The ids of the fields no visual, filter or calculation of the dashboard uses; the list can leave them out. */
  unusedIds?: ReadonlySet<string>;
}

/** What a row calls, read when it is used: the Dashboard hands new functions on every render, and a row that took them as props
 *  would be drawn again each time. */
interface RowHandlers {
  onDragStart: (field: Field) => void;
  onToggleType?: (field: Field) => void;
  onSaveCalculatedField?: FieldListProps["onSaveCalculatedField"];
  onSaveBinField?: FieldListProps["onSaveBinField"];
}

const sameField = (a: Field, b: Field) =>
  a === b ||
  (a.id === b.id && a.name === b.name && a.type === b.type && a.calc === b.calc && a.agg === b.agg && a.formulaMeasure === b.formulaMeasure && (a.booleanWords ?? []).join("\u0000") === (b.booleanWords ?? []).join("\u0000"));
const sameRows = (a: Record<string, unknown>[], b: Record<string, unknown>[]) => a === b || (a.length === b.length && a[0] === b[0] && a[a.length - 1] === b[b.length - 1]);

interface FieldRowProps {
  field: Field;
  sampleRows: Record<string, unknown>[];
  handlers: { current: RowHandlers };
  canCalc: boolean;
  canToggle: boolean;
  canSaveOnDataset?: boolean;
}

/** One field that is a column of the dataset (not a calculation). Drawn again only when the field or the sample rows change: a wide table
 *  has a hundred or more of them, and drawing them all on every Dashboard render made every drag and drop slow. */
const FieldRow = memo(
  function FieldRow({ field, sampleRows, handlers, canCalc, canToggle, canSaveOnDataset }: FieldRowProps): ReactElement {
    const rawRow = (
      <div
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("application/json", JSON.stringify(field));
          e.dataTransfer.effectAllowed = "copy";
          handlers.current.onDragStart(field);
        }}
        className="group flex items-center gap-1.5 px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 rounded cursor-grab active:cursor-grabbing transition-colors"
      >
        <GripVertical className="h-3 w-3 opacity-30 shrink-0" />
        <div className={`h-2 w-2 rounded-sm shrink-0 ${field.type === "dimension" ? "bg-accent" : "bg-primary"}`} />
        <span className="truncate flex-1">{field.name}</span>
        {canCalc && field.type === "measure" && field.id !== ROWS_FIELD_ID && (
          <BinFieldButton
            field={field}
            sampleRows={sampleRows}
            onCreate={(name, expression, definition) => {
              const h = handlers.current;
              if (!h.onSaveBinField?.(field, name, definition)) h.onSaveCalculatedField?.(undefined, name, expression, "dimension");
            }}
          />
        )}
        {canCalc && field.type === "dimension" && (
          <GroupMembersButton field={field} sampleRows={sampleRows} onCreate={(name, expression) => handlers.current.onSaveCalculatedField?.(undefined, name, expression, "dimension")} />
        )}
        {canToggle && field.id !== ROWS_FIELD_ID && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity shrink-0"
                onClick={(e) => {
                  e.stopPropagation();
                  handlers.current.onToggleType?.(field);
                }}
              >
                <ArrowLeftRight className="h-3 w-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className="text-[10px]">
              Convert to {field.type === "dimension" ? "measure" : "dimension"}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    );
    // Right-click a field: New quick measure, written for you (percent of total, running total, difference from the previous row, rank, average per category).
    const quick = field.id !== ROWS_FIELD_ID && canCalc ? quickMeasuresForField(field) : [];
    if (quick.length === 0) return rawRow;
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>{rawRow}</ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <ContextMenuSub>
            <ContextMenuSubTrigger className="text-xs">New quick measure</ContextMenuSubTrigger>
            <ContextMenuSubContent className="w-56">
              {quick.map((q) => (
                <ContextMenuItem key={q.id} className="text-xs" onSelect={() => handlers.current.onSaveCalculatedField?.(undefined, q.name, q.expression, "measure", q.shape === "measure" && canSaveOnDataset ? "dataset" : "dashboard")}>
                  {q.label}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>
    );
  },
  (a, b) => sameField(a.field, b.field) && sameRows(a.sampleRows, b.sampleRows) && a.handlers === b.handlers && a.canCalc === b.canCalc && a.canToggle === b.canToggle && a.canSaveOnDataset === b.canSaveOnDataset,
);

export function FieldList({
  dimensions,
  measures,
  onDragStart,
  onToggleType,
  calculatedFields = [],
  sampleRows = [],
  onSaveCalculatedField,
  canSaveOnDataset,
  onDeleteCalculatedField,
  onSaveBinField,
  unusedIds,
}: FieldListProps) {
  const [hideUnused, setHideUnused] = useState(false);
  const handlers = useRef<RowHandlers>({ onDragStart, onToggleType, onSaveCalculatedField, onSaveBinField });
  useLayoutEffect(() => {
    handlers.current = { onDragStart, onToggleType, onSaveCalculatedField, onSaveBinField };
  });
  const canCreateCalc = !!onSaveCalculatedField;
  const unusedCount = unusedIds?.size ?? 0;
  if (hideUnused && unusedIds && unusedIds.size > 0) {
    dimensions = dimensions.filter((f) => !unusedIds.has(f.id));
    measures = measures.filter((f) => !unusedIds.has(f.id));
  }
  // "Number of rows" is the dashboard's own count, not a column a formula can read.
  const allFields = [...dimensions, ...measures].filter((f) => f.id !== ROWS_FIELD_ID);
  const findCalc = (field: Field): CalculatedField | undefined =>
    field.calc ? calculatedFields.find((cf) => calculatedFieldColumnId(cf.id) === field.id) : undefined;

  const renderField = (field: Field) => {
    const calc = findCalc(field);
    if (!calc)
      return (
        <FieldRow
          key={field.id}
          field={field}
          sampleRows={sampleRows}
          handlers={handlers}
          canCalc={!!onSaveCalculatedField}
          canToggle={!!onToggleType}
          canSaveOnDataset={canSaveOnDataset}
        />
      );
    const rawRow = (
      <div
        key={field.id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("application/json", JSON.stringify(field));
          e.dataTransfer.effectAllowed = "copy";
          onDragStart(field);
        }}
        className="group flex items-center gap-1.5 px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 rounded cursor-grab active:cursor-grabbing transition-colors"
      >
        <GripVertical className="h-3 w-3 opacity-30 shrink-0" />
        {calc ? (
          <FunctionSquare className="h-3 w-3 text-primary shrink-0" />
        ) : (
          <div className={`h-2 w-2 rounded-sm shrink-0 ${field.type === "dimension" ? "bg-accent" : "bg-primary"}`} />
        )}
        <span className="truncate flex-1">{field.name}</span>
        {onSaveCalculatedField && !calc && field.type === "measure" && field.id !== ROWS_FIELD_ID && (
          <BinFieldButton field={field} sampleRows={sampleRows} onCreate={(name, expression, definition) => { if (!onSaveBinField?.(field, name, definition)) onSaveCalculatedField(undefined, name, expression, "dimension"); }} />
        )}
        {onSaveCalculatedField && !calc && field.type === "dimension" && (
          <GroupMembersButton field={field} sampleRows={sampleRows} onCreate={(name, expression) => onSaveCalculatedField(undefined, name, expression, "dimension")} />
        )}
        {onToggleType && !calc && field.id !== ROWS_FIELD_ID && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity shrink-0"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleType(field);
                }}
              >
                <ArrowLeftRight className="h-3 w-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className="text-[10px]">
              Convert to {field.type === "dimension" ? "measure" : "dimension"}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    );

    // Right-click a field: New quick measure, written for you (percent of total, running total, difference from the previous row, rank, average per category).
    const quick = !calc && field.id !== ROWS_FIELD_ID && onSaveCalculatedField ? quickMeasuresForField(field) : [];
    const row =
      quick.length > 0 ? (
        <ContextMenu key={field.id}>
          <ContextMenuTrigger asChild>{rawRow}</ContextMenuTrigger>
          <ContextMenuContent className="w-52">
            <ContextMenuSub>
              <ContextMenuSubTrigger className="text-xs">New quick measure</ContextMenuSubTrigger>
              <ContextMenuSubContent className="w-56">
                {quick.map((q) => (
                  <ContextMenuItem key={q.id} className="text-xs" onSelect={() => onSaveCalculatedField!(undefined, q.name, q.expression, "measure", q.shape === "measure" && canSaveOnDataset ? "dataset" : "dashboard")}>
                    {q.label}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        rawRow
      );

    if (!calc || !onSaveCalculatedField) return row;

    return (
      <CalculatedFieldEditor
        key={field.id}
        trigger={<div onClick={(e) => e.stopPropagation()}>{row}</div>}
        existing={calc}
        availableFields={allFields.filter((f) => f.id !== field.id)}
        sampleRows={sampleRows}
        onSave={(name, expression, resultType, scope) => onSaveCalculatedField(calc, name, expression, resultType, scope)}
        onDelete={onDeleteCalculatedField ? () => onDeleteCalculatedField(calc.id) : undefined}
        canSaveOnDataset={canSaveOnDataset}
      />
    );
  };

  return (
    // No w-* or shrink-0 here — the animated wrapper in Dashboard.tsx owns sizing
    <aside className="h-full bg-studio-sidebar border-r border-studio-border flex flex-col">
      <div className="px-3 py-2 flex items-center justify-between border-b border-studio-border shrink-0">
        <span className="text-[11px] font-semibold uppercase text-muted-foreground tracking-wider">Data</span>
        {canCreateCalc && (
          <CalculatedFieldEditor
            trigger={
              <button
                className="text-muted-foreground hover:text-primary transition-colors"
                title="New calculated field"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            }
            availableFields={allFields}
            sampleRows={sampleRows}
            onSave={(name, expression, resultType, scope) => onSaveCalculatedField(undefined, name, expression, resultType, scope)}
            canSaveOnDataset={canSaveOnDataset}
          />
        )}
      </div>
      {unusedCount > 0 && (
        <label className="flex shrink-0 items-center gap-1.5 border-b border-studio-border px-3 py-1 text-[10px] text-muted-foreground" title="Leave out the fields that no visual, filter or calculation of this dashboard uses">
          <input type="checkbox" checked={hideUnused} onChange={(e) => setHideUnused(e.target.checked)} /> Hide {unusedCount} unused field{unusedCount === 1 ? "" : "s"}
        </label>
      )}
      <ScrollArea className="flex-1 p-2">
        <div className="mb-4">
          <div className="text-[10px] font-semibold uppercase text-muted-foreground/60 tracking-wider px-2 mb-2">
            Dimensions
          </div>
          {dimensions.map(renderField)}
        </div>
        <div>
          <div className="text-[10px] font-semibold uppercase text-muted-foreground/60 tracking-wider px-2 mb-2">
            Measures
          </div>
          {measures.map(renderField)}
        </div>
      </ScrollArea>
    </aside>
  );
}
