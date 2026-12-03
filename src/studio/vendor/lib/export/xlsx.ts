// lib/export/xlsx.ts
// The Excel workbook a step writes, as a real .xlsx made here (a zip of the Office Open XML parts), so the things the community spreadsheet library cannot write are there: bold shaded headers, number
// formats that follow the column's format (currency, percent, dates), column widths that fit, a frozen header row, an autofilter, a title above the table, a table that starts at any cell, free cells,
// and document properties (title, author, keywords) — which is where a sensitivity label travels. A workbook can also be filled in: values are written into the cells of a template, leaving what the
// template looks like (styles, logos, headers, other sheets, formulas) as it is.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import type { CellValue, ColumnType } from "@/lib/ml/preprocessing/types";

export interface XlsxColumn {
  name: string;
  type?: ColumnType;
  /** How its numbers are written: a format of the grids, or an Excel format code ("#,##0.00"). */
  format?: ColumnFormatSpec | string;
  width?: number;
}

export interface XlsxFreeCell {
  address: string;
  value: CellValue;
  /** An Excel format code, such as 0.0% or yyyy-mm-dd. */
  format?: string;
  bold?: boolean;
}

export interface XlsxSheet {
  /** At most 31 characters, without : \ / ? * [ ]. */
  name: string;
  columns: XlsxColumn[];
  rows: readonly (readonly CellValue[])[];
  /** Where the table begins: A1 when not given. */
  startCell?: string;
  header?: boolean;
  freezeHeader?: boolean;
  autofilter?: boolean;
  autoSize?: boolean;
  /** A line of text above the table, in bold. */
  title?: string;
  /** Colour of the header row, as #RRGGBB. */
  headerFill?: string;
  /** Cells written one by one, anywhere on the sheet. */
  cells?: XlsxFreeCell[];
}

export interface XlsxProperties {
  title?: string;
  creator?: string;
  subject?: string;
  keywords?: string;
  description?: string;
  category?: string;
}

// ── addresses ─────────────────────────────────────────────────────────────────

export function columnLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function parseAddress(address: string): { col: number; row: number } {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(address.trim());
  if (!m) throw new Error(`"${address}" is not a cell address. Write it like B3.`);
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: Number(m[2]) - 1 };
}

export const addressOf = (col: number, row: number): string => `${columnLetters(col)}${row + 1}`;

// ── formats ───────────────────────────────────────────────────────────────────

/** A date pattern of the grids as Excel writes it (YYYY-MM-DD becomes yyyy-mm-dd). */
export function excelDatePattern(pattern: string): string {
  return pattern.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|HH|hh|mm|ss|A/g, (t) => ({ YYYY: "yyyy", YY: "yy", MMMM: "mmmm", MMM: "mmm", MM: "mm", M: "m", DD: "dd", D: "d", HH: "hh", hh: "hh", mm: "mm", ss: "ss", A: "AM/PM" })[t] ?? t);
}

/** The Excel format code for a column's format; null when the cells are written as they are. */
export function excelFormatOf(format: ColumnFormatSpec | string | undefined, type?: ColumnType): string | null {
  if (typeof format === "string") return format;
  if (!format) return type === "datetime" ? "yyyy-mm-dd" : null;
  if (format.pattern) return format.pattern;
  const decimals = (n: number | undefined, fallback: number) => ((n ?? fallback) > 0 ? `.${"0".repeat(n ?? fallback)}` : "");
  const grouping = format.thousandsSeparator === false ? "0" : "#,##0";
  switch (format.kind) {
    case "currency": {
      const symbol = `"${(format.currencySymbol ?? "$").replace(/"/g, "")}"`;
      const number = `${grouping}${decimals(format.decimalPlaces, 2)}`;
      return format.currencyPosition === "after" ? `${number}\\ ${symbol}` : `${symbol}${number}`;
    }
    case "percentage": {
      const stored = format.percentageStored === "percent" || (format.percentageStored !== "fraction" && !!format.percentageAlreadyScaled);
      return stored ? `0${decimals(format.decimalPlaces, 1)}"%"` : `0${decimals(format.decimalPlaces, 1)}%`;
    }
    case "number": return `${grouping}${decimals(format.decimalPlaces, 0)}`;
    case "scientific": return `0${decimals(format.decimalPlaces, 2)}E+00`;
    case "date": return excelDatePattern(format.dateFormat && format.dateFormat !== "locale" ? format.dateFormat : "YYYY-MM-DD");
    case "datetime": return `${excelDatePattern(format.dateFormat && format.dateFormat !== "locale" ? format.dateFormat : "YYYY-MM-DD")} ${excelDatePattern(format.timeFormat ?? "HH:mm")}`;
    case "time": return excelDatePattern(format.timeFormat ?? "HH:mm");
    case "text": return "@";
    default: return null;
  }
}

/** Excel's serial number for a moment: days since 1899-12-30. */
export const serialOf = (ms: number): number => ms / 864e5 + 25569;

function momentOf(value: CellValue): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : /(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(t) ? null : t;
}

// ── styles ────────────────────────────────────────────────────────────────────

interface StyleKey {
  numFmt?: string | null;
  bold?: boolean;
  fill?: string | null;
  color?: string | null;
}

/** Where the styles of a workbook that already has some begin, so ours are added after them. */
interface StyleBase {
  xfs: number;
  fonts: number;
  fills: number;
  numFmt: number;
}

class Styles {
  private readonly keys: StyleKey[] = [{}];
  private readonly formats = new Map<string, number>();
  private readonly fills: string[] = [];
  private readonly fonts: { bold: boolean; color: string | null }[] = [{ bold: false, color: null }];
  constructor(private readonly base: StyleBase | null = null) {}

  /** The style number for a look. In a workbook that has styles, the plain look is its own first style. */
  index(key: StyleKey): number {
    const norm: StyleKey = { numFmt: key.numFmt ?? null, bold: !!key.bold, fill: key.fill ?? null, color: key.color ?? null };
    const found = this.keys.findIndex((k) => (k.numFmt ?? null) === norm.numFmt && !!k.bold === norm.bold && (k.fill ?? null) === norm.fill && (k.color ?? null) === norm.color);
    if (found >= 0) return this.base && found > 0 ? this.base.xfs + found - 1 : found;
    this.keys.push(norm);
    if (norm.numFmt && !BUILT_IN_FORMATS[norm.numFmt] && !this.formats.has(norm.numFmt)) this.formats.set(norm.numFmt, (this.base?.numFmt ?? 163) + 1 + this.formats.size);
    if (norm.fill && !this.fills.includes(norm.fill)) this.fills.push(norm.fill);
    if (!this.fonts.some((f) => f.bold === norm.bold && f.color === norm.color)) this.fonts.push({ bold: norm.bold!, color: norm.color! });
    return this.base ? this.base.xfs + this.keys.length - 2 : this.keys.length - 1;
  }

  private fontXml(f: { bold: boolean; color: string | null }): string {
    return `<font>${f.bold ? "<b/>" : ""}<sz val="11"/>${f.color ? `<color rgb="FF${f.color}"/>` : ""}<name val="Calibri"/><family val="2"/></font>`;
  }

  private xfXml(k: StyleKey): string {
    const numFmtId = k.numFmt ? (BUILT_IN_FORMATS[k.numFmt] ?? this.formats.get(k.numFmt) ?? 0) : 0;
    const fontIndex = this.fonts.findIndex((f) => f.bold === !!k.bold && f.color === (k.color ?? null));
    const fontId = (this.base ? this.base.fonts : 0) + fontIndex;
    const fillId = k.fill ? (this.base ? this.base.fills : 2) + this.fills.indexOf(k.fill) : 0;
    return `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ""}${fontId ? ' applyFont="1"' : ""}${fillId ? ' applyFill="1"' : ""}/>`;
  }

  private fillXml(c: string): string {
    return `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor indexed="64"/></patternFill></fill>`;
  }

  xml(): string {
    const numFmts = [...this.formats.entries()].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join("");
    const fills = `<fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${this.fills.map((c) => this.fillXml(c)).join("")}`;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${numFmts ? `<numFmts count="${this.formats.size}">${numFmts}</numFmts>` : ""}<fonts count="${this.fonts.length}">${this.fonts.map((f) => this.fontXml(f)).join("")}</fonts><fills count="${2 + this.fills.length}">${fills}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.keys.length}">${this.keys.map((k) => this.xfXml(k)).join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }

  /** What to add to a workbook's own styles: new number formats, fonts, fills and cell formats, with the numbers they were given after the ones already there. */
  addTo(styles: string): string {
    const base = this.base!;
    const count = (re: RegExp, add: number, text: string) => text.replace(re, (_m, n: string) => _m.replace(n, String(Number(n) + add)));
    let out = styles;
    if (this.formats.size > 0) {
      const fragment = [...this.formats.entries()].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join("");
      out = /<numFmts\b/.test(out)
        ? count(/<numFmts\b[^>]*count="(\d+)"/, this.formats.size, out).replace("</numFmts>", `${fragment}</numFmts>`)
        : out.replace(/(<styleSheet\b[^>]*>)/, `$1<numFmts count="${this.formats.size}">${fragment}</numFmts>`);
    }
    const fonts = this.fonts.map((f) => this.fontXml(f)).join("");
    out = count(/<fonts\b[^>]*count="(\d+)"/, this.fonts.length, out).replace("</fonts>", `${fonts}</fonts>`);
    if (this.fills.length > 0) out = count(/<fills\b[^>]*count="(\d+)"/, this.fills.length, out).replace("</fills>", `${this.fills.map((c) => this.fillXml(c)).join("")}</fills>`);
    const xfs = this.keys.slice(1).map((k) => this.xfXml(k)).join("");
    out = count(/<cellXfs\b[^>]*count="(\d+)"/, this.keys.length - 1, out).replace("</cellXfs>", `${xfs}</cellXfs>`);
    void base;
    return out;
  }
}

const BUILT_IN_FORMATS: Record<string, number> = { General: 0, "0": 1, "0.00": 2, "#,##0": 3, "#,##0.00": 4, "0%": 9, "0.00%": 10, "0.00E+00": 11, "mm-dd-yy": 14, "d-mmm-yy": 15, "h:mm": 20, "h:mm:ss": 21, "m/d/yy h:mm": 22, "@": 49 };

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Text that goes in a cell: characters XML cannot hold are left out. */
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");

export function sheetNameOk(name: string): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, "_").replace(/^'+|'+$/g, "").trim();
  return (cleaned || "Sheet1").slice(0, 31);
}

// ── writing a workbook ────────────────────────────────────────────────────────

interface Cell {
  col: number;
  row: number;
  xml: string;
}

const textCell = (ref: string, s: number, text: string): string => `<c r="${ref}"${s ? ` s="${s}"` : ""} t="inlineStr"><is><t xml:space="preserve">${esc(clean(text))}</t></is></c>`;
const numberCell = (ref: string, s: number, n: number): string => `<c r="${ref}"${s ? ` s="${s}"` : ""}><v>${Number.isInteger(n) ? n : String(n)}</v></c>`;
const boolCell = (ref: string, s: number, b: boolean): string => `<c r="${ref}"${s ? ` s="${s}"` : ""} t="b"><v>${b ? 1 : 0}</v></c>`;

/** A cell of any value; `date` writes a moment as an Excel date. */
export function cellXml(ref: string, style: number, value: CellValue | undefined, date: boolean): string | null {
  if (value === null || value === undefined || (typeof value === "number" && Number.isNaN(value)) || value === "") return style ? `<c r="${ref}" s="${style}"/>` : null;
  if (date && typeof value !== "boolean") {
    const ms = momentOf(value);
    if (ms !== null) return numberCell(ref, style, serialOf(ms));
  }
  if (typeof value === "number") return Number.isFinite(value) ? numberCell(ref, style, value) : textCell(ref, style, String(value));
  if (typeof value === "boolean") return boolCell(ref, style, value);
  return textCell(ref, style, value);
}

function sheetXml(sheet: XlsxSheet, styles: Styles): string {
  const start = parseAddress(sheet.startCell ?? "A1");
  const header = sheet.header !== false;
  const headerStyle = styles.index({ bold: true, fill: (sheet.headerFill ?? "#D9E1F2").replace("#", "").toUpperCase() });
  const titleStyle = styles.index({ bold: true });
  const cells: Cell[] = [];
  let row = start.row;
  const widths: number[] = sheet.columns.map((c) => Math.max(c.name.length, 4));
  if (sheet.title) {
    cells.push({ col: start.col, row, xml: textCell(addressOf(start.col, row), titleStyle, sheet.title) });
    row++;
  }
  const headerRow = row;
  if (header) {
    sheet.columns.forEach((c, i) => cells.push({ col: start.col + i, row, xml: textCell(addressOf(start.col + i, row), headerStyle, c.name) }));
    row++;
  }
  const dataStart = row;
  const formats = sheet.columns.map((c) => excelFormatOf(c.format, c.type));
  const dateColumn = sheet.columns.map((c) => c.type === "datetime");
  const styleOf = sheet.columns.map((c, i) => styles.index({ numFmt: formats[i] }));
  sheet.rows.forEach((values, r) => {
    sheet.columns.forEach((c, i) => {
      const v = values[i];
      const xml = cellXml(addressOf(start.col + i, dataStart + r), styleOf[i], v, dateColumn[i]);
      if (xml) cells.push({ col: start.col + i, row: dataStart + r, xml });
      if (r < 200 && v !== null && v !== undefined) widths[i] = Math.max(widths[i], dateColumn[i] ? 12 : String(typeof v === "number" ? v.toLocaleString("en-US") : v).length);
    });
  });
  const lastRow = Math.max(dataStart + sheet.rows.length - 1, header ? headerRow : dataStart);
  for (const free of sheet.cells ?? []) {
    const at = parseAddress(free.address);
    const s = styles.index({ numFmt: free.format ?? null, bold: free.bold });
    const xml = cellXml(free.address.toUpperCase().replace(/\$/g, ""), s, free.value, false);
    if (xml) cells.push({ col: at.col, row: at.row, xml });
  }
  // rows in order, cells in order; a free cell written over a table cell wins
  const byRow = new Map<number, Map<number, string>>();
  for (const c of cells) {
    if (!byRow.has(c.row)) byRow.set(c.row, new Map());
    byRow.get(c.row)!.set(c.col, c.xml);
  }
  const rowsXml = [...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([r, cols]) => `<row r="${r + 1}">${[...cols.entries()].sort((a, b) => a[0] - b[0]).map(([, xml]) => xml).join("")}</row>`).join("");
  const maxCol = Math.max(start.col + sheet.columns.length - 1, ...(sheet.cells ?? []).map((c) => parseAddress(c.address).col), start.col);
  const maxRow = Math.max(lastRow, ...(sheet.cells ?? []).map((c) => parseAddress(c.address).row));
  const minCol = Math.min(start.col, ...(sheet.cells ?? []).map((c) => parseAddress(c.address).col));
  const minRow = Math.min(start.row, ...(sheet.cells ?? []).map((c) => parseAddress(c.address).row));
  const dimension = `${addressOf(minCol, minRow)}:${addressOf(maxCol, maxRow)}`;
  const freeze = sheet.freezeHeader && header ? `<pane ySplit="${headerRow + 1}" topLeftCell="A${headerRow + 2}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>` : "";
  const cols = sheet.columns.map((c, i) => ({ c, i, w: c.width ?? (sheet.autoSize ? Math.min(60, widths[i] + 2) : undefined) })).filter((x) => x.w !== undefined);
  const colsXml = cols.length > 0 ? `<cols>${cols.map(({ i, w }) => `<col min="${start.col + i + 1}" max="${start.col + i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
  const filter = sheet.autofilter && header ? `<autoFilter ref="${addressOf(start.col, headerRow)}:${addressOf(start.col + sheet.columns.length - 1, Math.max(headerRow, lastRow))}"/>` : "";
  const merges = sheet.title && sheet.columns.length > 1 ? `<mergeCells count="1"><mergeCell ref="${addressOf(start.col, start.row)}:${addressOf(start.col + sheet.columns.length - 1, start.row)}"/></mergeCells>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="${dimension}"/><sheetViews><sheetView workbookViewId="0">${freeze}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${colsXml}<sheetData>${rowsXml}</sheetData>${filter}${merges}</worksheet>`;
}

function propertiesXml(p: XlsxProperties): string {
  const tag = (name: string, v: string | undefined) => (v ? `<${name}>${esc(clean(v))}</${name}>` : "");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${tag("dc:title", p.title)}${tag("dc:subject", p.subject)}${tag("dc:creator", p.creator ?? "DLWAY")}${tag("cp:keywords", p.keywords)}${tag("dc:description", p.description)}${tag("cp:category", p.category)}</cp:coreProperties>`;
}

/** The workbook as the bytes of an .xlsx file. */
export function writeXlsx(sheets: readonly XlsxSheet[], properties: XlsxProperties = {}): Uint8Array {
  if (sheets.length === 0) throw new Error("A workbook needs at least one sheet.");
  const styles = new Styles();
  const used = new Set<string>();
  const named = sheets.map((s) => {
    let name = sheetNameOk(s.name);
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${sheetNameOk(s.name).slice(0, 28)} ${n}`;
    used.add(name.toLowerCase());
    return { ...s, name };
  });
  const sheetFiles = named.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, strToU8(sheetXml(s, styles))] as const);
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`),
    "docProps/core.xml": strToU8(propertiesXml(properties)),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${named.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    "xl/styles.xml": strToU8(styles.xml()),
  };
  for (const [path, bytes] of sheetFiles) files[path] = bytes;
  return zipSync(files, { level: 6 });
}

// ── filling in a template ─────────────────────────────────────────────────────

export interface TemplateTable {
  startCell: string;
  columns: string[];
  rows: readonly (readonly CellValue[])[];
  /** The first row of the table is the column names. */
  header?: boolean;
  /** The row (0 is the first) whose cells give the look of the rows written: the first row of the table when not given. */
  styleFromRow?: number;
}

export interface TemplateFill {
  /** The sheet by name, or by its place (1 is the first). */
  sheet: string | number;
  /** Values for cells, by address. A cell keeps the look the template gave it. */
  cells?: Record<string, CellValue>;
  table?: TemplateTable;
}

/** The text of a placeholder in a template sheet: a cell whose text is {{name}} takes the value of `name`. */
export type TemplateValues = Record<string, CellValue>;

const attr = (tag: string, name: string): string | null => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

function sheetPathOf(files: Record<string, Uint8Array>, which: string | number): string {
  const book = strFromU8(files["xl/workbook.xml"] ?? new Uint8Array());
  const rels = strFromU8(files["xl/_rels/workbook.xml.rels"] ?? new Uint8Array());
  const sheets = [...book.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => ({ name: attr(m[0], "name") ?? "", rid: attr(m[0], "r:id") ?? "" }));
  const found = typeof which === "number" ? sheets[which - 1] : sheets.find((s) => unesc(s.name).toLowerCase() === which.toLowerCase());
  if (!found) throw new Error(`The template has no sheet ${typeof which === "number" ? `number ${which}` : `called "${which}"`}. It has: ${sheets.map((s) => unesc(s.name)).join(", ") || "none"}.`);
  const rel = [...rels.matchAll(/<Relationship\b[^>]*\/>/g)].map((m) => m[0]).find((r) => attr(r, "Id") === found.rid);
  const target = rel ? attr(rel, "Target") : null;
  if (!target) throw new Error(`The template's sheet "${unesc(found.name)}" is not linked to a file.`);
  return target.startsWith("/") ? target.slice(1) : `xl/${target}`;
}

const unesc = (s: string): string => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

interface ParsedRow {
  attrs: string;
  cells: Map<number, { attrs: string; inner: string; style: string | null }>;
}

function parseSheetData(xml: string): { before: string; after: string; rows: Map<number, ParsedRow> } {
  const open = xml.search(/<sheetData\b/);
  if (open < 0) throw new Error("The template sheet has no data part.");
  const selfClosed = /<sheetData\b[^>]*\/>/.exec(xml);
  const close = xml.indexOf("</sheetData>");
  const before = xml.slice(0, open);
  const after = selfClosed && selfClosed.index === open ? xml.slice(open + selfClosed[0].length) : xml.slice(close + "</sheetData>".length);
  const body = selfClosed && selfClosed.index === open ? "" : xml.slice(xml.indexOf(">", open) + 1, close);
  const rows = new Map<number, ParsedRow>();
  for (const m of body.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(m[1], "r"));
    const cells = new Map<number, { attrs: string; inner: string; style: string | null }>();
    for (const c of (m[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], "r");
      if (!ref) continue;
      cells.set(parseAddress(ref).col, { attrs: c[1], inner: c[2] ?? "", style: attr(c[1], "s") });
    }
    rows.set(r - 1, { attrs: m[1].replace(/\sr="[^"]*"/, "").replace(/\sspans="[^"]*"/, ""), cells });
  }
  return { before, after, rows };
}

/**
 * Writes values into the cells of a template workbook and gives back the bytes of a workbook. Everything else in the template is kept exactly: the look of each cell (a cell that has no value yet
 * still has the style the template gave it, and a table written down a column takes the style of its first row), the other sheets, images, headers and footers, formulas (worked out again when the
 * file is opened).
 */
export function fillTemplate(template: Uint8Array, fills: readonly TemplateFill[]): Uint8Array {
  const files = unzipSync(template);
  const patched = new Map<string, { before: string; after: string; rows: Map<number, ParsedRow> }>();
  for (const fill of fills) {
    const path = sheetPathOf(files, fill.sheet);
    if (!patched.has(path)) patched.set(path, parseSheetData(strFromU8(files[path])));
    const sheet = patched.get(path)!;
    const put = (col: number, row: number, value: CellValue | undefined, styleFrom?: string | null) => {
      if (!sheet.rows.has(row)) sheet.rows.set(row, { attrs: "", cells: new Map() });
      const r = sheet.rows.get(row)!;
      const existing = r.cells.get(col);
      const style = existing?.style ?? styleFrom ?? null;
      const s = style ? Number(style) : 0;
      const ref = addressOf(col, row);
      const xml = cellXml(ref, s, value, false) ?? `<c r="${ref}"${s ? ` s="${s}"` : ""}/>`;
      const attrsMatch = /^<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)$/.exec(xml)!;
      r.cells.set(col, { attrs: attrsMatch[1], inner: attrsMatch[2] ?? "", style });
    };
    for (const [address, value] of Object.entries(fill.cells ?? {})) {
      const at = parseAddress(address);
      put(at.col, at.row, value);
    }
    if (fill.table) {
      const start = parseAddress(fill.table.startCell);
      let row = start.row;
      const styleOfColumn: (string | null)[] = fill.table.columns.map((_, i) => sheet.rows.get(fill.table!.styleFromRow ?? (fill.table!.header === false ? start.row : start.row + 1))?.cells.get(start.col + i)?.style ?? null);
      if (fill.table.header !== false) {
        fill.table.columns.forEach((name, i) => put(start.col + i, row, name, sheet.rows.get(start.row)?.cells.get(start.col + i)?.style));
        row++;
      }
      for (const values of fill.table.rows) {
        fill.table.columns.forEach((_, i) => put(start.col + i, row, values[i], styleOfColumn[i]));
        row++;
      }
    }
  }
  for (const [path, sheet] of patched) {
    const rowsXml = [...sheet.rows.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([r, row]) => `<row r="${r + 1}"${row.attrs}>${[...row.cells.entries()].sort((a, b) => a[0] - b[0]).map(([col, c]) => {
        const attrsNoRef = c.attrs.replace(/\sr="[^"]*"/, "");
        return c.inner === "" ? `<c r="${addressOf(col, r)}"${attrsNoRef}/>` : `<c r="${addressOf(col, r)}"${attrsNoRef}>${c.inner}</c>`;
      }).join("")}</row>`)
      .join("");
    const maxRow = Math.max(0, ...sheet.rows.keys());
    const maxCol = Math.max(0, ...[...sheet.rows.values()].flatMap((r) => [...r.cells.keys()]));
    const before = sheet.before.replace(/<dimension\b[^>]*\/>/, `<dimension ref="A1:${addressOf(maxCol, maxRow)}"/>`);
    files[path] = strToU8(`${before}<sheetData>${rowsXml}</sheetData>${sheet.after}`);
  }
  // formulas are worked out again when the file opens; a calculation chain that names cells that now hold values would make Excel repair the file
  if (files["xl/calcChain.xml"]) {
    delete files["xl/calcChain.xml"];
    if (files["[Content_Types].xml"]) files["[Content_Types].xml"] = strToU8(strFromU8(files["[Content_Types].xml"]).replace(/<Override\b[^>]*calcChain[^>]*\/>/g, ""));
    if (files["xl/_rels/workbook.xml.rels"]) files["xl/_rels/workbook.xml.rels"] = strToU8(strFromU8(files["xl/_rels/workbook.xml.rels"]).replace(/<Relationship\b[^>]*calcChain[^>]*\/>/g, ""));
  }
  if (files["xl/workbook.xml"]) {
    let book = strFromU8(files["xl/workbook.xml"]);
    book = /<calcPr\b[^>]*\/>/.test(book) ? book.replace(/<calcPr\b([^>]*?)\/>/, (_m, a: string) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, "")} fullCalcOnLoad="1"/>`) : book.replace("</workbook>", `<calcPr fullCalcOnLoad="1"/></workbook>`);
    files["xl/workbook.xml"] = strToU8(book);
  }
  return zipSync(files, { level: 6 });
}

// ── adding to a workbook that exists ───────────────────────────────────────────

export type SheetMode = "add" | "replace" | "append-rows";

const countOf = (xml: string, tag: string): number => Number(new RegExp(`<${tag}\\b[^>]*count="(\\d+)"`).exec(xml)?.[1] ?? 0);

/**
 * Puts a table into a workbook that already exists and keeps everything in it: another sheet (a name that is taken gets a number), a sheet of the same name written again from the start
 * ("replace"), or rows added under the last row of that sheet ("append-rows", which also takes the look of the last row). The look the table is written with is added to the workbook's own styles.
 */
export function addSheet(existing: Uint8Array, sheet: XlsxSheet, mode: SheetMode = "add"): { bytes: Uint8Array; sheetName: string; action: "added" | "replaced" | "appended" } {
  const files = unzipSync(existing);
  const book = strFromU8(files["xl/workbook.xml"] ?? new Uint8Array());
  if (!book) throw new Error("The file is not an Excel workbook (it has no workbook part).");
  const sheetTags = [...book.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => ({ tag: m[0], name: unesc(attr(m[0], "name") ?? ""), id: Number(attr(m[0], "sheetId") ?? 0), rid: attr(m[0], "r:id") ?? "" }));
  const name = sheetNameOk(sheet.name);
  const same = sheetTags.find((s) => s.name.toLowerCase() === name.toLowerCase());

  if (same && mode === "append-rows") {
    const path = sheetPathOf(files, same.name);
    const parsed = parseSheetData(strFromU8(files[path]));
    const last = Math.max(-1, ...[...parsed.rows.entries()].filter(([, r]) => r.cells.size > 0).map(([r]) => r));
    const start = parseAddress(sheet.startCell ?? "A1");
    const filled = fillTemplate(existing, [{ sheet: same.name, table: { startCell: addressOf(start.col, last + 1), columns: sheet.columns.map((c) => c.name), rows: sheet.rows, header: false, styleFromRow: last } }]);
    return { bytes: filled, sheetName: same.name, action: "appended" };
  }

  const stylesPath = "xl/styles.xml";
  const stylesXml = files[stylesPath] ? strFromU8(files[stylesPath]) : null;
  const base: StyleBase | null = stylesXml ? { xfs: countOf(stylesXml, "cellXfs"), fonts: countOf(stylesXml, "fonts"), fills: countOf(stylesXml, "fills"), numFmt: Math.max(163, ...[...stylesXml.matchAll(/numFmtId="(\d+)"\s+formatCode/g)].map((m) => Number(m[1]))) } : null;
  const styles = new Styles(base);
  let finalName = name;
  if (same && mode === "replace") finalName = same.name;
  else for (let n = 2; sheetTags.some((s) => s.name.toLowerCase() === finalName.toLowerCase()); n++) finalName = `${name.slice(0, 28)} ${n}`;
  const xml = sheetXml({ ...sheet, name: finalName }, styles);

  if (same && mode === "replace") {
    files[sheetPathOf(files, same.name)] = strToU8(xml);
  } else {
    const rels = strFromU8(files["xl/_rels/workbook.xml.rels"] ?? new Uint8Array());
    const used = new Set(Object.keys(files).map((p) => /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(p)?.[1]).filter(Boolean).map(Number));
    let number = 1;
    while (used.has(number)) number++;
    const rid = `rId${Math.max(0, ...[...rels.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]))) + 1}`;
    files[`xl/worksheets/sheet${number}.xml`] = strToU8(xml);
    files["xl/workbook.xml"] = strToU8(book.replace("</sheets>", `<sheet name="${esc(finalName)}" sheetId="${Math.max(0, ...sheetTags.map((s) => s.id)) + 1}" r:id="${rid}"/></sheets>`));
    files["xl/_rels/workbook.xml.rels"] = strToU8(rels.replace("</Relationships>", `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${number}.xml"/></Relationships>`));
    const types = strFromU8(files["[Content_Types].xml"] ?? new Uint8Array());
    files["[Content_Types].xml"] = strToU8(types.replace("</Types>", `<Override PartName="/xl/worksheets/sheet${number}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`));
  }
  if (stylesXml && base) files[stylesPath] = strToU8(styles.addTo(stylesXml));
  else if (!stylesXml) {
    // a workbook with no styles part gets ours
    files[stylesPath] = strToU8(styles.xml());
    const types = strFromU8(files["[Content_Types].xml"] ?? new Uint8Array());
    files["[Content_Types].xml"] = strToU8(types.replace("</Types>", `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`));
    const rels = strFromU8(files["xl/_rels/workbook.xml.rels"] ?? new Uint8Array());
    files["xl/_rels/workbook.xml.rels"] = strToU8(rels.replace("</Relationships>", `<Relationship Id="rId${Math.max(0, ...[...rels.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]))) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`));
  }
  return { bytes: zipSync(files, { level: 6 }), sheetName: finalName, action: same && mode === "replace" ? "replaced" : "added" };
}
