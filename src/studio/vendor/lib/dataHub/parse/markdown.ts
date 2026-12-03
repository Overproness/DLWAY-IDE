import { buildDocumentTable, type ParsedTable } from "./documentRows";

/** Splits markdown into sections at each heading line (# .. ######). */
export function parseMarkdown(text: string, fileName: string): ParsedTable {
  const sections = text.split(/\n(?=#{1,6}\s)/);
  const rows = sections
    .map((section, i) => {
      const firstLine = section.split("\n")[0]?.trim() ?? "";
      const heading = /^#{1,6}\s/.test(firstLine) ? firstLine.replace(/^#{1,6}\s*/, "") : `section ${i + 1}`;
      return { doc_id: fileName, source_file: fileName, location: heading || `section ${i + 1}`, text: section.trim() };
    })
    .filter((row) => row.text.length > 0);
  return buildDocumentTable(rows);
}
