import mammoth from "mammoth";
import { buildDocumentTable, type ParsedTable } from "./documentRows";

/** Extracts paragraph-level text from a .docx file. */
export async function parseDocx(buffer: ArrayBuffer, fileName: string): Promise<ParsedTable> {
  const { value } = await mammoth.extractRawText({ arrayBuffer: buffer });
  const paragraphs = value
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const rows = paragraphs.map((text, i) => ({
    doc_id: fileName,
    source_file: fileName,
    location: `paragraph ${i + 1}`,
    text,
  }));
  return buildDocumentTable(rows);
}
