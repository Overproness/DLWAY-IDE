import { unzipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import { parseHtml } from "./html";
import { buildDocumentTable, type ParsedTable } from "./documentRows";

interface ManifestItem {
  "@id"?: string;
  "@href"?: string;
}
interface SpineItem {
  "@idref"?: string;
}

function toArray<T>(value: T | T[] | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

// Zip + XML parsing only — safe off the main thread, but chapters are rendered
// through parseHtml (DOMParser), so this must run on the main thread too.
export function parseEpub(buffer: ArrayBuffer, fileName: string): ParsedTable {
  const files = unzipSync(new Uint8Array(buffer));
  const decoder = new TextDecoder();
  const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@" });

  const containerBytes = files["META-INF/container.xml"];
  if (!containerBytes) throw new Error("Not a valid EPUB: missing META-INF/container.xml");
  const container = xml.parse(decoder.decode(containerBytes));
  const rootfile = container?.container?.rootfiles?.rootfile;
  const opfPath: string | undefined = Array.isArray(rootfile)
    ? rootfile[0]?.["@full-path"]
    : rootfile?.["@full-path"];
  if (!opfPath) throw new Error("Not a valid EPUB: missing OPF rootfile path");

  const opfBytes = files[opfPath];
  if (!opfBytes) throw new Error(`Not a valid EPUB: OPF file "${opfPath}" not found`);
  const opf = xml.parse(decoder.decode(opfBytes));
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";

  const idToHref = new Map<string, string>();
  for (const item of toArray<ManifestItem>(opf?.package?.manifest?.item)) {
    if (item["@id"] && item["@href"]) idToHref.set(item["@id"], item["@href"]);
  }

  const rows = [];
  let chapterNum = 0;
  for (const spineItem of toArray<SpineItem>(opf?.package?.spine?.itemref)) {
    const href = spineItem["@idref"] ? idToHref.get(spineItem["@idref"]) : undefined;
    if (!href) continue;
    const chapterBytes = files[opfDir + href];
    if (!chapterBytes) continue;
    chapterNum++;
    const chapterHtml = decoder.decode(chapterBytes);
    const chapterTable = parseHtml(chapterHtml, fileName);
    const textCol = chapterTable.headers.indexOf("text");
    const text = String(chapterTable.rows[0]?.[textCol] ?? "");
    rows.push({
      doc_id: fileName,
      source_file: fileName,
      location: `chapter ${chapterNum} (${href})`,
      text,
    });
  }
  return buildDocumentTable(rows);
}
