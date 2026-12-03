// lib/export/dashboardPdf.ts
// A dashboard as a PDF: each page of the dashboard is a page of the file, drawn from a picture of it (the dashboard is drawn by charts in frames, so a picture is what can be printed), fitted to the
// paper with its name above and the page number below, the sensitivity label on every page, and the comments left on the dashboard as pages of text at the end when asked. Pages marked hidden are
// left out, and so are all but the open page when only the current view is wanted.
import { fitText, PdfDocument, textWidth, type PaperSize, type RgbImage } from "./pdf";
import { formatDateUtc } from "./csv";

export interface DashboardPageImage {
  id: string;
  name: string;
  hidden?: boolean;
  image: RgbImage;
}

export interface DashboardPdfOptions {
  title?: string;
  author?: string;
  /** A sensitivity label, at the top of every page and in the keywords. */
  label?: string;
  paper?: PaperSize;
  /** "current" prints only the page in `currentPageId`; "all" prints every page that is not hidden. */
  scope?: "current" | "all";
  currentPageId?: string;
  /** Print hidden pages too. */
  includeHidden?: boolean;
  /** Lines of text for pages after the dashboard (the comments, say), under this heading. */
  appendix?: { heading: string; lines: string[] };
  now?: Date;
}

export interface DashboardPdfResult {
  bytes: Uint8Array;
  pages: number;
  /** The dashboard pages that are in the file, in order. */
  included: string[];
  /** The ones left out, with why. */
  left: { name: string; why: "hidden" | "not the open page" }[];
}

/** RGBA pixels (a canvas's image data) as the RGB a PDF holds, with transparent pixels shown on white. */
export function rgbFromRgba(data: ArrayLike<number>, width: number, height: number): RgbImage {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, o = 0; i < width * height; i++, o += 3) {
    const a = data[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) rgb[o + c] = Math.round(data[i * 4 + c] * a + 255 * (1 - a));
  }
  return { width, height, rgb };
}

export function dashboardPdf(pages: readonly DashboardPageImage[], options: DashboardPdfOptions = {}): DashboardPdfResult {
  const left: DashboardPdfResult["left"] = [];
  const chosen = pages.filter((p) => {
    if (p.hidden && !options.includeHidden) { left.push({ name: p.name, why: "hidden" }); return false; }
    if (options.scope === "current" && p.id !== options.currentPageId) { left.push({ name: p.name, why: "not the open page" }); return false; }
    return true;
  });
  if (chosen.length === 0) throw new Error("There is no page to put in the PDF: every page is hidden, or the open page was not found.");
  const doc = new PdfDocument({ paper: options.paper, orientation: "landscape", title: options.title ?? "Dashboard", author: options.author, subject: options.label ? `Sensitivity: ${options.label}` : undefined, keywords: options.label ? `Sensitivity: ${options.label}` : undefined });
  const date = formatDateUtc((options.now ?? new Date()).getTime(), "YYYY-MM-DD");
  const total = chosen.length + (options.appendix ? Math.max(1, Math.ceil(options.appendix.lines.length / 48)) : 0);
  const margin = 36;
  chosen.forEach((p, n) => {
    const page = doc.addPage();
    const top = margin + (options.label ? 14 : 0) + 18;
    const room = { w: doc.pageWidth - margin * 2, h: doc.pageHeight - top - margin - 14 };
    const scale = Math.min(room.w / p.image.width, room.h / p.image.height);
    const w = p.image.width * scale;
    const h = p.image.height * scale;
    if (options.label) page.text(doc.pageWidth / 2, margin - 8, options.label, { size: 10, bold: true, color: "#b91c1c", align: "center" });
    page.text(margin, top - 8, fitText(p.name, room.w - 120, 12, true), { size: 12, bold: true });
    page.text(doc.pageWidth - margin, top - 8, date, { size: 8, color: "#64748b", align: "right" });
    page.image(margin + (room.w - w) / 2, top, w, h, p.image);
    page.text(doc.pageWidth / 2, doc.pageHeight - margin + 4, `Page ${n + 1} of ${total}`, { size: 8, color: "#64748b", align: "center" });
  });
  if (options.appendix) {
    const perPage = 48;
    for (let start = 0, n = chosen.length; start < Math.max(1, options.appendix.lines.length); start += perPage, n++) {
      const page = doc.addPage();
      if (options.label) page.text(doc.pageWidth / 2, margin - 8, options.label, { size: 10, bold: true, color: "#b91c1c", align: "center" });
      page.text(margin, margin + 18, options.appendix.heading, { size: 13, bold: true });
      options.appendix.lines.slice(start, start + perPage).forEach((line, i) => page.text(margin, margin + 40 + i * 12, fitText(line, doc.pageWidth - margin * 2, 8), { size: 8 }));
      page.text(doc.pageWidth / 2, doc.pageHeight - margin + 4, `Page ${n + 1} of ${total}`, { size: 8, color: "#64748b", align: "center" });
    }
  }
  void textWidth;
  return { bytes: doc.save(), pages: doc.pages.length, included: chosen.map((p) => p.name), left };
}
