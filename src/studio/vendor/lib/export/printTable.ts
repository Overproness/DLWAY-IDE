// lib/export/printTable.ts
// A table printed to PDF the way a spreadsheet prints a sheet: the print area (a block of rows and columns), the header row repeated at the top of every page, page breaks you choose, a header and
// footer with the page number and the date, the table shrunk to fit the paper's width or left at its size and continued on pages across, grid lines and row numbers. Pages go down first and then
// across, as Excel's default. Text is cut with an ellipsis where a cell is narrower than its words.
import { formatDateUtc } from "./csv";
import { fitText, PdfDocument, textWidth, type PaperSize, type PdfInfo } from "./pdf";
import type { CellValue, ColumnType } from "@/lib/ml/preprocessing/types";
import { formatCellValue, type ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";

export interface PrintColumn {
  name: string;
  type?: ColumnType;
  format?: ColumnFormatSpec;
}

export interface PrintArea {
  /** Rows and columns of the table, from 0, both ends included. */
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

/** Text for the top or bottom of every page. &P is the page number, &N the number of pages, &D the date, &T the title of the document. */
export interface HeaderFooter {
  left?: string;
  center?: string;
  right?: string;
}

export interface PrintSetup {
  paper?: PaperSize;
  orientation?: "portrait" | "landscape";
  /** Points: 36 is half an inch. */
  margins?: { top: number; right: number; bottom: number; left: number };
  area?: PrintArea;
  /** Print the column names at the top of every page. */
  repeatHeader?: boolean;
  /** Rows, from 0, after which a new page begins whatever the room. */
  pageBreaks?: number[];
  /** Shrink the columns so the table is as wide as the page; else it is continued on pages across. */
  fitToWidth?: boolean;
  gridLines?: boolean;
  rowNumbers?: boolean;
  fontSize?: number;
  header?: HeaderFooter;
  footer?: HeaderFooter;
  title?: string;
  /** The label shown at the top of every page. */
  label?: string;
  now?: Date;
  info?: PdfInfo;
  /** The name of the sheet, for &S in the header and footer. */
  sheetName?: string;
  /** Pages go into this document, after the ones it has (a workbook of several sheets), and are numbered from the page given. */
  into?: PdfDocument;
  pageOffset?: number;
  totalPages?: number;
}

export interface PrintResult {
  bytes: Uint8Array;
  pages: number;
  /** The pages down and across that the table filled. */
  grid: { down: number; across: number };
  notes: string[];
}

const MIN_COLUMN = 36;
const MAX_COLUMN = 220;

function cellText(value: CellValue, column: PrintColumn): string {
  if (value === null || value === undefined || (typeof value === "number" && Number.isNaN(value))) return "";
  if (column.type === "datetime" && column.format === undefined) {
    const ms = typeof value === "number" ? value : Date.parse(String(value));
    if (!Number.isNaN(ms)) return ms % 864e5 === 0 ? formatDateUtc(ms, "YYYY-MM-DD") : formatDateUtc(ms, "YYYY-MM-DD HH:mm");
  }
  return column.format ? formatCellValue(value, column.format) : String(value);
}

function fill(template: string | undefined, values: { page: number; pages: number; date: string; title: string; sheet: string }): string {
  return (template ?? "").replace(/&P/g, String(values.page)).replace(/&N/g, String(values.pages)).replace(/&D/g, values.date).replace(/&T/g, values.title).replace(/&S/g, values.sheet);
}

/** Pages of a table. */
export function printTable(columns: readonly PrintColumn[], rows: readonly (readonly CellValue[])[], setup: PrintSetup = {}): PrintResult {
  const notes: string[] = [];
  const area: PrintArea = setup.area ?? { r0: 0, r1: Math.max(0, rows.length - 1), c0: 0, c1: Math.max(0, columns.length - 1) };
  if (rows.length === 0) notes.push("The table has no rows; only its column names are printed.");
  const r0 = Math.max(0, area.r0);
  const r1 = Math.min(rows.length - 1, area.r1);
  const c0 = Math.max(0, area.c0);
  const c1 = Math.min(columns.length - 1, area.c1);
  const cols = columns.slice(c0, c1 + 1);
  const size = setup.fontSize ?? 9;
  const margins = setup.margins ?? { top: 54, right: 36, bottom: 54, left: 36 };
  const doc = setup.into ?? new PdfDocument({ ...setup.info, title: setup.info?.title ?? setup.title, paper: setup.paper, orientation: setup.orientation ?? (cols.length > 6 ? "landscape" : "portrait") });
  // a sheet printed into a document may sit on its side in a document that is upright
  const sideways = (setup.orientation ?? (cols.length > 6 ? "landscape" : "portrait")) === "landscape";
  const PW = sideways ? Math.max(doc.pageWidth, doc.pageHeight) : Math.min(doc.pageWidth, doc.pageHeight);
  const PH = sideways ? Math.min(doc.pageWidth, doc.pageHeight) : Math.max(doc.pageWidth, doc.pageHeight);
  const date = formatDateUtc((setup.now ?? new Date()).getTime(), "YYYY-MM-DD");
  const title = setup.title ?? "";
  const rowHeight = size * 1.5 + 2;
  const numberWidth = setup.rowNumbers ? Math.max(24, textWidth(String(r1 + 1), size) + 10) : 0;
  const usable = PW - margins.left - margins.right - numberWidth;

  // widths: as wide as the words in the first rows, within limits
  const text = (r: number, c: number): string => cellText(rows[r]?.[c0 + c] ?? null, cols[c]);
  let widths = cols.map((col, c) => {
    let w = textWidth(col.name, size, true);
    for (let r = r0; r <= Math.min(r1, r0 + 300); r++) w = Math.max(w, textWidth(text(r, c), size));
    return Math.min(MAX_COLUMN, Math.max(MIN_COLUMN, w + 10));
  });
  const total = widths.reduce((a, b) => a + b, 0);
  if (setup.fitToWidth && total > usable) {
    const scale = usable / total;
    widths = widths.map((w) => w * scale);
    notes.push(`The columns were narrowed to ${Math.round(scale * 100)}% to fit the page; long text is cut.`);
  }

  // which columns go on which page across
  const across: number[][] = [];
  let current: number[] = [];
  let used = 0;
  widths.forEach((w, c) => {
    if (current.length > 0 && used + w > usable) { across.push(current); current = []; used = 0; }
    current.push(c);
    used += w;
  });
  if (current.length > 0) across.push(current);

  // which rows go on which page down: as many as fit, unless a break is set
  const top = margins.top + (setup.label ? 14 : 0);
  const bodyHeight = PH - top - margins.bottom;
  const perPage = Math.max(1, Math.floor(bodyHeight / rowHeight) - (setup.repeatHeader !== false ? 1 : 0));
  const breaks = new Set(setup.pageBreaks ?? []);
  const down: number[][] = [];
  let slice: number[] = [];
  for (let r = r0; r <= r1; r++) {
    if (slice.length > 0 && (slice.length >= perPage || breaks.has(r - 1))) { down.push(slice); slice = []; }
    slice.push(r);
  }
  if (slice.length > 0 || down.length === 0) down.push(slice);

  const total_pages = down.length * across.length;
  let pageNo = setup.pageOffset ?? 0;
  for (const rowsOnPage of down) {
    for (const colsOnPage of across) {
      pageNo++;
      const page = doc.addPage([PW, PH]);
      const values = { page: pageNo, pages: setup.totalPages ?? total_pages, date, title, sheet: setup.sheetName ?? "" };
      const band = (parts: HeaderFooter | undefined, y: number) => {
        if (!parts) return;
        if (parts.left) page.text(margins.left, y, fill(parts.left, values), { size: 8, color: "#475569" });
        if (parts.center) page.text(PW / 2, y, fill(parts.center, values), { size: 8, color: "#475569", align: "center" });
        if (parts.right) page.text(PW - margins.right, y, fill(parts.right, values), { size: 8, color: "#475569", align: "right" });
      };
      band(setup.header, margins.top - 22);
      band(setup.footer, PH - margins.bottom + 24);
      if (setup.label) page.text(PW / 2, margins.top - 8, setup.label, { size: 9, bold: true, color: "#b91c1c", align: "center" });
      let y = top;
      const x0 = margins.left + numberWidth;
      const drawHeader = () => {
        let x = x0;
        for (const c of colsOnPage) {
          page.rect(x, y, widths[c], rowHeight, { fill: "#e2e8f0", stroke: setup.gridLines === false ? undefined : "#94a3b8", lineWidth: 0.4 });
          page.text(x + 4, y + rowHeight - 5, fitText(cols[c].name, widths[c] - 8, size, true), { size, bold: true });
          x += widths[c];
        }
        y += rowHeight;
      };
      if (setup.repeatHeader !== false || pageNo === 1) drawHeader();
      for (const r of rowsOnPage) {
        let x = x0;
        if (setup.rowNumbers) page.text(x0 - 4, y + rowHeight - 5, String(r + 1), { size, color: "#64748b", align: "right" });
        for (const c of colsOnPage) {
          const t = text(r, c);
          const numeric = typeof rows[r]?.[c0 + c] === "number";
          if (setup.gridLines !== false) page.rect(x, y, widths[c], rowHeight, { stroke: "#cbd5e1", lineWidth: 0.3 });
          if (t !== "") page.text(numeric ? x + widths[c] - 4 : x + 4, y + rowHeight - 5, fitText(t, widths[c] - 8, size), { size, align: numeric ? "right" : "left" });
          x += widths[c];
        }
        y += rowHeight;
      }
    }
  }
  return { bytes: doc.save(), pages: total_pages, grid: { down: down.length, across: across.length }, notes };
}

export interface PrintSheet {
  name: string;
  columns: readonly PrintColumn[];
  rows: readonly (readonly CellValue[])[];
  setup?: PrintSetup;
}

/**
 * Every sheet of a workbook printed into one PDF, in order, with the pages numbered across the whole file ("Page 4 of 9") and the sheet's name available to the header and footer as &S. Each sheet
 * keeps its own print setup (area, breaks, orientation); the paper and the margins of the document are those of the first.
 */
export function printWorkbook(sheets: readonly PrintSheet[], shared: PrintSetup = {}): PrintResult & { sheets: { name: string; pages: number }[] } {
  if (sheets.length === 0) throw new Error("There is no sheet to print.");
  const setupOf = (s: PrintSheet): PrintSetup => ({ title: s.name, sheetName: s.name, ...shared, ...s.setup });
  // the pages of each sheet are counted first, so every page can say how many there are in all
  const counts = sheets.map((s) => printTable(s.columns, s.rows, setupOf(s)).pages);
  const total = counts.reduce((a, b) => a + b, 0);
  const first = setupOf(sheets[0]);
  const doc = new PdfDocument({ ...first.info, title: first.info?.title ?? first.title, paper: first.paper, orientation: first.orientation ?? (sheets[0].columns.length > 6 ? "landscape" : "portrait") });
  const notes: string[] = [];
  let offset = 0;
  const done: { name: string; pages: number }[] = [];
  sheets.forEach((s, i) => {
    const result = printTable(s.columns, s.rows, { ...setupOf(s), into: doc, pageOffset: offset, totalPages: total });
    notes.push(...result.notes.map((n) => `${s.name}: ${n}`));
    offset += counts[i];
    done.push({ name: s.name, pages: counts[i] });
  });
  return { bytes: doc.save(), pages: total, grid: { down: total, across: 1 }, notes, sheets: done };
}
