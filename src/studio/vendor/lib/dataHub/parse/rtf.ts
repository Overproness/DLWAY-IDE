import { buildDocumentTable, type ParsedTable } from "./documentRows";

/** Best-effort RTF-to-plain-text conversion (control-word stripper, not a full RTF parser). */
export function stripRtf(rtf: string): string {
  let text = rtf;
  // Drop destination groups we don't care about (font/color tables, embedded objects, etc.)
  text = text.replace(
    /\{\\(fonttbl|colortbl|stylesheet|info|pict|object|generator)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/gi,
    "",
  );
  text = text.replace(/\\par[d]?\b\s?/g, "\n");
  text = text.replace(/\\line\b\s?/g, "\n");
  text = text.replace(/\\tab\b\s?/g, "\t");
  // Hex-escaped chars: \'e9 -> é
  text = text.replace(/\\'([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  // Remaining control words, e.g. \b, \i0, \fs24
  text = text.replace(/\\[a-zA-Z]+-?\d*\s?/g, "");
  // Remaining control symbols, e.g. \{, \}, \\
  text = text.replace(/\\[^a-zA-Z\s]/g, "");
  text = text.replace(/[{}]/g, "");
  text = text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return text;
}

export function parseRtf(rtf: string, fileName: string): ParsedTable {
  const text = stripRtf(rtf);
  return buildDocumentTable([{ doc_id: fileName, source_file: fileName, location: "document", text }]);
}
