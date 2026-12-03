// Google's own file types have no bytes of their own: they are made into an ordinary format when read ("exported"), and only some can be. Pure.

export const GOOGLE_NATIVE_PREFIX = "application/vnd.google-apps.";
export const GOOGLE_FOLDER = "application/vnd.google-apps.folder";
export const GOOGLE_SHORTCUT = "application/vnd.google-apps.shortcut";
export const GOOGLE_SHEET = "application/vnd.google-apps.spreadsheet";

/** Google's own ceiling on what an export may weigh. */
export const EXPORT_LIMIT_BYTES = 10 * 1024 * 1024;

export interface ExportChoice {
  mimeType: string;
  extension: string;
  label: string;
}

const XLSX: ExportChoice = { mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extension: ".xlsx", label: "Excel workbook, every tab" };
const CSV: ExportChoice = { mimeType: "text/csv", extension: ".csv", label: "CSV, the first tab only" };
const DOCX: ExportChoice = { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: ".docx", label: "Word document" };
const MARKDOWN: ExportChoice = { mimeType: "text/markdown", extension: ".md", label: "Markdown" };
const PDF: ExportChoice = { mimeType: "application/pdf", extension: ".pdf", label: "PDF" };
const PNG: ExportChoice = { mimeType: "image/png", extension: ".png", label: "PNG picture" };

const CHOICES: Record<string, ExportChoice[]> = {
  [GOOGLE_SHEET]: [XLSX, CSV],
  "application/vnd.google-apps.document": [DOCX, MARKDOWN],
  "application/vnd.google-apps.presentation": [PDF],
  "application/vnd.google-apps.drawing": [PNG],
};

export const isGoogleNative = (mimeType: string | undefined): boolean => !!mimeType && mimeType.startsWith(GOOGLE_NATIVE_PREFIX);

/** The formats a Google file can come in as, the default first. Empty when it cannot be read at all, or is not a Google file. */
export function exportChoices(mimeType: string | undefined): ExportChoice[] {
  return (mimeType && CHOICES[mimeType]) || [];
}

export const choiceFor = (mimeType: string | undefined, exportAs: string | undefined): ExportChoice | null => exportChoices(mimeType).find((c) => c.mimeType === exportAs) ?? null;

/** Why a Google-only file can't be read, or null when it can (or is an ordinary file). */
export function unsupportedReason(mimeType: string | undefined): string | null {
  if (!isGoogleNative(mimeType)) return null;
  if (exportChoices(mimeType).length > 0) return null;
  if (mimeType === GOOGLE_FOLDER) return "Folders can't be imported from Google Drive yet. Pick the files inside it.";
  if (mimeType === "application/vnd.google-apps.form") return "Google Forms can't be downloaded. Link the form to a Google Sheet (Responses → Link to Sheets) and pick that sheet.";
  return "Google doesn't let apps download this kind of file.";
}
