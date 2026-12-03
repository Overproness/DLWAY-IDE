// lib/export/docTemplate.ts
// Word and PowerPoint documents made from a template with placeholders, as a mail merge does: {{name}} in the text is replaced by a value, anywhere in the document, its headers and footers, or on
// a slide; a table row that holds {{row.column}} is repeated for each row of a table of data. Everything else in the template (styles, logos, layout, other slides) is left as it is. A placeholder
// whose name is not given is left in the text and reported. When Word has split a placeholder over several runs of text (a different font in the middle of it), the whole placeholder takes the look
// of its first run.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export type TemplateValue = string | number | boolean | null;

export interface TemplateData {
  values: Record<string, TemplateValue>;
  /** Rows for the table rows that hold {{row.column}}. */
  rows?: Record<string, TemplateValue>[];
}

export interface FilledDocument {
  bytes: Uint8Array;
  /** How many placeholders were replaced. */
  replaced: number;
  /** Names a placeholder used that no value was given for. */
  missing: string[];
  /** How many table rows were made from the repeated rows. */
  rowsMade: number;
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unesc = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;

const show = (v: TemplateValue | undefined): string => (v === null || v === undefined ? "" : typeof v === "number" ? (Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6)) : String(v));

interface Kind {
  paragraph: RegExp;
  text: RegExp;
  row: RegExp;
  /** Word wants xml:space="preserve" on a run whose text has spaces at its ends. */
  preserve: boolean;
}

const WORD: Kind = { paragraph: /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, text: /(<w:t\b[^>]*>)([\s\S]*?)(<\/w:t>)/g, row: /<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g, preserve: true };
const SLIDE: Kind = { paragraph: /<a:p\b[^>]*>[\s\S]*?<\/a:p>/g, text: /(<a:t\b[^>]*>)([\s\S]*?)(<\/a:t>)/g, row: /<a:tr\b[^>]*>[\s\S]*?<\/a:tr>/g, preserve: false };

function fillParagraphs(xml: string, kind: Kind, lookup: (name: string) => TemplateValue | undefined, tally: { replaced: number; missing: Set<string> }): string {
  return xml.replace(kind.paragraph, (paragraph) => {
    const nodes = [...paragraph.matchAll(kind.text)];
    if (nodes.length === 0) return paragraph;
    const whole = nodes.map((m) => unesc(m[2])).join("");
    if (!whole.includes("{{")) return paragraph;
    const replaced = whole.replace(PLACEHOLDER, (all, name: string) => {
      const value = lookup(name);
      if (value === undefined) {
        tally.missing.add(name);
        return all;
      }
      tally.replaced++;
      return show(value);
    });
    if (replaced === whole) return paragraph;
    // the whole text goes in the first run, the others are emptied: a placeholder split by formatting keeps the look of its first run
    let first = true;
    return paragraph.replace(kind.text, (_m, open: string, _text: string, close: string) => {
      const text = first ? esc(clean(replaced)) : "";
      first = false;
      const opened = !kind.preserve || /xml:space=/.test(open) ? open : open.replace(/>$/, ' xml:space="preserve">');
      return `${opened}${text}${close}`;
    });
  });
}

function fillRows(xml: string, kind: Kind, data: TemplateData, tally: { replaced: number; missing: Set<string>; rowsMade: number }): string {
  return xml.replace(kind.row, (row) => {
    // the text of the row, as a reader sees it, tells whether it is a row to repeat
    const text = [...row.matchAll(kind.text)].map((m) => unesc(m[2])).join("");
    if (!/\{\{\s*row\./.test(text)) return row;
    const rows = data.rows ?? [];
    tally.rowsMade += rows.length;
    return rows.map((r) => fillParagraphs(row, kind, (name) => (name.startsWith("row.") ? (r[name.slice(4)] ?? (name.slice(4) in r ? null : undefined)) : data.values[name]), tally)).join("");
  });
}

/** The template with its placeholders filled. A Word file (.docx) and a PowerPoint file (.pptx) are both read. */
export function fillDocument(template: Uint8Array, data: TemplateData): FilledDocument {
  const files = unzipSync(template);
  const isWord = !!files["word/document.xml"];
  const isSlides = Object.keys(files).some((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
  if (!isWord && !isSlides) throw new Error("The template is neither a Word document nor a PowerPoint presentation.");
  const kind = isWord ? WORD : SLIDE;
  const parts = Object.keys(files).filter((p) => (isWord ? /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/ : /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/).test(p));
  const tally = { replaced: 0, missing: new Set<string>(), rowsMade: 0 };
  for (const part of parts) {
    let xml = strFromU8(files[part]);
    xml = fillRows(xml, kind, data, tally);
    xml = fillParagraphs(xml, kind, (name) => data.values[name], tally);
    files[part] = strToU8(xml);
  }
  return { bytes: zipSync(files, { level: 6 }), replaced: tally.replaced, missing: [...tally.missing].sort(), rowsMade: tally.rowsMade };
}

/** The placeholders a template holds, in the order they first appear. */
export function placeholdersOf(template: Uint8Array): string[] {
  const files = unzipSync(template);
  const found: string[] = [];
  for (const [path, bytes] of Object.entries(files)) {
    if (!/^(word\/(document|header\d*|footer\d*)|ppt\/slides\/slide\d+)\.xml$/.test(path)) continue;
    const xml = strFromU8(bytes);
    const kind = path.startsWith("word") ? WORD : SLIDE;
    for (const paragraph of xml.matchAll(kind.paragraph)) {
      const text = [...paragraph[0].matchAll(kind.text)].map((m) => unesc(m[2])).join("");
      for (const m of text.matchAll(PLACEHOLDER)) if (!found.includes(m[1])) found.push(m[1]);
    }
  }
  return found;
}
