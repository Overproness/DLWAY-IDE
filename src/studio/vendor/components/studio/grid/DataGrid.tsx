"use client";

import { Fragment, useCallback, useId, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { TableIcon } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger } from "@/components/ui/context-menu";
import { useDataWindow } from "./useDataWindow";
import { computeScrollScale } from "./scrollMapping";
import { writeClipboard } from "./clipboard";
import { hasHiddenWhitespace, whitespaceSegments } from "./whitespace";
import {
  MAX_COPY_CELLS,
  NAV_KEYS,
  cellText,
  clampSelection,
  describeRange,
  inRange,
  navigate,
  parseClipboardText,
  rangeOf,
  rangeSize,
  selectAll,
  selectCell,
  selectColumn,
  selectRow,
  selectionStats,
  toClipboardText,
  type GridRange,
  type GridSelection,
  type NavKey,
} from "./selection";
import type { CellValue, GridColumn, GridColumnQuality, GridDataSource, GridMenuItem, GridMenuTarget } from "./types";
import { cellDisplay, formatCellStyled, type ColumnFormatSpec } from "../../../lib/ml/preprocessing/columnFormat";
import { gridShortcut, type GridShortcut } from "./special";
import { toNumber } from "../../../lib/formula/values";
import { FIELD_DRAG_TYPE } from "../../../lib/formula/dragFields";

const ROW_HEIGHT = 28;
const DEFAULT_COLUMN_WIDTH = 140;
const INDEX_COLUMN_WIDTH = 44;
/** How wide a strip along a scrolling edge is taken to be the scrollbar, in pixels: a press there is not a press on empty space. */
const SCROLLBAR_ALLOWANCE = 16;
const SCROLL_HEIGHT_CAP_PX = 15_000_000;
/** The sticky header's height: rows scrolled into view are kept clear of it. */
const HEADER_HEIGHT = 34;
/** The room the distribution chart takes under a column's name. */
const DISTRIBUTION_HEIGHT = 30;
const MIN_COLUMN_WIDTH = 60;
const MAX_COLUMN_WIDTH = 600;
/** Cells a selection can hold and still have its statistics worked out. */
const STATS_CELL_LIMIT = 100_000;
/** Cells one Delete or paste will change. */
const MAX_EDIT_CELLS = 5_000;
/** Rows fetched per request while copying. */
const COPY_CHUNK = 500;
/** An opaque tint (a pinned cell sits over the scrolling ones, so a see-through highlight would show them). */
const SELECTED_BG = "bg-[color-mix(in_oklab,var(--color-background)_88%,var(--color-primary))]";

export interface DataGridProps {
  source: GridDataSource;
  /** Rendered inline in each column header, next to the label — e.g. TypeBadgeDropdown /
   *  ColumnHeaderDropdown when this grid is adopted by a store-aware surface. The grid itself
   *  never imports a store, keeping it usable from Data Hub, PrepFlow, and the Transform window. */
  columnMenu?: (column: GridColumn) => ReactNode;
  /** Rendered at the start of each column header, before the label — the column's type icon, say. */
  columnLead?: (column: GridColumn) => ReactNode;
  /** The column whose name is being edited in place, if any. Double-clicking a label calls onRenameStart; the edit ends with the new
   *  name, or null when cancelled. Leave all three out and the labels are plain text. */
  renamingKey?: string | null;
  onRenameStart?: (key: string) => void;
  onRenameEnd?: (key: string, next: string | null) => void;
  /** Makes cells editable: double-click one, type, Enter (moves down) or Tab (moves right), Esc cancels. Called with the grid row, the column's
   *  key and the text typed. Return null when it was taken, or a message saying why not (it is shown at the cell and the box stays open). */
  onCellEdit?: (row: number, columnKey: string, text: string) => string | null;
  /** Cells to mark as edited by hand, as `${row}:${columnKey}`, with the text that shows when the mark is hovered (what the cell held before). */
  editedCells?: ReadonlyMap<string, string>;
  /** Cells that have a note or comments, by "row:columnKey", with the text to show when the mark is pointed at. */
  cellNotes?: ReadonlyMap<string, string>;
  /** Items a surface adds to the right-click menu, below the grid's own Copy items. `target` says what was clicked; a right-click on a cell outside the
   *  selection selects it first. */
  contextMenu?: (target: GridMenuTarget) => GridMenuItem[];
  rowHeight?: number;
  className?: string;
  emptyMessage?: string;
  /** Draws the whitespace that is easy to miss (a space at the end, two in a row, a tab, a line break) as marks, for cleaning text. */
  showWhitespace?: boolean;
  /** Draws a thin bar under each column's name that shows how much of it is filled, from `GridColumn.quality`. */
  showQuality?: boolean;
  /** Draws each column's `GridColumn.distribution` as a small chart under its name. */
  showDistribution?: boolean;
  /** A column header was dragged to a new place: the column's key and where it should end up among `source.columns`. Without it headers cannot be dragged. */
  onColumnMove?: (key: string, toIndex: number) => void;
  /** Delete was pressed on cells: empty them. Return null when it was done, or a message saying why not. */
  onClearCells?: (cells: { row: number; columnKey: string }[]) => string | null;
  /** A block copied from a spreadsheet was pasted at a cell: the top-left cell it lands on, and the rows of cells. Return null when done, or a message. */
  onPasteBlock?: (at: { row: number; columnKey: string }, cells: string[][]) => string | null;
  /** The columns selected now (by clicking their headers, Ctrl-click to add, or the columns of the cells selected), in the order drawn. */
  onColumnsSelected?: (keys: string[]) => void;
  /** A key the grid does not act on itself but a spreadsheet user expects to do something: Ctrl+Shift+L (filter), Alt+= (sum of the column) and F4 (the last step again). `columnKey` is the column of the focused cell. */
  onShortcut?: (shortcut: GridShortcut, columnKey: string | null) => void;
  /** Move the selection to a cell (a Go To Special match): select it and bring it into view. A new `token` asks again for the same cell. */
  goTo?: { row: number; columnKey: string; token: number } | null;
  /** The values a cell may take, from its validation rules: a list shows as a dropdown in the box the cell turns into. Null for a cell with no list. */
  cellChoices?: (row: number, columnKey: string) => string[] | null;
  /** The message to show while a cell is edited (a validation rule's input message). */
  cellMessage?: (row: number, columnKey: string) => { title?: string; message: string } | null;
}

/** Items that name the same submenu, side by side, as one entry that opens them; everything else is an entry of its own. */
function groupMenuItems(items: GridMenuItem[]): ({ kind: "item"; item: GridMenuItem } | { kind: "submenu"; name: string; items: GridMenuItem[] })[] {
  const out: ReturnType<typeof groupMenuItems> = [];
  for (const item of items) {
    const last = out[out.length - 1];
    if (item.submenu && last?.kind === "submenu" && last.name === item.submenu) last.items.push(item);
    else if (item.submenu) out.push({ kind: "submenu", name: item.submenu, items: [item] });
    else out.push({ kind: "item", item });
  }
  return out;
}

export function formatCell(value: CellValue, format?: ColumnFormatSpec): { text: string; invalid: boolean; color?: string } {
  if (value === null || value === undefined) return { text: "", invalid: false };
  if (typeof value === "number" && Number.isNaN(value)) return { text: "NaN", invalid: true };
  if (value === "NaN") return { text: "NaN", invalid: true };
  if (format) return { ...formatCellStyled(value, format), invalid: false };
  if (typeof value === "boolean") return { text: value ? "true" : "false", invalid: false };
  return { text: String(value), invalid: false };
}

const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;
const formatStat = (n: number): string => n.toLocaleString(undefined, { maximumFractionDigits: 6 });

/** How much of a column is filled, as a thin bar under its name; the numbers are in the tooltip. */
function QualityBar({ quality }: { quality: GridColumnQuality }) {
  const filled = Math.max(0, Math.min(1, 1 - quality.nullFraction));
  const invalid = Math.max(0, Math.min(filled, quality.invalidFraction ?? 0));
  const summary = `${percent(filled - invalid)} filled${invalid > 0 ? `, ${percent(invalid)} do not fit the type` : ""}, ${percent(1 - filled)} empty, ${percent(quality.distinctFraction)} distinct`;
  return (
    <span role="img" aria-label={summary} title={summary} className="pointer-events-none absolute inset-x-3 bottom-[3px] flex h-[3px] overflow-hidden rounded-full bg-border/70">
      <span className={`block h-full ${filled < 1 ? "bg-hub-warn/80" : "bg-primary/60"}`} style={{ width: percent(filled - invalid) }} />
      {invalid > 0 && <span className="block h-full bg-destructive/80" style={{ width: percent(invalid) }} />}
    </span>
  );
}

/** What a column holds, as a row of small bars under its name: the shape of its numbers, or its most common values. The numbers are in the tooltip. */
function DistributionChart({ distribution }: { distribution: NonNullable<GridColumn["distribution"]> }) {
  const top = Math.max(1, ...distribution.bars.map((b) => b.count));
  const summary = `${distribution.bars.map((b) => `${b.label}: ${b.count.toLocaleString()}`).join("\n")}\n${distribution.distinct.toLocaleString()} different value${distribution.distinct === 1 ? "" : "s"}`;
  return (
    <span role="img" aria-label={`Distribution: ${summary.replace(/\n/g, "; ")}`} title={summary} className="pointer-events-none absolute inset-x-3 bottom-[8px] flex h-[22px] items-end gap-px overflow-hidden">
      {distribution.bars.map((bar, i) => (
        <span key={i} className="min-w-[2px] flex-1 rounded-[1px] bg-primary/45" style={{ height: `${Math.max(8, Math.round((bar.count / top) * 100))}%` }} />
      ))}
    </span>
  );
}

/** A column header's label: plain text, or a text box while the name is being edited. */
function HeaderLabel({
  column,
  renaming,
  onStart,
  onEnd,
  onSelect,
}: {
  column: GridColumn;
  renaming: boolean;
  onStart?: (key: string) => void;
  onEnd?: (key: string, next: string | null) => void;
  /** A click on the label: select the column (Shift extends, Ctrl adds or takes away). */
  onSelect?: (key: string, extend: boolean, toggle: boolean) => void;
}) {
  if (renaming && onEnd) {
    return (
      <input
        autoFocus
        defaultValue={column.label}
        aria-label={`New name for ${column.label}`}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") onEnd(column.key, e.currentTarget.value);
          else if (e.key === "Escape") onEnd(column.key, null);
          e.stopPropagation();
        }}
        onBlur={(e) => onEnd(column.key, e.currentTarget.value)}
        className="h-6 min-w-0 flex-1 rounded border border-primary/60 bg-background px-1 font-mono text-xs text-foreground outline-none"
      />
    );
  }
  return (
    <span
      className="cursor-default select-none truncate"
      title={onStart ? `${column.label} · click to select the column, double-click to rename` : `${column.label} · click to select the column`}
      onClick={onSelect ? (e) => onSelect(column.key, e.shiftKey, e.ctrlKey || e.metaKey) : undefined}
      onDoubleClick={onStart ? () => onStart(column.key) : undefined}
    >
      {column.label}
    </span>
  );
}

/** The box a cell turns into while it is edited. Enter and Tab keep the edit (and move on), Esc drops it, leaving the box keeps it. */
function CellEditor({ initial, seeded, error, choices, hint, onCommit, onCancel }: { initial: string; /** Typing started the edit: keep what was typed and put the caret after it. */ seeded?: boolean; error: string | null; /** The values the cell may take (a dropdown). */ choices?: string[] | null; /** A message shown while the cell is edited (its input message). */ hint?: { title?: string; message: string } | null; onCommit: (text: string, move: "down" | "right" | "stay") => void; onCancel: () => void }) {
  const listId = useId();
  const finished = useRef(false);
  const finish = (action: () => void) => {
    if (finished.current) return;
    finished.current = true;
    action();
  };
  return (
    <>
      {choices && choices.length > 0 && (
        <datalist id={listId}>
          {choices.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      )}
      <input
        autoFocus
        defaultValue={initial}
        aria-label="Edit cell"
        {...(choices ? { list: listId } : {})}
        onFocus={(e) => (seeded ? e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length) : e.currentTarget.select())}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            finish(() => onCommit(e.currentTarget.value, "down"));
          } else if (e.key === "Tab") {
            e.preventDefault();
            finish(() => onCommit(e.currentTarget.value, "right"));
          } else if (e.key === "Escape") {
            finish(onCancel);
          }
          e.stopPropagation();
        }}
        onBlur={(e) => finish(() => onCommit(e.currentTarget.value, "stay"))}
        className={`absolute inset-0 z-10 w-full select-text bg-background px-3 font-mono text-xs text-foreground outline-none ring-2 ${error ? "ring-destructive" : "ring-primary"}`}
      />
      {hint && !error && (
        <span role="note" data-input-message="" className="absolute left-0 top-full z-30 w-max max-w-[320px] whitespace-normal rounded border border-border bg-popover px-2 py-1 text-[11px] font-sans leading-snug text-popover-foreground shadow">
          {hint.title && <b className="mr-1">{hint.title}</b>}
          {hint.message}
        </span>
      )}
      {error && <span role="alert" className="absolute left-0 top-full z-30 w-max max-w-[320px] whitespace-normal rounded bg-destructive px-2 py-1 text-[11px] font-sans leading-snug text-white shadow">{error}</span>}
    </>
  );
}

export function DataGrid({
  source,
  columnMenu,
  columnLead,
  renamingKey,
  onRenameStart,
  onRenameEnd,
  onCellEdit,
  editedCells,
  cellNotes,
  contextMenu,
  rowHeight = ROW_HEIGHT,
  className,
  emptyMessage = "No data to preview",
  showWhitespace = false,
  showQuality = false,
  showDistribution = false,
  onColumnMove,
  onClearCells,
  onPasteBlock,
  onColumnsSelected,
  onShortcut,
  goTo,
  cellChoices,
  cellMessage,
}: DataGridProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{ row: number; key: string; seed?: string } | null>(null);
  // Columns made wider or narrower by dragging the edge of their header, by key. A view only: nothing about the data changes.
  const [widths, setWidths] = useState<Record<string, number>>({});
  const widthOf = useCallback((col: GridColumn) => widths[col.key] ?? col.width ?? DEFAULT_COLUMN_WIDTH, [widths]);
  // The columns picked by their headers (Ctrl-click adds one), and the header a dragged column would be dropped on.
  const [picked, setPicked] = useState<string[]>([]);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [stats, setStats] = useState<ReturnType<typeof selectionStats> | null>(null);
  const headerHeight = showDistribution ? HEADER_HEIGHT + DISTRIBUTION_HEIGHT : HEADER_HEIGHT;
  const [editError, setEditError] = useState<string | null>(null);
  const { rows, totalRows, ensureRange } = useDataWindow(source);
  const [jumpValue, setJumpValue] = useState("");
  // The selection is kept with the table it was made on (see `signature`), so a different table starts it over.
  const [selected, setSelected] = useState<{ selection: GridSelection; signature: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [menuTarget, setMenuTarget] = useState<GridMenuTarget | null>(null);
  const dragging = useRef(false);
  // What a chosen menu item does runs once the menu has closed and handed focus back: an action that opens a text box (rename, edit) would otherwise have
  // its box blurred, and so closed, by that hand-back.
  const afterMenu = useRef<(() => void) | null>(null);

  const knownTotal = totalRows < 0 ? rows.size : totalRows;
  const { scale, effectiveRowHeight } = useMemo(
    () => computeScrollScale(knownTotal, rowHeight, SCROLL_HEIGHT_CAP_PX),
    [knownTotal, rowHeight],
  );

  const columnIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    source.columns.forEach((c, i) => map.set(c.key, i));
    return map;
  }, [source.columns]);

  const pinnedColumns = useMemo(() => source.columns.filter((c) => c.pinned === "left"), [source.columns]);
  const scrollColumns = useMemo(() => source.columns.filter((c) => c.pinned !== "left"), [source.columns]);
  const pinnedOffsets = useMemo(() => {
    const offsets: number[] = [];
    let acc = INDEX_COLUMN_WIDTH;
    for (const col of pinnedColumns) {
      offsets.push(acc);
      acc += widthOf(col);
    }
    return offsets;
  }, [pinnedColumns, widthOf]);
  const pinnedWidth = pinnedOffsets.length > 0 ? pinnedOffsets[pinnedOffsets.length - 1] - INDEX_COLUMN_WIDTH + widthOf(pinnedColumns[pinnedColumns.length - 1]) : 0;

  // The columns in the order they are drawn (pinned first): a selection counts columns this way.
  const orderedColumns = useMemo(() => [...pinnedColumns, ...scrollColumns], [pinnedColumns, scrollColumns]);
  const orderedIndexByKey = useMemo(() => new Map(orderedColumns.map((c, i) => [c.key, i])), [orderedColumns]);
  // A selection belongs to one table: other columns, or a different number of rows (a filter, a delete), and the cells it named are other cells. The count
  // used is the source's own (-1 while a cursor is still reading), so rows arriving does not end it.
  const signature = useMemo(() => `${orderedColumns.map((c) => c.key).join("\u0001")}|${totalRows}`, [orderedColumns, totalRows]);

  const rowVirtualizer = useVirtualizer({
    count: knownTotal,
    getScrollElement: () => parentRef.current,
    estimateSize: () => effectiveRowHeight,
    overscan: 12,
    // A row scrolled into view must not land under the sticky header.
    scrollPaddingStart: headerHeight,
  });

  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: scrollColumns.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => (scrollColumns[index] ? widthOf(scrollColumns[index]) : DEFAULT_COLUMN_WIDTH),
    overscan: 4,
    // ...nor a column under the row numbers and the pinned columns.
    scrollPaddingStart: INDEX_COLUMN_WIDTH + pinnedWidth,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualColumns = columnVirtualizer.getVirtualItems();
  const firstRow = virtualRows[0]?.index ?? 0;
  const lastRow = virtualRows.length > 0 ? virtualRows[virtualRows.length - 1].index : -1;

  useEffect(() => {
    if (lastRow >= firstRow) ensureRange(firstRow, lastRow + 1);
  }, [firstRow, lastRow, ensureRange]);

  const jumpToRow = useCallback(() => {
    const target = Number.parseInt(jumpValue, 10);
    if (Number.isFinite(target) && target >= 0 && target < knownTotal) {
      rowVirtualizer.scrollToIndex(target, { align: "start" });
    }
  }, [jumpValue, knownTotal, rowVirtualizer]);

  const bodyWidth = INDEX_COLUMN_WIDTH + pinnedWidth + columnVirtualizer.getTotalSize();

  const commitEdit = (row: number, key: string, text: string, move: "down" | "right" | "stay") => {
    const message = onCellEdit?.(row, key, text) ?? null;
    if (message) {
      setEditError(message);
      return;
    }
    setEditError(null);
    if (move === "down") setEditing(row + 1 < knownTotal ? { row: row + 1, key } : null);
    else if (move === "right") {
      const at = source.columns.findIndex((c) => c.key === key);
      const next = source.columns[at + 1];
      setEditing(next ? { row, key: next.key } : null);
    } else setEditing(null);
  };

  /** A cell's text, with its easy-to-miss whitespace drawn as marks when that view is on. */
  const drawText = (text: string): ReactNode =>
    showWhitespace && hasHiddenWhitespace(text)
      ? whitespaceSegments(text).map((segment, i) =>
          segment.mark ? (
            <span key={i} className="text-primary/70">
              {segment.text}
            </span>
          ) : (
            segment.text
          ),
        )
      : text;

  /** What goes inside a cell: its text, or the box it is being edited in; plus the corner mark when it was edited by hand. */
  const cellBody = (col: GridColumn, row: number, rowData: CellValue[] | undefined) => {
    if (!rowData) return <span className="inline-block h-3 w-3/4 rounded bg-muted animate-pulse" />;
    const raw = rowData[columnIndexByKey.get(col.key) ?? -1] ?? null;
    if (onCellEdit && editing && editing.row === row && editing.key === col.key) {
      return <CellEditor key={`${row}:${col.key}`} initial={editing.seed ?? (raw === null ? "" : String(raw))} seeded={editing.seed !== undefined} error={editError} choices={cellChoices?.(row, col.key) ?? null} hint={cellMessage?.(row, col.key) ?? null} onCommit={(text, move) => commitEdit(row, col.key, text, move)} onCancel={() => (setEditError(null), setEditing(null))} />;
    }
    const shown = formatCell(raw, col.format);
    const display = col.format?.display ? cellDisplay(raw, col.format) : null;
    return (
      <>
        {display?.kind === "link" ? (
          <a href={display.href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2" onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
            {display.text}
          </a>
        ) : display?.kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element -- a cell's picture comes from the data, whatever its address
          <img src={display.src} alt={display.alt} loading="lazy" referrerPolicy="no-referrer" className="inline-block max-h-full max-w-full align-middle object-contain" style={{ maxHeight: Math.max(16, (col.format?.imageHeight ?? 24)) }} />
        ) : display?.kind === "checkbox" ? (
          <input
            type="checkbox"
            aria-label={`${col.label}, row ${row}`}
            checked={display.checked}
            disabled={!onCellEdit}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => onCellEdit?.(row, col.key, e.target.checked ? "true" : "false")}
          />
        ) : shown.color ? (
          <span style={{ color: shown.color }}>{drawText(shown.text)}</span>
        ) : (
          drawText(shown.text)
        )}
        {cellNotes?.has(`${row}:${col.key}`) && (
          <span title={cellNotes.get(`${row}:${col.key}`)} className="absolute left-0 top-0 h-3 w-3" data-note-mark="">
            <span className="pointer-events-none absolute left-0 top-0 border-r-[7px] border-t-[7px] border-r-transparent border-t-red-500" />
          </span>
        )}
        {editedCells?.has(`${row}:${col.key}`) && (
          <span title={editedCells.get(`${row}:${col.key}`)} className="absolute right-0 top-0 h-3 w-3" data-edited-mark="">
            <span className="pointer-events-none absolute right-0 top-0 border-l-[7px] border-t-[7px] border-l-transparent border-t-primary" />
          </span>
        )}
      </>
    );
  };
  const startEdit = (row: number, key: string, rowData: CellValue[] | undefined, seed?: string) => {
    if (!onCellEdit || !rowData) return;
    setEditError(null);
    setEditing({ row, key, ...(seed !== undefined ? { seed } : {}) });
  };

  const selection = useMemo(() => (selected && selected.signature === signature ? clampSelection(selected.selection, knownTotal, orderedColumns.length) : null), [selected, signature, knownTotal, orderedColumns.length]);
  const range = useMemo(() => (selection ? rangeOf(selection) : null), [selection]);
  const setSelection = useCallback((next: GridSelection | null) => setSelected(next ? { selection: next, signature } : null), [signature]);

  // A request to go to a cell (Go To Special): select it and scroll to it.
  const lastGoTo = useRef<number | null>(null);
  useEffect(() => {
    if (!goTo || lastGoTo.current === goTo.token) return;
    const col = orderedIndexByKey.get(goTo.columnKey);
    if (col === undefined || goTo.row < 0) return;
    lastGoTo.current = goTo.token;
    setSelection({ anchor: { row: goTo.row, col }, focus: { row: goTo.row, col } });
    rowVirtualizer.scrollToIndex(goTo.row, { align: "center" });
    if (col >= pinnedColumns.length) columnVirtualizer.scrollToIndex(col - pinnedColumns.length, { align: "auto" });
  }, [goTo, orderedIndexByKey, setSelection, rowVirtualizer, columnVirtualizer, pinnedColumns.length]);

  // The columns selected now: the ones picked by their headers, else the columns of the cells selected.
  const selectedKeys = useMemo(() => {
    if (picked.length > 0) return orderedColumns.filter((c) => picked.includes(c.key)).map((c) => c.key);
    return range ? orderedColumns.slice(range.c0, range.c1 + 1).map((c) => c.key) : [];
  }, [picked, range, orderedColumns]);
  const selectedKeysKey = selectedKeys.join("\u0001");
  const reportColumns = useRef(onColumnsSelected);
  useEffect(() => {
    reportColumns.current = onColumnsSelected;
  });
  useEffect(() => {
    reportColumns.current?.(selectedKeysKey === "" ? [] : selectedKeysKey.split("\u0001"));
  }, [selectedKeysKey]);

  // Count, Sum, Average, Min and Max of the cells selected, as in a spreadsheet's status bar. Read from the source, so cells never on screen count too.
  useEffect(() => {
    if (!range || rangeSize(range).cells < 2 || rangeSize(range).cells > STATS_CELL_LIMIT) {
      setStats(null);
      return;
    }
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const positions = orderedColumns.slice(range.c0, range.c1 + 1).map((c) => columnIndexByKey.get(c.key) ?? -1);
        const cells: CellValue[] = [];
        let next = range.r0;
        while (next <= range.r1 && live) {
          const page = await source.getPage(next, Math.min(COPY_CHUNK, range.r1 - next + 1));
          if (page.rows.length === 0) break;
          page.rows.forEach((row, i) => {
            const at = page.offset + i;
            if (at >= range.r0 && at <= range.r1) for (const p of positions) cells.push(p < 0 ? null : (row[p] ?? null));
          });
          next = page.offset + page.rows.length;
        }
        if (live) setStats(selectionStats(cells, (v) => (typeof v === "boolean" ? null : toNumber(v))));
      } catch {
        if (live) setStats(null);
      }
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [range, source, orderedColumns, columnIndexByKey]);

  // The column sizes the virtualizer measured are stale once one was dragged.
  useEffect(() => {
    columnVirtualizer.measure();
  }, [widths, columnVirtualizer]);

  // A drag that selects ends wherever the button is let go.
  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Scrolls a cell into view (the focus follows the keyboard). */
  const reveal = (cell: { row: number; col: number }) => {
    rowVirtualizer.scrollToIndex(cell.row, { align: "auto" });
    if (cell.col >= pinnedColumns.length) columnVirtualizer.scrollToIndex(cell.col - pinnedColumns.length, { align: "auto" });
  };

  /** Copies the cells of `target` (the selection by default) as tab-separated text. Rows are read from the source, so cells that were never on screen
   *  are copied too; the real values, not how the grid shows them. */
  const copy = async (withHeaders: boolean, target: GridRange | null = range) => {
    if (!target) return;
    const { cells } = rangeSize(target);
    if (cells > MAX_COPY_CELLS) {
      setNotice(`That is ${cells.toLocaleString()} cells; a copy takes at most ${MAX_COPY_CELLS.toLocaleString()}. Select fewer.`);
      return;
    }
    setNotice("Copying…");
    try {
      const columns = orderedColumns.slice(target.c0, target.c1 + 1);
      const positions = columns.map((c) => columnIndexByKey.get(c.key) ?? -1);
      const lines: string[][] = withHeaders ? [columns.map((c) => c.label)] : [];
      let next = target.r0;
      while (next <= target.r1) {
        const page = await source.getPage(next, Math.min(COPY_CHUNK, target.r1 - next + 1));
        if (page.rows.length === 0) break;
        page.rows.forEach((row, i) => {
          const at = page.offset + i;
          if (at >= target.r0 && at <= target.r1) lines.push(positions.map((p) => cellText(p < 0 ? null : (row[p] ?? null))));
        });
        next = page.offset + page.rows.length;
      }
      await writeClipboard(toClipboardText(lines));
      setNotice(`Copied ${describeRange(target)}${withHeaders ? " with column names" : ""}.`);
    } catch (err) {
      setNotice(err instanceof Error ? `Could not copy: ${err.message}` : "Could not copy.");
    }
  };

  /** Lets go of the selection: the cells, and the columns picked by their headers. */
  const clearSelection = () => {
    setPicked([]);
    setSelection(null);
  };

  /** A press on empty space (the grid's own background: beside the last column, below the last row), not on a cell, a header or a scrollbar, lets go of the selection, as
   *  clicking beside a table does in a spreadsheet. */
  const onBackgroundMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const el = parentRef.current;
    if (el) {
      const box = el.getBoundingClientRect();
      // A scrollbar is not empty space, whether it takes room of its own or floats over the edge: where the grid scrolls, the strip along that edge is left alone.
      if (el.scrollHeight > el.clientHeight && e.clientX >= box.right - SCROLLBAR_ALLOWANCE) return;
      if (el.scrollWidth > el.clientWidth && e.clientY >= box.bottom - SCROLLBAR_ALLOWANCE) return;
    }
    if (selection || picked.length > 0) clearSelection();
  };

  const onGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Keys typed in the cell editor, a header menu or the jump box are theirs.
    if (e.target !== e.currentTarget) return;
    const mod = e.ctrlKey || e.metaKey;
    const shortcut = onShortcut ? gridShortcut(e) : null;
    if (shortcut && onShortcut) {
      e.preventDefault();
      onShortcut(shortcut, selection ? (orderedColumns[selection.focus.col]?.key ?? null) : null);
      return;
    }
    if (NAV_KEYS.includes(e.key)) {
      const page = Math.max(1, Math.floor(((parentRef.current?.clientHeight ?? 400) - headerHeight) / effectiveRowHeight));
      const next = navigate(selection, e.key as NavKey, { rows: knownTotal, cols: orderedColumns.length, page, extend: e.shiftKey, jump: mod });
      if (!next) return;
      e.preventDefault();
      setSelection(next);
      reveal(next.focus);
    } else if (mod && e.key.toLowerCase() === "a") {
      const all = selectAll(knownTotal, orderedColumns.length);
      if (!all) return;
      e.preventDefault();
      setSelection(all);
    } else if (mod && e.key.toLowerCase() === "c") {
      if (!range) return;
      e.preventDefault();
      void copy(e.shiftKey);
    } else if (e.key === "Escape" && (selection || picked.length > 0)) {
      clearSelection();
    } else if (e.key === "F2" && onRenameStart && selection && range && range.c0 === range.c1 && range.r0 === 0 && range.r1 === knownTotal - 1 && knownTotal > 1) {
      // A whole column is selected: F2 renames it, as it renames a cell when a cell is.
      const col = orderedColumns[range.c0];
      if (!col) return;
      e.preventDefault();
      onRenameStart(col.key);
    } else if ((e.key === "Enter" || e.key === "F2") && onCellEdit && selection) {
      const col = orderedColumns[selection.focus.col];
      if (!col) return;
      e.preventDefault();
      startEdit(selection.focus.row, col.key, rows.get(selection.focus.row));
    } else if ((e.key === "Delete" || e.key === "Backspace") && onClearCells && range) {
      // Delete empties the selected cells.
      e.preventDefault();
      const { cells } = rangeSize(range);
      if (cells > MAX_EDIT_CELLS) {
        setNotice(`That is ${cells.toLocaleString()} cells; one Delete empties at most ${MAX_EDIT_CELLS.toLocaleString()}. Select fewer, or use Replace values.`);
        return;
      }
      const targets: { row: number; columnKey: string }[] = [];
      for (let row = range.r0; row <= range.r1; row++) for (let c = range.c0; c <= range.c1; c++) targets.push({ row, columnKey: orderedColumns[c].key });
      setNotice(onClearCells(targets) ?? `Emptied ${describeRange(range)}.`);
    } else if (onCellEdit && selection && e.key.length === 1 && !mod && !e.altKey) {
      // Typing on a cell starts editing it, with what was typed (Excel's way).
      const col = orderedColumns[selection.focus.col];
      if (!col) return;
      e.preventDefault();
      startEdit(selection.focus.row, col.key, rows.get(selection.focus.row), e.key);
    }
  };

  // Ctrl+V: a block copied from a spreadsheet lands on the cells from the selected one (its top-left) on.
  const onGridPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !onPasteBlock || !range) return;
    const cells = parseClipboardText(e.clipboardData.getData("text/plain"));
    if (cells.length === 0) return;
    e.preventDefault();
    const col = orderedColumns[range.c0];
    if (!col) return;
    const count = cells.reduce((n, r) => n + r.length, 0);
    if (count > MAX_EDIT_CELLS) {
      setNotice(`That is ${count.toLocaleString()} cells; one paste changes at most ${MAX_EDIT_CELLS.toLocaleString()}.`);
      return;
    }
    setNotice(onPasteBlock({ row: range.r0, columnKey: col.key }, cells) ?? `Pasted ${cells.length.toLocaleString()} row${cells.length === 1 ? "" : "s"}.`);
  };

  const onCellMouseDown = (e: MouseEvent, row: number, col: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("input")) return;
    // Ctrl or Cmd on the one cell that is selected takes the selection away again.
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && selection && selection.anchor.row === row && selection.anchor.col === col && selection.focus.row === row && selection.focus.col === col) {
      e.preventDefault();
      clearSelection();
      return;
    }
    if (e.shiftKey) e.preventDefault();
    setPicked([]);
    setSelection(selectCell({ row, col }, selection, e.shiftKey));
    dragging.current = true;
  };
  const onCellMouseEnter = (row: number, col: number) => {
    if (dragging.current && selection) setSelection({ anchor: selection.anchor, focus: { row, col } });
  };
  const onRowNumberMouseDown = (e: MouseEvent, row: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    parentRef.current?.focus({ preventScroll: true });
    setSelection(selectRow(row, orderedColumns.length, selection, e.shiftKey));
  };
  const onColumnSelect = (key: string, extend: boolean, toggle: boolean) => {
    const col = orderedIndexByKey.get(key);
    if (col === undefined) return;
    parentRef.current?.focus({ preventScroll: true });
    if (toggle) {
      // Ctrl-click adds a column to the picked ones, or takes it away.
      const already = picked.length > 0 ? picked : selectedKeys;
      const next = already.includes(key) ? already.filter((k) => k !== key) : [...already, key];
      setPicked(next);
      setSelection(next.length === 0 ? null : selectColumn(col, knownTotal, null, false));
      return;
    }
    const next = selectColumn(col, knownTotal, selection, extend);
    setSelection(next);
    setPicked(next && extend ? orderedColumns.slice(Math.min(next.anchor.col, next.focus.col), Math.max(next.anchor.col, next.focus.col) + 1).map((c) => c.key) : [key]);
  };

  // ── Header: drag an edge to resize (double-click fits the content), drag the header to move the column.
  const startResize = (e: MouseEvent, col: GridColumn) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = widthOf(col);
    const move = (event: globalThis.MouseEvent) => setWidths((w) => ({ ...w, [col.key]: Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, startWidth + event.clientX - startX)) }));
    const stop = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
  };
  const fitColumn = (col: GridColumn) => {
    const canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) return;
    canvas.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
    const at = columnIndexByKey.get(col.key) ?? -1;
    let widest = canvas.measureText(col.label).width + 56; // the type icon, the caret and the padding
    let looked = 0;
    for (const row of rows.values()) {
      if (looked++ > 300) break;
      widest = Math.max(widest, canvas.measureText(formatCell(row[at] ?? null, col.format).text).width + 28);
    }
    setWidths((w) => ({ ...w, [col.key]: Math.round(Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, widest))) }));
  };
  const resizeHandle = (col: GridColumn) => (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${col.label}`}
      title="Drag to resize, double-click to fit the content"
      draggable={false}
      onMouseDown={(e) => startResize(e, col)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        fitColumn(col);
      }}
      className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-primary/40"
    />
  );
  const dragProps = (col: GridColumn) =>
    onColumnMove
      ? {
          draggable: renamingKey !== col.key,
          onDragStart: (e: DragEvent<HTMLDivElement>) => {
            e.dataTransfer.setData("text/plain", col.key);
            // a column dragged into a formula box is written [name] there; reordering the columns reads the plain text above
            e.dataTransfer.setData(FIELD_DRAG_TYPE, JSON.stringify([col.key]));
            e.dataTransfer.effectAllowed = "copyMove";
            setDragKey(col.key);
          },
          onDragOver: (e: DragEvent<HTMLDivElement>) => {
            e.preventDefault();
            if (dropKey !== col.key) setDropKey(col.key);
          },
          onDragLeave: () => setDropKey((current) => (current === col.key ? null : current)),
          onDrop: (e: DragEvent<HTMLDivElement>) => {
            e.preventDefault();
            setDropKey(null);
            setDragKey(null);
            const from = e.dataTransfer.getData("text/plain");
            const to = source.columns.findIndex((c) => c.key === col.key);
            if (from && from !== col.key && to >= 0) onColumnMove(from, to);
          },
          onDragEnd: () => (setDropKey(null), setDragKey(null)),
        }
      : {};
  const headerClass = (col: GridColumn, orderedAt: number) => {
    const chosen = picked.length > 0 ? picked.includes(col.key) : !!range && orderedAt >= range.c0 && orderedAt <= range.c1;
    // The line is on the side the dragged column will come to: left of the target when it came from the right, right of it when it came from the left.
    const fromLeft = dragKey !== null && source.columns.findIndex((c) => c.key === dragKey) < source.columns.findIndex((c) => c.key === col.key);
    const drop = dropKey === col.key ? (fromLeft ? "shadow-[inset_-3px_0_0_var(--color-primary)]" : "shadow-[inset_3px_0_0_var(--color-primary)]") : "";
    return `${chosen ? "text-foreground" : ""} ${drop} ${showDistribution ? "pb-9" : ""}`;
  };

  // Right-click: find what was clicked, select it unless it is already inside the selection, and remember it for the menu to describe.
  const onCellContextMenu = (row: number, col: number, rowData: CellValue[] | undefined) => {
    const column = orderedColumns[col];
    if (!column) return;
    const keep = range && inRange(range, row, col) ? range : null;
    const target = keep ?? { r0: row, r1: row, c0: col, c1: col };
    if (!keep) setSelection({ anchor: { row, col }, focus: { row, col } });
    setMenuTarget({ kind: "cell", row, column, value: rowData?.[columnIndexByKey.get(column.key) ?? -1] ?? null, range: target, columns: orderedColumns.slice(target.c0, target.c1 + 1) });
  };
  const onRowContextMenu = (row: number) => {
    const keep = range && range.c0 === 0 && range.c1 === orderedColumns.length - 1 && row >= range.r0 && row <= range.r1 ? range : null;
    const target = keep ?? { r0: row, r1: row, c0: 0, c1: orderedColumns.length - 1 };
    if (!keep) setSelection(selectRow(row, orderedColumns.length, null, false));
    setMenuTarget({ kind: "row", row, range: target });
  };
  const onColumnContextMenu = (column: GridColumn) => setMenuTarget({ kind: "column", column });
  // The menu key (or Shift+F10) opens it from the keyboard, on the selected cell.
  const onGridContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !selection) return;
    const col = orderedColumns[selection.focus.col];
    if (col) onCellContextMenu(selection.focus.row, selection.focus.col, rows.get(selection.focus.row));
  };

  const menuItems: GridMenuItem[] = menuTarget && contextMenu ? contextMenu(menuTarget) : [];
  const copyRange = menuTarget?.kind === "cell" || menuTarget?.kind === "row" ? menuTarget.range : null;
  const columnRange = (column: GridColumn): GridRange | null => {
    const at = orderedIndexByKey.get(column.key);
    return at === undefined || knownTotal === 0 ? null : { r0: 0, r1: knownTotal - 1, c0: at, c1: at };
  };

  if (source.columns.length === 0 && knownTotal === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8 gap-3">
        <TableIcon className="h-12 w-12 text-muted-foreground/30" />
        <p className="text-sm font-medium">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div className={`flex flex-col h-full min-h-0 ${className ?? ""}`}>
      {scale < 1 && (
        <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground border-b border-studio-border bg-muted/20 shrink-0">
          <span>{knownTotal.toLocaleString()} rows, scrollbar is compressed at this size.</span>
          <input
            className="w-24 px-1.5 py-0.5 rounded border border-studio-border bg-background text-xs"
            placeholder="Jump to row"
            value={jumpValue}
            onChange={(e) => setJumpValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && jumpToRow()}
          />
          <button
            type="button"
            className="px-2 py-0.5 rounded border border-studio-border hover:bg-studio-line-highlight/50"
            onClick={jumpToRow}
          >
            Go
          </button>
        </div>
      )}
      <ContextMenu>
      <ContextMenuTrigger asChild>
      <div
        ref={parentRef}
        className="flex-1 min-h-0 overflow-auto relative outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50"
        role="grid"
        aria-multiselectable
        aria-rowcount={knownTotal + 1}
        aria-colcount={orderedColumns.length + 1}
        tabIndex={0}
        aria-label="Table data. Arrow keys move between cells, Shift extends the selection, Ctrl+C copies it."
        onKeyDown={onGridKeyDown}
        onPaste={onGridPaste}
        onContextMenu={onGridContextMenu}
        onMouseDown={onBackgroundMouseDown}
      >
        <div
          className="sticky top-0 z-10 flex bg-muted border-b border-studio-border text-xs font-mono"
          role="row"
          style={{ width: bodyWidth, minWidth: "100%", ...(showDistribution ? { height: headerHeight } : {}) }}
        >
          <div
            className="shrink-0 px-3 py-2 text-left text-muted-foreground font-medium sticky left-0 bg-muted z-20"
            style={{ width: INDEX_COLUMN_WIDTH }}
            role="columnheader"
          >
            #
          </div>
          {pinnedColumns.map((col, i) => (
            <div
              key={col.key}
              className={`shrink-0 px-3 py-2 text-left text-muted-foreground font-medium sticky bg-muted z-20 flex items-center justify-between gap-1 ${headerClass(col, orderedIndexByKey.get(col.key)!)}`}
              style={{ width: widthOf(col), left: pinnedOffsets[i] }}
              role="columnheader"
              aria-selected={(picked.length > 0 ? picked.includes(col.key) : !!range && orderedIndexByKey.get(col.key)! >= range.c0 && orderedIndexByKey.get(col.key)! <= range.c1) || undefined}
              onContextMenu={() => onColumnContextMenu(col)}
              {...dragProps(col)}
            >
              <span className="flex min-w-0 items-center gap-1">
                {columnLead?.(col)}
                <HeaderLabel column={col} renaming={renamingKey === col.key} onStart={onRenameStart} onEnd={onRenameEnd} onSelect={onColumnSelect} />
              </span>
              {columnMenu?.(col)}
              {showDistribution && col.distribution && <DistributionChart distribution={col.distribution} />}
              {showQuality && col.quality && <QualityBar quality={col.quality} />}
              {resizeHandle(col)}
            </div>
          ))}
          <div className="relative shrink-0" style={{ width: columnVirtualizer.getTotalSize(), height: "100%" }}>
            {virtualColumns.map((vc) => {
              const col = scrollColumns[vc.index];
              if (!col) return null;
              return (
                <div
                  key={col.key}
                  className={`absolute top-0 px-3 py-2 text-left text-muted-foreground font-medium flex items-center justify-between gap-1 ${headerClass(col, pinnedColumns.length + vc.index)}`}
                  style={{ width: vc.size, transform: `translateX(${vc.start}px)`, ...(showDistribution ? { height: headerHeight } : {}) }}
                  role="columnheader"
                  aria-selected={(picked.length > 0 ? picked.includes(col.key) : !!range && pinnedColumns.length + vc.index >= range.c0 && pinnedColumns.length + vc.index <= range.c1) || undefined}
                  onContextMenu={() => onColumnContextMenu(col)}
                  {...dragProps(col)}
                >
                  <span className="flex min-w-0 items-center gap-1">
                    {columnLead?.(col)}
                    <HeaderLabel column={col} renaming={renamingKey === col.key} onStart={onRenameStart} onEnd={onRenameEnd} onSelect={onColumnSelect} />
                  </span>
                  {columnMenu?.(col)}
                  {showDistribution && col.distribution && <DistributionChart distribution={col.distribution} />}
                  {showQuality && col.quality && <QualityBar quality={col.quality} />}
                  {resizeHandle(col)}
                </div>
              );
            })}
          </div>
        </div>

        {knownTotal === 0 ? (
          <div className="flex items-center justify-center text-xs text-muted-foreground py-10">No rows</div>
        ) : (
          <div style={{ height: rowVirtualizer.getTotalSize(), width: bodyWidth, minWidth: "100%", position: "relative" }} onMouseDown={onBackgroundMouseDown}>
            {virtualRows.map((vr) => {
              const rowData = rows.get(vr.index);
              return (
                <div
                  key={vr.key}
                  role="row"
                  className="absolute left-0 flex border-b border-studio-border hover:bg-studio-line-highlight/50 text-xs font-mono"
                  style={{ top: 0, transform: `translateY(${vr.start}px)`, height: vr.size, width: bodyWidth, minWidth: "100%" }}
                  onMouseDown={onBackgroundMouseDown}
                >
                  <div
                    className={`shrink-0 cursor-default select-none px-3 py-2 sticky left-0 ${range && vr.index >= range.r0 && vr.index <= range.r1 ? `${SELECTED_BG} text-foreground` : "bg-background text-muted-foreground/50"}`}
                    style={{ width: INDEX_COLUMN_WIDTH }}
                    role="rowheader"
                    onMouseDown={(e) => onRowNumberMouseDown(e, vr.index)}
                    onContextMenu={() => onRowContextMenu(vr.index)}
                  >
                    {rowData ? vr.index : ""}
                  </div>
                  {pinnedColumns.map((col, i) => {
                    const idx = columnIndexByKey.get(col.key) ?? -1;
                    const { invalid } = formatCell(rowData?.[idx] ?? null, col.format);
                    const inSelection = !!range && inRange(range, vr.index, i);
                    const isFocus = selection?.focus.row === vr.index && selection.focus.col === i;
                    return (
                      <div
                        key={col.key}
                        role="gridcell"
                        aria-selected={inSelection || undefined}
                        onMouseDown={(e) => onCellMouseDown(e, vr.index, i)}
                        onMouseEnter={() => onCellMouseEnter(vr.index, i)}
                        onContextMenu={() => onCellContextMenu(vr.index, i, rowData)}
                        onDoubleClick={() => startEdit(vr.index, col.key, rowData)}
                        className={`shrink-0 select-none px-3 py-2 sticky truncate ${inSelection ? SELECTED_BG : "bg-background"} ${isFocus ? "ring-2 ring-inset ring-primary" : ""} ${invalid ? "text-destructive font-semibold" : ""}`}
                        style={{ width: widthOf(col), left: pinnedOffsets[i] }}
                      >
                        {cellBody(col, vr.index, rowData)}
                      </div>
                    );
                  })}
                  <div className="relative shrink-0" style={{ width: columnVirtualizer.getTotalSize(), height: "100%" }}>
                    {virtualColumns.map((vc) => {
                      const col = scrollColumns[vc.index];
                      if (!col) return null;
                      const idx = columnIndexByKey.get(col.key) ?? -1;
                      const { invalid } = formatCell(rowData?.[idx] ?? null, col.format);
                      const beingEdited = !!onCellEdit && editing?.row === vr.index && editing.key === col.key;
                      const orderedAt = pinnedColumns.length + vc.index;
                      const inSelection = !!range && inRange(range, vr.index, orderedAt);
                      const isFocus = selection?.focus.row === vr.index && selection.focus.col === orderedAt;
                      return (
                        <div
                          key={col.key}
                          role="gridcell"
                          aria-selected={inSelection || undefined}
                          onMouseDown={(e) => onCellMouseDown(e, vr.index, orderedAt)}
                          onMouseEnter={() => onCellMouseEnter(vr.index, orderedAt)}
                          onContextMenu={() => onCellContextMenu(vr.index, orderedAt, rowData)}
                          onDoubleClick={() => startEdit(vr.index, col.key, rowData)}
                          // The cell clips long text with an ellipsis, but not while its edit box and any message about it are showing.
                          className={`absolute top-0 select-none px-3 py-2 ${beingEdited ? "z-10" : "truncate"} ${inSelection ? SELECTED_BG : ""} ${isFocus ? "ring-2 ring-inset ring-primary" : ""} ${invalid ? "text-destructive font-semibold" : ""}`}
                          style={{ width: vc.size, transform: `translateX(${vc.start}px)` }}
                        >
                          {cellBody(col, vr.index, rowData)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-60 text-xs"
        onCloseAutoFocus={(e) => {
          const run = afterMenu.current;
          if (!run) return;
          e.preventDefault();
          afterMenu.current = null;
          run();
        }}
      >
        {menuTarget && (
          <>
            {copyRange && (
              <>
                <ContextMenuItem onSelect={() => void copy(false, copyRange)} className="gap-2 text-xs">
                  Copy {describeRange(copyRange)}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => void copy(true, copyRange)} className="gap-2 text-xs">
                  Copy with column names
                </ContextMenuItem>
              </>
            )}
            {menuTarget.kind === "cell" && onCellEdit && (
              <ContextMenuItem
                onSelect={() => {
                  const { row, column } = menuTarget;
                  afterMenu.current = () => startEdit(row, column.key, rows.get(row));
                }}
                className="gap-2 text-xs"
              >
                Edit cell
              </ContextMenuItem>
            )}
            {menuTarget.kind === "column" && (
              <>
                <ContextMenuItem onSelect={() => writeClipboard(menuTarget.column.label).then(() => setNotice("Copied the column name."), () => setNotice("Could not copy."))} className="gap-2 text-xs">
                  Copy column name
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={!columnRange(menuTarget.column)}
                  onSelect={() => {
                    const all = columnRange(menuTarget.column);
                    if (all) void copy(true, all);
                  }}
                  className="gap-2 text-xs"
                >
                  Copy the column with its name
                </ContextMenuItem>
              </>
            )}
            {groupMenuItems(menuItems).map((entry, i) => (
              <Fragment key={entry.kind === "item" ? entry.item.id : `sub-${entry.name}`}>
                {(i === 0 || (entry.kind === "item" ? entry.item.separatorBefore : entry.items[0].separatorBefore)) && <ContextMenuSeparator />}
                {entry.kind === "item" ? (
                  <ContextMenuItem disabled={entry.item.disabled} onSelect={() => { afterMenu.current = entry.item.run; }} className={`gap-2 text-xs ${entry.item.danger ? "text-hub-danger focus:text-hub-danger" : ""}`}>
                    {entry.item.label}
                  </ContextMenuItem>
                ) : (
                  <ContextMenuSub>
                    <ContextMenuSubTrigger className="gap-2 text-xs">{entry.name}</ContextMenuSubTrigger>
                    <ContextMenuSubContent>
                      {entry.items.map((item) => (
                        <ContextMenuItem key={item.id} disabled={item.disabled} onSelect={() => { afterMenu.current = item.run; }} className={`gap-2 text-xs ${item.danger ? "text-hub-danger focus:text-hub-danger" : ""}`}>
                          {item.label}
                        </ContextMenuItem>
                      ))}
                    </ContextMenuSubContent>
                  </ContextMenuSub>
                )}
              </Fragment>
            ))}
          </>
        )}
      </ContextMenuContent>
      </ContextMenu>
      {range && (
        <div role="status" aria-live="polite" className="flex shrink-0 items-center gap-3 border-t border-studio-border bg-muted/30 px-3 py-1 text-[11px] text-muted-foreground">
          <span className="tabular-nums text-foreground">{describeRange(range)} selected</span>
          {stats && stats.numbers > 0 && "sum" in stats ? (
            <span className="tabular-nums text-foreground" aria-label="Statistics of the selection">
              Count {stats.count.toLocaleString()} · Sum {formatStat(stats.sum)} · Average {formatStat(stats.average)} · Min {formatStat(stats.min)} · Max {formatStat(stats.max)}
            </span>
          ) : stats && stats.count > 0 ? (
            <span className="tabular-nums text-foreground">Count {stats.count.toLocaleString()}</span>
          ) : null}
          <span className="min-w-0 flex-1 truncate">{notice ?? "Ctrl+C copies, Ctrl+Shift+C copies with column names, Esc clears."}</span>
          <button
            type="button"
            onClick={() => {
              clearSelection();
              parentRef.current?.focus({ preventScroll: true });
            }}
            className="shrink-0 rounded px-1.5 py-px text-foreground/80 hover:bg-foreground/10 hover:text-foreground"
            title="Clear the selection (Esc)"
          >
            Clear selection
          </button>
        </div>
      )}
    </div>
  );
}
