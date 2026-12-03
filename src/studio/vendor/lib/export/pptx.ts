// lib/export/pptx.ts
// A PowerPoint presentation (.pptx) made here: one slide for each page of a dashboard as a picture, or for a table as a real PowerPoint table that can be edited, each with a title, the text
// that describes a picture (for a screen reader), and bullets; the document's title, author and keywords (where a sensitivity label travels). The file is a minimal presentation — a slide master, a
// blank layout and a theme — that PowerPoint, Keynote and LibreOffice open. A presentation made this way is a copy: it does not follow the dashboard it came from.
import { strToU8, zipSync } from "fflate";
import { pngSize } from "./png";

export interface SlideSpec {
  title: string;
  /** A picture (PNG bytes), fitted under the title; `alt` is read by a screen reader. */
  image?: { png: Uint8Array; alt?: string };
  /** A table of text, drawn as a PowerPoint table. */
  table?: { columns: string[]; rows: string[][] };
  bullets?: string[];
}

export interface PptxProperties {
  title?: string;
  creator?: string;
  subject?: string;
  keywords?: string;
}

const EMU = 12700; // a point
const W = 12192000;
const H = 6858000;

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const THEME = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="DLWAY"><a:themeElements><a:clrScheme name="DLWAY"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F1F5F9"/></a:lt2><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="16A34A"/></a:accent2><a:accent3><a:srgbClr val="D97706"/></a:accent3><a:accent4><a:srgbClr val="DC2626"/></a:accent4><a:accent5><a:srgbClr val="7C3AED"/></a:accent5><a:accent6><a:srgbClr val="0891B2"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme><a:fontScheme name="DLWAY"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="DLWAY"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

const MASTER = `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
const LAYOUT = `${XML}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

const rels = (items: { id: string; type: string; target: string }[]): string =>
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map((i) => `<Relationship Id="${i.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${i.type}" Target="${i.target}"/>`).join("")}</Relationships>`;

function textBox(id: number, name: string, x: number, y: number, w: number, h: number, paragraphs: { text: string; size: number; bold?: boolean; bullet?: boolean }[]): string {
  const body = paragraphs.map((p) => `<a:p>${p.bullet ? '<a:pPr marL="285750" indent="-285750"><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/></a:pPr>' : ""}<a:r><a:rPr lang="en-US" sz="${p.size * 100}"${p.bold ? ' b="1"' : ""}/><a:t>${esc(clean(p.text))}</a:t></a:r></a:p>`).join("");
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`;
}

function tableFrame(id: number, x: number, y: number, w: number, columns: string[], rows: string[][]): string {
  const colW = Math.floor(w / Math.max(1, columns.length));
  const rowH = 330000;
  const cell = (text: string, header: boolean) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1100"${header ? ' b="1"' : ""}/><a:t>${esc(clean(text))}</a:t></a:r></a:p></a:txBody><a:tcPr>${header ? '<a:solidFill><a:srgbClr val="E2E8F0"/></a:solidFill>' : ""}</a:tcPr></a:tc>`;
  const tr = (cells: string[], header: boolean) => `<a:tr h="${rowH}">${columns.map((_c, i) => cell(cells[i] ?? "", header)).join("")}</a:tr>`;
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${colW * columns.length}" cy="${rowH * (rows.length + 1)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${columns.map(() => `<a:gridCol w="${colW}"/>`).join("")}</a:tblGrid>${tr(columns, true)}${rows.map((r) => tr(r, false)).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

/** The slides as the bytes of a .pptx file. */
export function writePptx(slides: readonly SlideSpec[], properties: PptxProperties = {}): Uint8Array {
  if (slides.length === 0) throw new Error("A presentation needs at least one slide.");
  const files: Record<string, Uint8Array> = {};
  const media: { name: string; bytes: Uint8Array }[] = [];
  slides.forEach((slide, n) => {
    const shapes: string[] = [textBox(2, "Title", 457200, 228600, W - 914400, 685800, [{ text: slide.title, size: 28, bold: true }])];
    const slideRels: { id: string; type: string; target: string }[] = [{ id: "rId1", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" }];
    const top = 1000000;
    const room = { w: W - 914400, h: H - top - 400000 };
    let nextId = 3;
    if (slide.image) {
      const size = pngSize(slide.image.png);
      if (!size) throw new Error(`The picture on slide ${n + 1} is not a PNG.`);
      const scale = Math.min(room.w / size.width, room.h / size.height);
      const w = Math.round(size.width * scale);
      const h = Math.round(size.height * scale);
      const name = `image${media.length + 1}.png`;
      media.push({ name, bytes: slide.image.png });
      slideRels.push({ id: "rId2", type: "image", target: `../media/${name}` });
      shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${nextId++}" name="Picture ${n + 1}" descr="${esc(clean(slide.image.alt ?? slide.title))}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${457200 + Math.round((room.w - w) / 2)}" y="${top}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
    }
    if (slide.table) shapes.push(tableFrame(nextId++, 457200, top, room.w, slide.table.columns, slide.table.rows));
    if (slide.bullets?.length) shapes.push(textBox(nextId++, "Text", 457200, slide.table || slide.image ? H - 1300000 : top, room.w, slide.table || slide.image ? 900000 : room.h, slide.bullets.map((b) => ({ text: b, size: 16, bullet: true }))));
    files[`ppt/slides/slide${n + 1}.xml`] = strToU8(`${XML}<p:sld ${NS}><p:cSld><p:spTree>${GROUP}${shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    files[`ppt/slides/_rels/slide${n + 1}.xml.rels`] = strToU8(rels(slideRels));
  });
  for (const m of media) files[`ppt/media/${m.name}`] = m.bytes;
  files["ppt/slideMasters/slideMaster1.xml"] = strToU8(MASTER);
  files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = strToU8(rels([{ id: "rId1", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" }, { id: "rId2", type: "theme", target: "../theme/theme1.xml" }]));
  files["ppt/slideLayouts/slideLayout1.xml"] = strToU8(LAYOUT);
  files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = strToU8(rels([{ id: "rId1", type: "slideMaster", target: "../slideMasters/slideMaster1.xml" }]));
  files["ppt/theme/theme1.xml"] = strToU8(THEME);
  files["ppt/presentation.xml"] = strToU8(`${XML}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_s, n) => `<p:sldId id="${256 + n}" r:id="rId${n + 2}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  files["ppt/_rels/presentation.xml.rels"] = strToU8(rels([{ id: "rId1", type: "slideMaster", target: "slideMasters/slideMaster1.xml" }, ...slides.map((_s, n) => ({ id: `rId${n + 2}`, type: "slide", target: `slides/slide${n + 1}.xml` })), { id: `rId${slides.length + 2}`, type: "theme", target: "theme/theme1.xml" }]));
  const tag = (name: string, v: string | undefined) => (v ? `<${name}>${esc(clean(v))}</${name}>` : "");
  files["docProps/core.xml"] = strToU8(`${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${tag("dc:title", properties.title)}${tag("dc:subject", properties.subject)}${tag("dc:creator", properties.creator ?? "DLWAY")}${tag("cp:keywords", properties.keywords)}</cp:coreProperties>`);
  files["_rels/.rels"] = strToU8(`${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  files["[Content_Types].xml"] = strToU8(`${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slides.map((_s, n) => `<Override PartName="/ppt/slides/slide${n + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  return zipSync(files, { level: 6 });
}

export { EMU };
