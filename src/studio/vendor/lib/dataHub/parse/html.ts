import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import { buildDocumentTable, type ParsedTable } from "./documentRows";

// DOMParser-based — must run on the main thread (no DOM in a Web Worker).
export function parseHtml(html: string, fileName: string): ParsedTable {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });

  let markdown: string;
  try {
    const reader = new Readability(doc.cloneNode(true) as Document);
    const article = reader.parse();
    markdown = article?.content ? turndown.turndown(article.content) : "";
  } catch {
    markdown = "";
  }
  if (!markdown.trim()) {
    markdown = turndown.turndown(doc.body?.innerHTML ?? html);
  }

  return buildDocumentTable([
    { doc_id: fileName, source_file: fileName, location: "document", text: markdown.trim() },
  ]);
}
