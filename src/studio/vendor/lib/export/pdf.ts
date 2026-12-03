// lib/export/pdf.ts
// A PDF writer for what the tool hands to people who print: pages of text, lines, boxes and pictures, in the PDF's own standard fonts (Helvetica and Helvetica Bold, so nothing is embedded and the
// file stays small), with the title, author and keywords in the document's information (which is where a sensitivity label travels). Text is Latin script: a character the standard fonts do not
// have is written as "?". Pictures are raw RGB, deflated; the pages of a dashboard are pictures, the pages of a table are drawn text.
import { strToU8, unzlibSync, zlibSync } from "fflate";

export type PaperSize = "A4" | "A3" | "A5" | "Letter" | "Legal";
export const PAPER: Record<PaperSize, [number, number]> = { A4: [595.28, 841.89], A3: [841.89, 1190.55], A5: [419.53, 595.28], Letter: [612, 792], Legal: [612, 1008] };

export interface PdfInfo {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
}

export interface PdfOptions extends PdfInfo {
  paper?: PaperSize;
  orientation?: "portrait" | "landscape";
  /** Page size in points, overriding the paper. */
  size?: [number, number];
}

// Helvetica and Helvetica-Bold widths of the characters 32..126, in thousandths of the font size (Adobe's metrics).
const W_REGULAR = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

/** What the standard fonts have beyond ASCII: Latin-1 as it is, and the typographic characters of Windows-1252. */
const CP1252: Record<number, number> = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };

/** The bytes of a text in the fonts' encoding (WinAnsi); a character they do not have becomes "?". */
export function winAnsi(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 9) out.push(32);
    else if (code >= 32 && code <= 126) out.push(code);
    else if (code >= 160 && code <= 255) out.push(code);
    else if (CP1252[code] !== undefined) out.push(CP1252[code]);
    else if (code === 160 || code === 0x202f) out.push(32);
    else out.push(63);
  }
  return out;
}

/** The width of a text in points. */
export function textWidth(text: string, size: number, bold = false): number {
  const table = bold ? W_BOLD : W_REGULAR;
  let units = 0;
  for (const b of winAnsi(text)) units += b >= 32 && b <= 126 ? table[b - 32] : 556;
  return (units * size) / 1000;
}

/** The longest start of a text that fits the width, with an ellipsis when it was cut. */
export function fitText(text: string, width: number, size: number, bold = false): string {
  if (textWidth(text, size, bold) <= width) return text;
  const ellipsis = "...";
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(text.slice(0, mid) + ellipsis, size, bold) <= width) lo = mid;
    else hi = mid - 1;
  }
  return lo === 0 ? "" : text.slice(0, lo) + ellipsis;
}

const num = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, ""));
const escapeText = (bytes: number[]): string => bytes.map((b) => (b === 40 || b === 41 || b === 92 ? `\\${String.fromCharCode(b)}` : b < 32 || b > 126 ? `\\${b.toString(8).padStart(3, "0")}` : String.fromCharCode(b))).join("");
const colorOps = (hex: string | undefined, stroke: boolean): string => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  const rgb = m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255) : [0, 0, 0];
  return `${rgb.map((v) => num(Math.round(v * 1000) / 1000)).join(" ")} ${stroke ? "RG" : "rg"}`;
};

export interface RgbImage {
  width: number;
  height: number;
  /** width × height × 3 bytes, row by row from the top. */
  rgb: Uint8Array;
}

export interface TextStyle {
  size?: number;
  bold?: boolean;
  color?: string;
  align?: "left" | "center" | "right";
}

export class PdfPage {
  readonly ops: string[] = [];
  readonly images: { name: string; image: RgbImage }[] = [];
  readonly links: { rect: [number, number, number, number]; uri: string }[] = [];
  constructor(readonly width: number, readonly height: number) {}

  /** Text with its baseline at y, measured from the top of the page. */
  text(x: number, y: number, text: string, style: TextStyle = {}): void {
    const size = style.size ?? 10;
    const w = textWidth(text, size, style.bold);
    const at = style.align === "right" ? x - w : style.align === "center" ? x - w / 2 : x;
    this.ops.push(`BT ${colorOps(style.color, false)} /${style.bold ? "F2" : "F1"} ${num(size)} Tf ${num(at)} ${num(this.height - y)} Td (${escapeText(winAnsi(text))}) Tj ET`);
  }

  line(x1: number, y1: number, x2: number, y2: number, style: { width?: number; color?: string } = {}): void {
    this.ops.push(`${colorOps(style.color ?? "#000000", true)} ${num(style.width ?? 0.5)} w ${num(x1)} ${num(this.height - y1)} m ${num(x2)} ${num(this.height - y2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number, style: { fill?: string; stroke?: string; lineWidth?: number } = {}): void {
    const paint = style.fill && style.stroke ? "B" : style.fill ? "f" : "S";
    this.ops.push(`${style.fill ? colorOps(style.fill, false) : ""} ${style.stroke || !style.fill ? colorOps(style.stroke ?? "#000000", true) : ""} ${num(style.lineWidth ?? 0.5)} w ${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re ${paint}`.trim());
  }

  image(x: number, y: number, w: number, h: number, image: RgbImage): void {
    if (image.rgb.length !== image.width * image.height * 3) throw new Error("The picture's bytes do not match its size.");
    const name = `Im${this.images.length + 1}`;
    this.images.push({ name, image });
    this.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(this.height - y - h)} cm /${name} Do Q`);
  }

  /** A clickable area (a web address) over a box. */
  link(x: number, y: number, w: number, h: number, uri: string): void {
    this.links.push({ rect: [x, this.height - y - h, x + w, this.height - y], uri });
  }
}

export class PdfDocument {
  readonly pages: PdfPage[] = [];
  private readonly info: PdfInfo;
  private readonly dimensions: [number, number];
  constructor(options: PdfOptions = {}) {
    this.info = { title: options.title, author: options.author, subject: options.subject, keywords: options.keywords, creator: options.creator };
    const [w, h] = options.size ?? PAPER[options.paper ?? "A4"];
    this.dimensions = options.orientation === "landscape" ? [Math.max(w, h), Math.min(w, h)] : [Math.min(w, h), Math.max(w, h)];
  }

  get pageWidth(): number { return this.dimensions[0]; }
  get pageHeight(): number { return this.dimensions[1]; }

  addPage(size?: [number, number]): PdfPage {
    const page = new PdfPage(size?.[0] ?? this.dimensions[0], size?.[1] ?? this.dimensions[1]);
    this.pages.push(page);
    return page;
  }

  /** The bytes of the file. */
  save(): Uint8Array {
    if (this.pages.length === 0) this.addPage();
    const objects: (string | Uint8Array)[] = [];
    const add = (body: string | Uint8Array): number => (objects.push(body), objects.length);
    const reserve = (): number => (objects.push(""), objects.length);
    const catalog = reserve();
    const pagesRoot = reserve();
    const regular = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const bold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const pageIds: number[] = [];
    for (const page of this.pages) {
      const imageRefs = page.images.map(({ name, image }) => {
        const data = zlibSync(image.rgb, { level: 6 });
        const header = `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`;
        const bytes = new Uint8Array(header.length + data.length + "\nendstream".length);
        bytes.set(strToU8(header), 0);
        bytes.set(data, header.length);
        bytes.set(strToU8("\nendstream"), header.length + data.length);
        return `/${name} ${add(bytes)} 0 R`;
      });
      const content = zlibSync(strToU8(page.ops.join("\n")), { level: 6 });
      const contentHeader = `<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`;
      const contentBytes = new Uint8Array(contentHeader.length + content.length + "\nendstream".length);
      contentBytes.set(strToU8(contentHeader), 0);
      contentBytes.set(content, contentHeader.length);
      contentBytes.set(strToU8("\nendstream"), contentHeader.length + content.length);
      const contentId = add(contentBytes);
      const annots = page.links.map((l) => add(`<< /Type /Annot /Subtype /Link /Rect [${l.rect.map(num).join(" ")}] /Border [0 0 0] /A << /S /URI /URI (${escapeText(winAnsi(l.uri))}) >> >>`));
      const id = add(`<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >>${imageRefs.length ? ` /XObject << ${imageRefs.join(" ")} >>` : ""} >> /Contents ${contentId} 0 R${annots.length ? ` /Annots [${annots.map((a) => `${a} 0 R`).join(" ")}]` : ""} >>`);
      pageIds.push(id);
    }
    objects[pagesRoot - 1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] >>`;
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesRoot} 0 R >>`;
    const text = (s: string | undefined): string => `(${escapeText(winAnsi(s ?? ""))})`;
    const info = add(`<< /Title ${text(this.info.title)} /Author ${text(this.info.author)} /Subject ${text(this.info.subject)} /Keywords ${text(this.info.keywords)} /Creator ${text(this.info.creator ?? "DLWAY")} /Producer (DLWAY) >>`);

    const chunks: Uint8Array[] = [];
    const offsets: number[] = [];
    let length = 0;
    const push = (bytes: Uint8Array): void => { chunks.push(bytes); length += bytes.length; };
    push(strToU8("%PDF-1.4\n%âãÏÓ\n"));
    objects.forEach((body, i) => {
      offsets.push(length);
      push(strToU8(`${i + 1} 0 obj\n`));
      push(typeof body === "string" ? strToU8(body) : body);
      push(strToU8("\nendobj\n"));
    });
    const xref = length;
    push(strToU8(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
    const out = new Uint8Array(length);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  }
}

/** The pages and text of a PDF this writer made, read back: how many pages it has, the text drawn on each, its information and how many pictures it holds (for a test, and for checking an export). */
export function readPdfText(bytes: Uint8Array): { pages: number; text: string[][]; info: Record<string, string>; images: number } {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 8192)));
  const pages = (raw.match(/\/Type \/Page\b(?!s)/g) ?? []).length;
  const info: Record<string, string> = {};
  for (const m of raw.matchAll(/\/(Title|Author|Subject|Keywords|Creator) \(((?:\\.|[^\\)])*)\)/g)) info[m[1]] = m[2].replace(/\\([()\\])/g, "$1");
  const text: string[][] = [];
  for (const m of raw.matchAll(/<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g)) {
    const start = (m.index ?? 0) + m[0].length;
    const ops = new TextDecoder("latin1").decode(unzlibSync(bytes.subarray(start, start + Number(m[1]))));
    text.push([...ops.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((t) => t[1].replace(/\\([()\\])/g, "$1").replace(/\\(\d{3})/g, (_x, o: string) => String.fromCharCode(parseInt(o, 8)))));
  }
  return { pages, text, info, images: (raw.match(/\/Subtype \/Image/g) ?? []).length };
}
